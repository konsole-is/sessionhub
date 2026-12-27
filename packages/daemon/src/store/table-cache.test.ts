import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TableCache, type Row, type RowSource } from './table-cache.ts';

const PEOPLE: RowSource = {
  select: `SELECT p.*, t.name AS team FROM people p LEFT JOIN teams t ON t.person = p.id`,
  key: 'p.id',
  tables: ['people', 'teams'],
};

const parse = (row: Row) => ({ id: row.id as string, tags: [row.tag as string], team: row.team });

describe('TableCache', () => {
  let dir: string;
  let db: DatabaseSync;
  let cache: TableCache;
  const parsePerson = vi.fn(parse);
  const people = () => cache.rows(PEOPLE, parsePerson);
  const readTags = vi.fn(() => db.prepare('SELECT tag FROM people ORDER BY id').all().length);
  const tags = () => cache.read('people', 'tags', readTags);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'table-cache-'));
    db = new DatabaseSync(join(dir, 'test.db'));
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
      CREATE TABLE people (id TEXT PRIMARY KEY, tag TEXT);
      CREATE TABLE teams (person TEXT PRIMARY KEY REFERENCES people (id) ON DELETE CASCADE, name TEXT);
      CREATE TABLE other (id TEXT PRIMARY KEY);
      INSERT INTO people VALUES ('a', 'one'), ('b', 'two');
      INSERT INTO teams VALUES ('a', 'red');`);
    cache = new TableCache(db, { people: 'id', teams: 'person' });
    vi.clearAllMocks();
  });
  afterEach(() => {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads once while nothing changes', () => {
    expect(people()).toBe(people());
    expect(parsePerson).toHaveBeenCalledTimes(2);
    tags();
    expect(tags()).toBe(2);
    expect(readTags).toHaveBeenCalledTimes(1);
  });

  it('keeps its reads when an unrelated table changes', () => {
    people();
    tags();
    db.exec(`INSERT INTO other VALUES ('x')`);
    people();
    tags();
    expect(parsePerson).toHaveBeenCalledTimes(2);
    expect(readTags).toHaveBeenCalledTimes(1);
  });

  it('parses only the changed row again', () => {
    people();
    parsePerson.mockClear();
    db.exec(`UPDATE people SET tag = 'new' WHERE id = 'b'`);
    expect(people().get('b')?.tags).toEqual(['new']);
    expect(parsePerson).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an insert', `INSERT INTO people VALUES ('c', 'three')`],
    ['an upsert', `INSERT INTO people VALUES ('a', 'x') ON CONFLICT (id) DO UPDATE SET tag = 'x'`],
    ['a delete', `DELETE FROM people WHERE id = 'b'`],
    ['a delete of every row', `DELETE FROM people`],
    ['a changed key', `UPDATE people SET id = 'z' WHERE id = 'b'`],
    ['an update of a joined table', `UPDATE teams SET name = 'blue' WHERE person = 'a'`],
    ['a new row in a joined table', `INSERT INTO teams VALUES ('b', 'green')`],
    ['a delete by a foreign key', `DELETE FROM people WHERE id = 'a'`],
  ])('gives what a new read gives after %s', (_, sql) => {
    people();
    tags();
    db.exec(sql);
    const fresh = db.prepare(PEOPLE.select).all().map(parse);
    expect([...people().values()].sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      fresh.sort((a, b) => a.id.localeCompare(b.id)),
    );
    expect(tags()).toBe(fresh.length);
  });

  it('puts a new row last', () => {
    people();
    db.exec(`INSERT INTO people VALUES ('0', 'first by id')`);
    expect([...people().keys()]).toEqual(['a', 'b', '0']);
  });

  it('does not change a result that it gave before a write', () => {
    const before = people();
    db.exec(`UPDATE people SET tag = 'new' WHERE id = 'a'; DELETE FROM people WHERE id = 'b'`);
    people();
    expect(before.get('a')?.tags).toEqual(['one']);
    expect(before.has('b')).toBe(true);
  });

  it('gives the rows of before a transaction that rolled back, after clear', () => {
    people();
    tags();
    db.exec(`BEGIN; INSERT INTO people VALUES ('c', 'three')`);
    expect(people().has('c')).toBe(true);
    expect(tags()).toBe(3);
    db.exec('ROLLBACK');
    cache.clear();
    expect(people().has('c')).toBe(false);
    expect(tags()).toBe(2);
  });

  it('sees a write of another connection', () => {
    people();
    tags();
    const other = new DatabaseSync(join(dir, 'test.db'));
    other.exec(`INSERT INTO people VALUES ('c', 'three')`);
    other.close();
    expect(people().has('c')).toBe(true);
    expect(tags()).toBe(3);
  });

  it('refuses a change of a row that callers share', () => {
    const row = people().get('a')!;
    expect(() => row.tags.push('more')).toThrow(TypeError);
  });

  it('refuses a change of a value in a read that callers share', () => {
    const read = () => cache.read('people', 'map', () => new Map([['a', [{ tag: 'one' }]]]));
    expect(() => read().get('a')!.push({ tag: 'more' })).toThrow(TypeError);
    expect(() => (read().get('a')![0]!.tag = 'other')).toThrow(TypeError);
  });

  it('refuses to keep a read of a table that it does not watch', () => {
    expect(() => cache.read('other', 'other', () => 1)).toThrow(/does not watch the table other/);
  });
});
