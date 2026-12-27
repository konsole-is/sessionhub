import type { Database } from './db.ts';

export type Row = Record<string, unknown>;

/** Where the rows of `TableCache.rows` come from. */
export interface RowSource {
  /** The query, without WHERE and ORDER BY. */
  select: string;
  /** The column of the query that identifies a row, such as `s.id`. */
  key: string;
  /** The tables that the query reads. In each, the watched column holds the same key. */
  tables: string[];
}

/**
 * Keeps parsed reads of tables in memory until the tables change. All callers share a kept
 * value, so copy it before you change it. Call `clear` after a rollback.
 */
export class TableCache {
  private readonly db: Database;
  private readonly watched: ReadonlySet<string>;
  private readonly dataVersion: () => number;
  private version: number;
  private readonly values = new Map<string, { table: string; value: unknown }>();
  private readonly rowSets = new Map<
    RowSource,
    { rows: ReadonlyMap<string, unknown>; changed: Set<string> }
  >();

  /**
   * `tables` names each table that a read can keep, with the column that identifies its rows.
   * Make the cache outside a transaction: a rollback would remove what watches the tables.
   */
  constructor(db: Database, tables: Record<string, string>) {
    this.db = db;
    this.watched = new Set(Object.keys(tables));
    db.function('table_changed', (table, key) => {
      this.changed(String(table), String(key));
      return null;
    });
    for (const [table, column] of Object.entries(tables)) this.watch(table, column);
    const statement = db.prepare('PRAGMA data_version');
    this.dataVersion = () => (statement.get() as { data_version: number }).data_version;
    this.version = this.dataVersion();
  }

  /** The result of `read`, which reads only `table`. `name` identifies the read. */
  read<T>(table: string, name: string, read: () => T): T {
    this.requireWatched([table]);
    this.checkVersion();
    const kept = this.values.get(name);
    if (kept) return kept.value as T;
    const value = deepFreeze(read());
    this.values.set(name, { table, value });
    return value;
  }

  /**
   * All rows of `source` by key. Only rows that changed since the last call are parsed again.
   * The rows are frozen, and a later write does not change a map that this returned. A new
   * row comes last.
   */
  rows<T>(source: RowSource, parse: (row: Row) => T): ReadonlyMap<string, T> {
    this.requireWatched(source.tables);
    this.checkVersion();
    const kept = this.rowSets.get(source);
    if (kept?.changed.size === 0) return kept.rows as ReadonlyMap<string, T>;
    const select = source.select.replace(/^SELECT /, `SELECT ${source.key} AS cache_key, `);
    const rows = new Map(kept?.rows as ReadonlyMap<string, T> | undefined);
    if (kept) {
      const one = this.db.prepare(`${select} WHERE ${source.key} = ?`);
      for (const key of kept.changed) {
        const row = one.get(key) as Row | undefined;
        if (row) rows.set(key, deepFreeze(parse(row)));
        else rows.delete(key);
      }
    } else
      for (const row of this.db.prepare(select).all() as Row[])
        rows.set(row.cache_key as string, deepFreeze(parse(row)));
    this.rowSets.set(source, { rows, changed: new Set() });
    return rows;
  }

  /** Forgets every kept read. */
  clear(): void {
    this.values.clear();
    this.rowSets.clear();
  }

  private changed(table: string, key: string): void {
    for (const [name, kept] of this.values) if (kept.table === table) this.values.delete(name);
    for (const [source, kept] of this.rowSets)
      if (source.tables.includes(table)) kept.changed.add(key);
  }

  /** The triggers see only this connection. A daemon that stops can write after the next one starts. */
  private checkVersion(): void {
    const version = this.dataVersion();
    if (version === this.version) return;
    this.version = version;
    this.clear();
  }

  private requireWatched(tables: string[]): void {
    for (const table of tables)
      if (!this.watched.has(table)) throw new Error(`the cache does not watch the table ${table}`);
  }

  private watch(table: string, column: string): void {
    const tell = (row: 'OLD' | 'NEW') => `SELECT table_changed('${table}', ${row}.${column});`;
    for (const [action, body] of [
      ['INSERT', tell('NEW')],
      ['UPDATE', tell('OLD') + tell('NEW')],
      ['DELETE', tell('OLD')],
    ])
      this.db.exec(
        `CREATE TEMP TRIGGER watch_${table}_${action} AFTER ${action} ON main.${table}
         BEGIN ${body} END`,
      );
  }
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  const children = value instanceof Map ? value.values() : Object.values(value);
  for (const child of children) deepFreeze(child);
  return Object.freeze(value);
}
