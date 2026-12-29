import { beforeEach, describe, expect, it, vi } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { followedReview } from '../../test/followed-review.ts';
import { MAY_HAVE_PUBLISHED_TEXT } from '../hosts/code-host.ts';

describe('an update for the author', manyGitCommands, () => {
  const world = followedReview();
  const { assess, comment, decide, poll, record, sends, thread, view } = world;

  type Entries = Parameters<typeof world.env.daemon.reviewSessions.writeUpdate>[1];
  const sessionId = () => world.session.id;
  const ask = () => world.env.client.request('reviews.askUpdate', { sessionId: sessionId() });
  const write = (...entries: Entries) =>
    world.env.daemon.reviewSessions.writeUpdate(sessionId(), entries);
  const post = async (patch: { body?: string; decisions?: boolean; draft?: number } = {}) => {
    const { at, body } = (await view()).update!.draft!;
    const params = { sessionId: sessionId(), draft: at, body, decisions: false, ...patch };
    return world.env.client.request('reviews.postUpdate', params);
  };
  const posted = () => record().hostData.comments.filter(({ author }) => author.login === 'owner');
  /** What the owner asked for in T_1 and T_2, with the first one done. */
  const two = () => {
    const [q1, q2] = [
      comment('q1', 'owner', 'Keep it lower case.'),
      comment('q2', 'owner', 'Test it.'),
    ];
    return [thread('T_1', [q1, comment('a1', world.author, 'Done.')]), thread('T_2', [q2])];
  };
  let threads: ReturnType<typeof two>;
  let message: ReturnType<typeof vi.fn>;
  /** The host shows what the owner posted from the app. */
  const onHost = (...more: Array<ReturnType<typeof comment>>) => {
    const nodes = [
      ...posted().map(({ id, body, createdAt }) => ({
        ...comment(id, 'owner', body),
        createdAt: new Date(createdAt).toISOString(),
      })),
      ...more,
    ];
    return { comments: { totalCount: nodes.length, nodes } };
  };

  beforeEach(async () => {
    message = vi.fn(() => true);
    vi.spyOn(world.env.daemon.sessions, 'sendToAgent').mockImplementation(message as never);
    vi.spyOn(world.env.daemon.sessions, 'agentRunning').mockReturnValue(true);
    await poll([thread('T_1', [comment('q1', 'owner', 'x')])]);
    threads = two();
    await poll(threads);
    await assess({
      concerns: [decide('T_1'), decide('T_2', { decision: 'waiting', note: 'No test yet.' })],
    });
  });

  it('asks the agent about each concern that waits for the author, and no settled one', async () => {
    expect(await ask()).toBe(true);
    const [, text] = message.mock.calls[0]!;
    expect(text).toContain('T_2 · changed.txt:2');
    expect(text).toContain('Test it.');
    expect(text).not.toContain('T_1');
    expect((await view()).update!.draft).toMatchObject({ state: 'asked', outdated: false });
  });

  it('makes a draft of what the agent wrote, and posts nothing', async () => {
    await ask();
    await write({ id: 'T_2', missing: 'The empty queue\nhas no test.' });
    expect((await view()).update!.draft).toMatchObject({
      state: 'ready',
      body: expect.stringMatching(/\n- `changed.txt`, line 2: The empty queue has no test\./),
      decisions: null,
      outdated: false,
    });
    expect(posted()).toEqual([]);
  });

  it('refuses an entry about no concern, a concern without an entry, and a draft that nobody asked for', async () => {
    await expect(write({ id: 'T_2', missing: 'A test.' })).rejects.toThrow(/did not ask/);
    await ask();
    await expect(write()).rejects.toThrow(/T_2/);
    await expect(write({ id: 'T_2' }, { id: 'T_9' })).rejects.toThrow(/T_9/);
    expect((await view()).update!.draft).toMatchObject({ state: 'asked' });
  });

  it('has an empty text when the agent finds nothing left', async () => {
    await ask();
    await write({ id: 'T_2' });
    expect((await view()).update!.draft).toMatchObject({ state: 'ready', body: '' });
  });

  it('names what waits for the owner in a line of its own, which the owner can leave out', async () => {
    const [q, a] = [comment('q3', 'owner', 'Rename it.'), comment('a3', world.author, 'Why?')];
    threads = [...threads, thread('T_3', [q, a])];
    await poll(threads);
    await assess({
      concerns: [
        decide('T_2', { decision: 'waiting', note: 'No test yet.' }),
        decide('T_3', { decision: 'ask_owner', note: 'They ask why.', author_asks: true }),
      ],
      outcome: 'ask_owner',
    });
    await ask();
    expect(message.mock.calls[0]![1]).not.toContain('T_3');
    await write({ id: 'T_2', missing: 'A test.' });
    const { body, decisions } = (await view()).update!.draft!;
    expect(body.match(/^- /gm)).toHaveLength(1);
    expect(decisions).toMatch(/^I still have to decide about/);
    await post({ body: 'Mine.', decisions: true });
    expect(posted().at(-1)!.body).toBe(`Mine.\n\n${decisions}`);
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    await post({ body: 'Without it.' });
    expect(posted().at(-1)!.body).toBe('Without it.');
  });

  it('makes no concern, changes none and sends no message once it is out', async () => {
    const before = (await view()).concerns;
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    await post();
    const sent = sends().length;
    await poll(threads, onHost());
    const { update, concerns, unreadComments, points } = await view();
    expect(update).toMatchObject({ draft: null, sent: [posted()[0]!.id] });
    expect([concerns, unreadComments, points]).toEqual([before, [], []]);
    expect(sends()).toHaveLength(sent);
  });

  it('does not count as an answer to what the agent asked the owner', async () => {
    const [q, a] = [comment('q3', 'owner', 'Rename it.'), comment('a3', world.author, 'Why?')];
    threads = [...threads, thread('T_3', [q, a])];
    await poll(threads);
    await assess({
      concerns: [
        decide('T_2', { decision: 'waiting', note: 'No test yet.' }),
        decide('T_3', { decision: 'ask_owner', note: 'They ask why.', author_asks: true }),
      ],
      outcome: 'ask_owner',
      author_asks: true,
    });
    const { advice } = await view();
    expect(advice).toMatchObject({ outcome: 'ask_owner' });
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    await post();
    expect((await view()).advice).toEqual(advice);
  });

  it('says that the draft is out of date after an answer, and a new one takes its place', async () => {
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    const { at } = (await view()).update!.draft!;
    const answer = comment('a2', world.author, 'Here is the test.');
    threads = [threads[0]!, thread('T_2', [threads[1]!.comments.nodes[0]!, answer])];
    expect((await poll(threads)).update!.draft).toMatchObject({ outdated: true });
    await ask();
    await write({ id: 'T_2', missing: 'It does not run.' });
    expect((await view()).update!.draft).toMatchObject({ outdated: false });
    await expect(post({ draft: at })).rejects.toMatchObject({ code: 'outdated' });
    expect(posted()).toEqual([]);
  });

  it('says that the draft is out of date after a push', async () => {
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    const headRefOid = world.push({ 'other.txt': 'more\n' });
    expect((await poll(threads, { headRefOid })).update!.draft).toMatchObject({ outdated: true });
  });

  it('is gone after the owner discards it', async () => {
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    await world.env.client.request('reviews.discardUpdate', { sessionId: sessionId() });
    expect((await view()).update).toMatchObject({ draft: null, sent: [] });
    expect(posted()).toEqual([]);
  });

  it('keeps the earlier draft when the agent ends its turn without a new one', async () => {
    const { reviewSessions } = world.env.daemon;
    await ask();
    reviewSessions.turnEnded(sessionId(), true);
    expect((await view()).update!.draft).toBeNull();
    // The request waited for the next turn.
    reviewSessions.promptStarted(sessionId(), message.mock.calls[0]![1]);
    expect((await view()).update!.draft).toMatchObject({ state: 'asked' });
    await write({ id: 'T_2', missing: 'A test.' });
    await ask();
    reviewSessions.turnEnded(sessionId(), false);
    expect((await view()).update!.draft).toMatchObject({
      state: 'ready',
      body: expect.stringContaining('A test.'),
    });
  });

  it('still says that the earlier draft is out of date when no new one comes', async () => {
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    await poll(threads, { headRefOid: world.push({ 'other.txt': 'more\n' }) });
    await ask();
    world.env.daemon.reviewSessions.turnEnded(sessionId(), false);
    expect((await view()).update!.draft).toMatchObject({ state: 'ready', outdated: true });
  });

  it('asks the agent nothing when every open concern waits for the owner', async () => {
    await assess({
      concerns: [decide('T_2', { decision: 'ask_owner', note: 'It differs.' })],
      outcome: 'ask_owner',
    });
    expect(await ask()).toBe(true);
    expect(message).not.toHaveBeenCalled();
    expect((await view()).update!.draft).toMatchObject({
      state: 'ready',
      body: '',
      decisions: expect.stringContaining('changed.txt'),
    });
  });

  it('asks nothing when the agent does not run or no concern is open', async () => {
    message.mockReturnValue(false);
    expect(await ask()).toBe(false);
    expect((await view()).update!.draft).toBeNull();
    await world.env.client.request('reviews.settle', {
      sessionId: sessionId(),
      id: 'T_2',
      settled: true,
    });
    await expect(ask()).rejects.toMatchObject({ code: 'invalid' });
  });

  it('knows its comment also when the answer of the host got lost', async () => {
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    const { body } = (await view()).update!.draft!;
    vi.spyOn(world.env.host, 'addComment').mockRejectedValue(new Error(MAY_HAVE_PUBLISHED_TEXT));
    await expect(post()).rejects.toThrow();
    const sent = sends().length;
    const { update, unreadComments } = await poll(threads, onHost(comment('IC_9', 'owner', body)));
    expect(update).toMatchObject({ draft: null, sent: ['IC_9'] });
    expect(unreadComments).toEqual([]);
    expect(sends()).toHaveLength(sent);
  });

  it('reaches the agent with an answer of the author, which can be about a thread', async () => {
    await ask();
    await write({ id: 'T_2', missing: 'A test for the queue.' });
    await post();
    const answer = comment('IC_a', world.author, 'The queue is gone, so no test.');
    const now = onHost(answer);
    await poll(threads, now);
    expect(sends().at(-1)).toContain('They can answer this update of the owner');
    expect(sends().at(-1)).toContain('A test for the queue.');
    const asks = { decision: 'ask_owner' as const, note: 'The queue is gone.' };
    await expect(
      assess({ concerns: [decide('T_2', { ...asks, answers: ['IC_x'] })] }),
    ).rejects.toThrow(/IC_x/);
    await assess({ concerns: [decide('T_2', { ...asks, answers: ['IC_a'] })] });
    const { concerns } = await poll(threads, now);
    expect(concerns!.find(({ id }) => id === 'T_2')).toMatchObject({ group: 'needs_you' });
  });

  it('counts such an answer only until the owner replies in the thread', async () => {
    const answer = comment('IC_a', world.author, 'The queue is gone, so no test.');
    const again = comment('q3', 'owner', 'Then test the list.');
    const now = onHost(answer);
    const groupAfter = async (all: typeof threads) => {
      await poll(all, now);
      await assess({
        concerns: [decide('T_2', { decision: 'ask_owner', note: 'Look.', answers: ['IC_a'] })],
      });
      return (await view()).concerns!.find(({ id }) => id === 'T_2')?.group;
    };
    expect(await groupAfter(threads)).toBe('needs_you');
    const [first, second] = threads;
    const replied = { ...second!, comments: { ...second!.comments } };
    replied.comments.nodes = [...second!.comments.nodes, again];
    expect(await groupAfter([first!, replied])).toBe('waiting');
  });

  it('stands out while the author handled only some concerns since the last one', async () => {
    expect((await view()).update).toMatchObject({ suggested: true });
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    await post();
    expect((await view()).update).toMatchObject({ suggested: false });
  });
});
