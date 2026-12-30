import { beforeEach, describe, expect, it, vi } from 'vitest';
import { manyGitCommands, waitTimeout } from '../../../../test/timeouts.ts';
import { followedReview } from '../../test/followed-review.ts';
import { MAY_HAVE_PUBLISHED_TEXT } from '../hosts/code-host.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { ReviewSessionService } from './review-session-service.ts';

const EDITED = '2027-01-01T00:00:00Z';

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
    const others = posted().filter(({ id }) => !more.some((each) => each.id === id));
    const nodes = [
      ...others.map(({ id, body, createdAt }) => ({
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

  it('says what each of many points is about, in the request and in a refusal', async () => {
    const lines = Array.from({ length: 40 }, (_, index) => `Point ${index}:\n${'x'.repeat(200)}`);
    await poll(threads, onHost(comment('IC_1', 'owner', lines.join('\n\n'))));
    const waits = { decision: 'waiting' as const, note: 'Not yet.' };
    const points = lines.map((text) => ({ text, quote: text, ...decide('', waits) }));
    await assess({ concerns: [decide('T_2', waits)], comments: [{ id: 'IC_1', points }] });
    await ask();
    const request = String(message.mock.calls[0]![1]).split('\n');
    const shown = request.filter((line) => line.startsWith('point-'));
    expect(shown.length).toBeGreaterThan(20);
    for (const line of shown) expect(line).toMatch(/Point \d+: x+…/);
    // The request says that the refusal names the ones without a line.
    expect(request.join('\n')).toMatch(/and \d+ more concerns/);
    const refusal = await write().then(String, String);
    for (const [index, { id }] of (await view()).points!.entries())
      expect(refusal).toMatch(new RegExp(`${id} [^)]*Point ${index}: x+…`));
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

  it.each(['a review', 'a comment on the pull request'])(
    'names an open point of %s with its link, and makes no concern again',
    async (kind) => {
      const body = 'Move the retry to the queue. Rename the flag.';
      const url = 'https://github.com/acme/widgets/pull/1#overall';
      const overall =
        kind === 'a review'
          ? { ...world.ownReviews()[0]!, body, url }
          : { ...comment('IC_1', 'owner', body), url };
      const answer = () =>
        kind === 'a review'
          ? { ...onHost(), reviews: { nodes: [overall] } }
          : onHost(overall as ReturnType<typeof comment>);
      await poll(threads, answer());
      const point = (text: string, decision: 'waiting' | 'settled') => ({
        text,
        quote: text,
        decision,
        note: 'I looked at the code.',
        author_asks: false,
        answers: [],
        commits: [],
      });
      const points = [
        point('Move the retry to the queue.', 'waiting'),
        point('Rename the flag.', 'settled'),
      ];
      const waits = decide('T_2', { decision: 'waiting', note: 'No test yet.' });
      await assess({ concerns: [waits], comments: [{ id: overall.id, points }] });
      const { concerns } = await view();
      const [open, settled] = concerns!.filter((concern) => concern.kind === 'point');
      expect([open?.group, settled?.group]).toEqual(['waiting', 'settled']);

      await ask();
      const request = message.mock.calls[0]![1];
      expect(request).toContain(open!.id);
      expect(request).not.toContain(settled!.id);
      await write({ id: 'T_2' }, { id: open!.id, missing: 'The retry is not in the queue.' });
      const { body: draft } = (await view()).update!.draft!;
      expect(draft.match(/^- .*/gm)).toEqual([`- The retry is not in the queue. ([link](${url}))`]);

      await post();
      const sent = sends().length;
      const after = await poll(threads, answer());
      const out = posted().filter((each) => each.body === draft);
      expect(out).toHaveLength(1);
      expect(after.update).toMatchObject({ draft: null, sent: [out[0]!.id] });
      expect([after.concerns, after.unreadComments]).toEqual([concerns, []]);
      expect(sends()).toHaveLength(sent);
    },
  );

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

  it('says that the draft is out of date after the pull request got another base branch', async () => {
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    world.env.repo.git(
      world.env.repo.fork,
      'push',
      '-q',
      'origin',
      `${record().base}:refs/heads/next`,
    );
    const { update } = await poll(threads, { baseRefName: 'next' });
    expect(record().baseRefName).toBe('next');
    expect(update!.draft).toMatchObject({ outdated: true });
  });

  it('says that the draft is out of date after the owner asked for more in a thread', async () => {
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    const [first, second] = threads;
    const more = comment('q3', 'owner', 'Test the list too.');
    const { update } = await poll([first!, thread('T_2', [...second!.comments.nodes, more])]);
    expect(update!.draft).toMatchObject({ outdated: true });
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

  it('can say only that nothing waits for the author', async () => {
    await assess({
      concerns: [decide('T_2', { decision: 'ask_owner', note: 'It differs.' })],
      outcome: 'ask_owner',
    });
    await ask();
    const { decisions } = (await view()).update!.draft!;
    await expect(post()).rejects.toMatchObject({ code: 'invalid' });
    await post({ decisions: true });
    expect(posted().map(({ body }) => body)).toEqual([decisions]);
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

  it('knows that comment also after the owner discarded or replaced the draft', async () => {
    vi.spyOn(world.env.host, 'addComment').mockRejectedValue(new Error(MAY_HAVE_PUBLISHED_TEXT));
    const bodies: string[] = [];
    for (const missing of ['A test.', 'A test for the queue.']) {
      await ask();
      await write({ id: 'T_2', missing });
      bodies.push((await view()).update!.draft!.body);
      await expect(post()).rejects.toThrow();
      if (bodies.length === 1)
        await world.env.client.request('reviews.discardUpdate', { sessionId: sessionId() });
    }
    await ask();
    const onGitHub = bodies.map((body, index) => comment(`IC_${index}`, 'owner', body));
    const { update, unreadComments } = await poll(threads, onHost(...onGitHub));
    expect(update).toMatchObject({ draft: { state: 'asked' }, sent: ['IC_0', 'IC_1'] });
    expect(unreadComments).toEqual([]);
    // Nothing is left of the text that went out.
    world.env.daemon.reviewSessions.turnEnded(sessionId(), false);
    expect((await view()).update!.draft).toBeNull();
  });

  it('keeps a newer draft when it finds the comment of an earlier one', async () => {
    vi.spyOn(world.env.host, 'addComment').mockRejectedValue(new Error(MAY_HAVE_PUBLISHED_TEXT));
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    const { body } = (await view()).update!.draft!;
    await expect(post()).rejects.toThrow();
    await ask();
    await write({ id: 'T_2', missing: 'A test for the queue.' });
    await ask();
    await poll(threads, onHost(comment('IC_9', 'owner', body)));
    world.env.daemon.reviewSessions.turnEnded(sessionId(), false);
    expect((await view()).update).toMatchObject({
      draft: { state: 'ready', body: expect.stringContaining('A test for the queue.') },
      sent: ['IC_9'],
    });
  });

  it('keeps the draft when an older comment of the owner has the same text', async () => {
    vi.spyOn(world.env.host, 'addComment').mockRejectedValue(new Error(MAY_HAVE_PUBLISHED_TEXT));
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    const { body } = (await view()).update!.draft!;
    const createdAt = new Date(Date.now() - 60 * 60_000).toISOString();
    await expect(post()).rejects.toThrow();
    const old = { ...comment('IC_1', 'owner', body), createdAt };
    const { update } = await poll(threads, onHost(old));
    expect(update).toMatchObject({ draft: { state: 'ready', body }, sent: [] });
    expect((await poll(threads, onHost(old, comment('IC_9', 'owner', body)))).update).toMatchObject(
      {
        draft: null,
        sent: ['IC_9'],
      },
    );
  });

  it('drops a draft that came back when it finds that its text went out', async () => {
    vi.spyOn(world.env.host, 'addComment').mockRejectedValue(new Error(MAY_HAVE_PUBLISHED_TEXT));
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    const { body } = (await view()).update!.draft!;
    await expect(post()).rejects.toThrow();
    await ask();
    world.env.daemon.reviewSessions.turnEnded(sessionId(), false);
    expect((await view()).update!.draft).toMatchObject({ state: 'ready', body });
    const { update } = await poll(threads, onHost(comment('IC_9', 'owner', body)));
    expect(update).toMatchObject({ draft: null, sent: ['IC_9'] });
  });

  it('posts the earlier draft when the agent stopped before it wrote a new one', async () => {
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    await ask();
    vi.spyOn(world.env.daemon.sessions, 'agentRunning').mockReturnValue(false);
    expect((await view()).update!.draft).toMatchObject({ state: 'ready' });
    await post();
    expect(posted()).toHaveLength(1);
    expect((await view()).update!.draft).toBeNull();
  });

  it('posts the same text again after it knows the comment of the first one', async () => {
    const adds = vi
      .spyOn(world.env.host, 'addComment')
      .mockRejectedValueOnce(new Error(MAY_HAVE_PUBLISHED_TEXT))
      .mockResolvedValueOnce('IC_10');
    vi.spyOn(world.env.host, 'findOwnComment').mockResolvedValue('IC_9');
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    const { body } = (await view()).update!.draft!;
    await expect(post()).rejects.toThrow();
    await poll(threads, onHost(comment('IC_9', 'owner', body)));
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    await post();
    expect(adds).toHaveBeenCalledTimes(2);
    expect((await view()).update).toMatchObject({ draft: null, sent: ['IC_9', 'IC_10'] });
  });

  it('looks for the comment before a retry also after the daemon started again', async () => {
    const { client, daemon, host } = world.env;
    const adds = vi.spyOn(host, 'addComment').mockRejectedValue(new Error(MAY_HAVE_PUBLISHED_TEXT));
    const find = vi.spyOn(host, 'findOwnComment').mockResolvedValue('IC_9');
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    const { at, body } = (await view()).update!.draft!;
    await expect(post()).rejects.toThrow();
    const { reviews } = await client.request('config.get', {});
    const restarted = new ReviewSessionService({
      store: daemon.store,
      sessions: daemon.sessions,
      notifier: daemon.notifier,
      hosts: new HostRegistry([host]),
      repositories: async () => [],
      settings: () => reviews,
    });
    await restarted.postUpdate({ sessionId: sessionId(), draft: at, body, decisions: false });
    expect(find.mock.calls[0]![1]).toBe(body);
    expect(adds).toHaveBeenCalledTimes(1);
    expect((await view()).update).toMatchObject({ draft: null, sent: ['IC_9'] });
  });

  it('keeps a request that the owner makes while the draft goes out', async () => {
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    let arrive = (_id: string) => {};
    const adds = vi
      .spyOn(world.env.host, 'addComment')
      .mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    const posting = post();
    await vi.waitFor(() => expect(adds).toHaveBeenCalled(), waitTimeout);
    vi.spyOn(world.env.daemon.sessions, 'refreshAgents').mockResolvedValue(undefined as never);
    const asking = world.env.daemon.reviewSessions.askUpdate(sessionId());
    await new Promise((resolve) => setImmediate(resolve));
    arrive('IC_9');
    await Promise.all([posting, asking]);
    await write({ id: 'T_2', missing: 'It does not run.' });
    expect((await view()).update).toMatchObject({
      draft: { state: 'ready', body: expect.stringContaining('It does not run.') },
      sent: ['IC_9'],
    });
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

  it('reaches the agent with the newest update, also after a retry found an older one', async () => {
    vi.spyOn(world.env.host, 'addComment')
      .mockRejectedValueOnce(new Error(MAY_HAVE_PUBLISHED_TEXT))
      .mockResolvedValueOnce('IC_10');
    vi.spyOn(world.env.host, 'findOwnComment').mockResolvedValue('IC_9');
    const draft = async (missing: string) => {
      await ask();
      await write({ id: 'T_2', missing });
    };
    await draft('An older text.');
    await expect(post()).rejects.toThrow();
    // The two updates need different times.
    await new Promise((resolve) => setTimeout(resolve, 2));
    await draft('A newer text.');
    await post();
    await draft('An older text.');
    await post();
    expect(posted().map(({ id }) => id)).toEqual(['IC_10', 'IC_9']);
    await poll(threads, onHost(comment('IC_a', world.author, 'No.')));
    expect(sends().at(-1)).toContain('A newer text.');
    expect(sends().at(-1)).not.toContain('An older text.');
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

  it('remembers such an answer when the agent does not name it again', async () => {
    const answer = comment('IC_a', world.author, 'The queue is gone, so no test.');
    await poll(threads, onHost(answer));
    const asks = { decision: 'ask_owner' as const, note: 'Look.' };
    await assess({ concerns: [decide('T_2', { ...asks, answers: ['IC_a'] })] });
    const more = onHost(answer, comment('IC_b', world.author, 'I also renamed a file.'));
    await poll(threads, more);
    expect(sends().at(-1)).toMatch(/T_2 .*IC_a/);
    await assess({ concerns: [decide('T_2', asks)] });
    const { concerns } = await poll(threads, more);
    expect(concerns!.find(({ id }) => id === 'T_2')).toMatchObject({ group: 'needs_you' });
  });

  it.each([
    ['deleted', () => []],
    ['edited', (answer: ReturnType<typeof comment>) => [{ ...answer, lastEditedAt: EDITED }]],
  ])('looks again at a settled thread after such an answer was %s', async (_, after) => {
    const answer = comment('IC_a', world.author, 'The queue is gone, so no test.');
    await poll(threads, onHost(answer));
    await assess({ concerns: [decide('T_2', { answers: ['IC_a'] })] });
    const second = ({ concerns }: Awaited<ReturnType<typeof view>>) =>
      concerns!.find(({ id }) => id === 'T_2');
    expect(second(await view())).toMatchObject({ group: 'settled' });
    expect(second(await view())).not.toHaveProperty('checking');
    const asked = sends().length;
    expect(second(await poll(threads, onHost(...after(answer))))).toMatchObject({
      checking: true,
    });
    expect(sends()).toHaveLength(asked + 1);
    expect(sends().at(-1)).toContain('T_2 ·');
    // Without the agent, the owner sees that nobody confirmed it.
    vi.spyOn(world.env.daemon.sessions, 'agentRunning').mockReturnValue(false);
    expect(second(await view())).toMatchObject({ group: 'waiting' });
  });

  it('looks again when such an answer goes away while the agent works', async () => {
    const answer = comment('IC_a', world.author, 'The queue is gone, so no test.');
    await poll(threads, onHost(answer));
    await assess({ concerns: [decide('T_2', { answers: ['IC_a'] })] });
    const other = comment('IC_b', world.author, 'I also changed the text.');
    await poll(threads, onHost(answer, other));
    await poll(threads, onHost(other));
    const asked = sends().length;
    await assess({ concerns: [decide('T_2')] });
    expect(record().following.owedSince).not.toBeNull();
    expect((await view()).concerns!.find(({ id }) => id === 'T_2')).toMatchObject({
      checking: true,
    });
    await poll(threads, onHost(other));
    expect(sends()).toHaveLength(asked + 1);
    expect(sends().at(-1)).toContain('T_2 ·');
    // The next assessment knows that the answer is gone.
    await assess({ concerns: [decide('T_2')] });
    expect((await view()).concerns!.find(({ id }) => id === 'T_2')).toMatchObject({
      group: 'settled',
    });
    expect(record().following.owedSince).toBeNull();
  });

  it.each(['a thread', 'a point of a comment'])(
    'accepts an answer to %s that went away after the message, and looks again',
    async (kind) => {
      const text = 'Move the retry to the queue.';
      const own = comment('IC_1', 'owner', text);
      const answer = comment('IC_a', world.author, 'The queue is gone.');
      const waits = decide('T_2', { decision: 'waiting', note: 'No test yet.' });
      const point = { text, quote: text, ...waits };
      await poll(threads, onHost(own));
      await assess({ concerns: [waits], comments: [{ id: 'IC_1', points: [point] }] });
      const id = kind === 'a thread' ? 'T_2' : (await view()).points![0]!.id;
      const decisions = (patch: Parameters<typeof decide>[1]) =>
        ['T_2', record().following.points[0]!.id].map((each) =>
          decide(each, each === id ? patch : { decision: 'waiting', note: 'Not yet.' }),
        );
      await poll(threads, onHost(own, answer));
      await poll(threads, onHost(own));
      const asked = sends().length;
      await assess({ concerns: decisions({ answers: ['IC_a'] }) });
      const found = async () => (await view()).concerns!.find((each) => each.id === id);
      expect(await found()).toMatchObject({ checking: true });
      await poll(threads, onHost(own));
      expect(sends()).toHaveLength(asked + 1);
      expect(sends().at(-1)).toContain(`A comment about the concern ${id} was deleted`);
      // The message no longer has the answer.
      await expect(assess({ concerns: decisions({ answers: ['IC_a'] }) })).rejects.toThrow('IC_a');
      await assess({ concerns: decisions({ decision: 'waiting', note: 'Not done.' }) });
      expect(await found()).toMatchObject({ group: 'waiting' });
      expect(record().following.owedSince).toBeNull();
    },
  );

  it('notifies the owner again when another answer makes the agent ask again', async () => {
    const asks = (note: string, answer: string) =>
      decide('T_2', { decision: 'ask_owner', author_asks: true, note, answers: [answer] });
    const first = comment('IC_a', world.author, 'Is a test needed?');
    await poll(threads, onHost(first));
    await assess({ concerns: [asks('They ask why.', 'IC_a')], outcome: 'ask_owner' });
    await view();
    expect(world.alerts.map(({ body }) => body)).toEqual(['They ask why.']);
    await poll(threads, onHost(first, comment('IC_b', world.author, 'Or a type?')));
    await assess({ concerns: [asks('They offer a type.', 'IC_b')], outcome: 'ask_owner' });
    await assess({ concerns: [asks('They offer a type.', 'IC_b')], outcome: 'ask_owner' });
    await view();
    expect(world.alerts.map(({ body }) => body)).toEqual(['They ask why.', 'They offer a type.']);
  });

  it.each([
    ['named', ['IC_a'], 'review_again'],
    ['did not name', [], undefined],
  ])('takes the author as done when the agent %s such an answer', async (_, answers, outcome) => {
    await poll(threads, onHost(comment('IC_a', world.author, 'The queue is gone.')));
    const waits = { decision: 'waiting' as const, note: 'It is gone.', answers };
    await assess({ concerns: [decide('T_2', waits)], outcome: 'review_again' });
    world.setFollowing({ headAt: 0 });
    expect((await view()).advice?.outcome).toBe(outcome);
  });

  it('stands out while the author handled only some concerns since the last one', async () => {
    expect((await view()).update).toMatchObject({ suggested: true });
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    await post();
    expect((await view()).update).toMatchObject({ suggested: false });
  });

  it.each([
    ['behind', -1],
    ['ahead of', 1],
  ])('compares no time of a host with a clock %s its own', async (_, direction) => {
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    await post();
    const { hostData } = record();
    const comments = hostData.comments.map((each) => ({
      ...each,
      createdAt: Date.now() + direction * 60 * 60_000,
    }));
    const { store } = world.env.daemon;
    store.updateReview(sessionId(), { hostData: { ...hostData, comments } });
    expect((await view()).update).toMatchObject({ suggested: false });
    const more = thread('T_3', [
      comment('q3', 'owner', 'Name it.'),
      comment('a3', world.author, 'Named.'),
    ]);
    await poll([...threads, more], { comments: { totalCount: 0, nodes: [] } });
    store.updateReview(sessionId(), { hostData: { ...record().hostData, comments } });
    const waits = decide('T_2', { decision: 'waiting', note: 'No test yet.' });
    await assess({ concerns: [waits, decide('T_3')] });
    expect((await view()).update).toMatchObject({ suggested: true });
  });

  it.each([
    ['finds the first comment', 'IC_9', true],
    ['sends it again', null, false],
  ])('counts from the comment that is there when a retry %s', async (_, found, suggested) => {
    vi.spyOn(world.env.host, 'addComment')
      .mockRejectedValueOnce(new Error(MAY_HAVE_PUBLISHED_TEXT))
      .mockResolvedValueOnce('IC_10');
    vi.spyOn(world.env.host, 'findOwnComment').mockResolvedValue(found);
    await ask();
    await write({ id: 'T_2', missing: 'A test.' });
    await expect(post()).rejects.toThrow();
    const more = thread('T_3', [
      comment('q3', 'owner', 'Name it.'),
      comment('a3', world.author, 'Named.'),
    ]);
    await poll([...threads, more]);
    const waits = decide('T_2', { decision: 'waiting', note: 'No test yet.' });
    await assess({ concerns: [waits, decide('T_3')] });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const retriedAt = Date.now();
    await post();
    const { update, host } = await view();
    expect(update).toMatchObject({ sent: [found ?? 'IC_10'], suggested });
    const { createdAt } = host!.comments.find(({ id }) => update!.sent.includes(id))!;
    expect(createdAt < retriedAt).toBe(found !== null);
  });

  it.each(['a read', 'one more retry'])(
    'counts from the second try when %s finds that only this one arrived',
    async (finder) => {
      vi.spyOn(world.env.host, 'addComment').mockRejectedValue(new Error(MAY_HAVE_PUBLISHED_TEXT));
      const find = vi.spyOn(world.env.host, 'findOwnComment').mockResolvedValue(null);
      await ask();
      await write({ id: 'T_2', missing: 'A test.' });
      const { body } = (await view()).update!.draft!;
      await expect(post()).rejects.toThrow();
      const more = thread('T_3', [
        comment('q3', 'owner', 'Name it.'),
        comment('a3', world.author, 'Named.'),
      ]);
      const all = [...threads, more];
      await poll(all);
      const waits = decide('T_2', { decision: 'waiting', note: 'No test yet.' });
      await assess({ concerns: [waits, decide('T_3')] });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await expect(post()).rejects.toThrow();
      expect((await view()).update).toMatchObject({ sent: [], suggested: true });
      if (finder === 'a read') await poll(all, onHost(comment('IC_9', 'owner', body)));
      else {
        find.mockResolvedValue('IC_9');
        await post();
      }
      expect((await view()).update).toMatchObject({ sent: ['IC_9'], suggested: false });
    },
  );

  it('stands out for a question to the owner only when the author did something', async () => {
    const more = thread('T_3', [comment('q3', 'owner', 'Name it.')]);
    const hello = comment('IC_a', world.author, 'I look at it.');
    await poll([threads[1]!, more], onHost(hello));
    const waits = decide('T_3', { decision: 'waiting', note: 'No name yet.' });
    const asks = { decision: 'ask_owner' as const, note: 'Do you still want it?' };
    await assess({ concerns: [decide('T_2', asks), waits] });
    expect((await view()).update).toMatchObject({ suggested: false });
    const fix = { path: 'changed.txt', line: 2 };
    await poll([threads[1]!, more], onHost(hello, comment('IC_b', world.author, 'I changed it.')));
    await assess({ concerns: [decide('T_2', { ...asks, fix }), waits] });
    expect((await view()).update).toMatchObject({ suggested: true });
  });

  it('stands out after a push only when the author handled one more concern', async () => {
    const hello = comment('IC_a', world.author, 'I look at it.');
    const all = [
      ...threads,
      thread('T_3', [comment('q3', 'owner', 'Name it.')]),
      thread('T_4', [comment('q4', 'owner', 'Move it.')]),
    ];
    const waits = (id: string) => decide(id, { decision: 'waiting', note: 'Not yet.' });
    const asks = decide('T_3', {
      decision: 'ask_owner',
      note: 'Is this name fine?',
      fix: { path: 'changed.txt', line: 2 },
    });
    const pushed = async (text: string) => {
      const headRefOid = world.push({ 'other.txt': text });
      await poll(all, { ...onHost(hello), headRefOid });
    };
    await poll(all);
    await poll(all, onHost(hello));
    await assess({ concerns: [waits('T_2'), asks, waits('T_4')] });
    expect((await view()).update).toMatchObject({ suggested: true });
    await ask();
    await write({ id: 'T_2', missing: 'A test.' }, { id: 'T_4', missing: 'The move.' });
    await post();
    await pushed('more\n');
    await assess({ concerns: [decide('T_1'), waits('T_2'), asks, waits('T_4')] });
    expect((await view()).update).toMatchObject({ suggested: false });
    await pushed('even more\n');
    await assess({ concerns: [decide('T_1'), decide('T_2'), asks, waits('T_4')] });
    expect((await view()).update).toMatchObject({ suggested: true });
  });

  it.each([
    'a comment about a thread',
    'a reply in a thread',
    'a comment about a point of a comment',
  ])('stands out once for %s after an earlier one', async (kind) => {
    const text = 'Move the retry to the queue.';
    const own = comment('IC_1', 'owner', text);
    const question = comment('q3', 'owner', 'Name it.');
    const answers = [
      comment('IC_a', world.author, 'Is this fine?'),
      comment('IC_b', world.author, 'Or like this?'),
    ];
    const inThread = kind === 'a reply in a thread';
    const waits = decide('T_2', { decision: 'waiting', note: 'Not yet.' });
    const show = async (count: number, headRefOid = record().head) => {
      const given = answers.slice(0, count);
      const third = thread('T_3', [question, ...(inThread ? given : [])]);
      const outside = onHost(own, ...(inThread ? [] : given));
      await poll([...threads, third], { ...outside, headRefOid });
    };
    await show(0);
    const point = { ...waits, text, quote: text };
    await assess({
      concerns: [decide('T_1'), waits, { ...waits, id: 'T_3' }],
      comments: [{ id: 'IC_1', points: [point] }],
    });
    const pointId = record().following.points[0]!.id;
    const id = kind === 'a comment about a point of a comment' ? pointId : 'T_3';
    const assessWith = (named: string[]) => {
      const answer = { answers: inThread ? [] : named, author_asks: true };
      const asks = decide(id, { decision: 'ask_owner', note: 'They ask.', ...answer });
      const other = { ...waits, id: id === 'T_3' ? pointId : 'T_3' };
      return assess({ concerns: [decide('T_1'), waits, other, asks] });
    };
    const isSuggested = async () => (await view()).update!.suggested;
    const tell = async () => {
      await ask();
      const left = ['T_2', id === 'T_3' ? pointId : 'T_3'];
      await write(...left.map((each) => ({ id: each, missing: 'All of it.' })));
      await post();
    };
    await show(1);
    await assessWith(['IC_a']);
    expect(await isSuggested()).toBe(true);
    await tell();
    await show(1, world.push({ 'other.txt': 'more\n' }));
    await assessWith(['IC_a']);
    expect(await isSuggested()).toBe(false);
    await show(2);
    await assessWith(['IC_b']);
    expect(await isSuggested()).toBe(true);
    await tell();
    await show(2, world.push({ 'other.txt': 'even more\n' }));
    await assessWith(['IC_b']);
    expect(await isSuggested()).toBe(false);
  });

  it.each(['a thread', 'a point of a comment'])(
    'stands out for a second fix commit of %s, and not for a rebase of the first one',
    async (kind) => {
      const { fork, git } = world.env.repo;
      const commit = (...args: string[]) => {
        git(fork, 'commit', '-q', '--allow-empty', ...args);
        git(fork, 'push', '-q', '-f', 'origin', 'HEAD:refs/pull/1/head');
        return git(fork, 'rev-parse', 'HEAD');
      };
      const text = 'Move the retry to the queue.';
      const own = comment('IC_1', 'owner', text);
      const all = [...threads, thread('T_3', [comment('q3', 'owner', 'Name it.')])];
      const waits = decide('T_2', { decision: 'waiting', note: 'Not yet.' });
      await poll(all, onHost(own));
      const point = { ...waits, text, quote: text };
      await assess({
        concerns: [decide('T_1'), waits, { ...waits, id: 'T_3' }],
        comments: [{ id: 'IC_1', points: [point] }],
      });
      const pointId = record().following.points[0]!.id;
      const [id, other] = kind === 'a thread' ? ['T_3', pointId] : [pointId, 'T_3'];
      const isSuggestedAfter = async (oid: string) => {
        await poll(all, { ...onHost(own), headRefOid: oid });
        const fix = kind === 'a thread' ? { commit: oid } : { path: 'changed.txt', line: 2 };
        const commits = kind === 'a thread' ? [] : [oid];
        const asks = decide(id, { decision: 'ask_owner', note: 'It differs.', fix, commits });
        await assess({ concerns: [decide('T_1'), waits, { ...waits, id: other }, asks] });
        return (await view()).update!.suggested;
      };
      expect(await isSuggestedAfter(commit('-m', 'Add a queue'))).toBe(true);
      await ask();
      await write({ id: 'T_2', missing: 'A test.' }, { id: other, missing: 'All of it.' });
      await post();
      const rebased = commit('--amend', '--date=2026-01-01T00:00:00Z', '-m', 'Add a queue');
      expect(await isSuggestedAfter(rebased)).toBe(false);
      expect(await isSuggestedAfter(commit('-m', 'Use the queue'))).toBe(true);
    },
  );

  it.each([
    ['a new reply', 'ask_owner', true],
    ['a new fix', 'ask_owner', true],
    ['a new reply', 'settled', false],
  ] as const)(
    'after %s to a settled concern that is then %s, stands out: %s',
    async (what, decision, expected) => {
      const question = comment('q3', 'owner', 'Name it.');
      const reply = comment('r3', world.author, 'Named it otherwise.');
      const hello = comment('IC_a', world.author, 'I look at it.');
      const show = (headRefOid = record().head, ...replies: (typeof reply)[]) =>
        poll([...threads, thread('T_3', [question, ...replies])], { ...onHost(hello), headRefOid });
      const waits = decide('T_2', { decision: 'waiting', note: 'Not yet.' });
      await poll([...threads, thread('T_3', [question])]);
      await show();
      await assess({ concerns: [decide('T_1'), waits, decide('T_3')] });
      await ask();
      await write({ id: 'T_2', missing: 'A test.' });
      await post();
      expect((await view()).update).toMatchObject({ suggested: false });
      if (what === 'a new reply') await show(undefined, reply);
      else await show(world.push({ 'other.txt': 'more\n' }));
      const fix = what === 'a new fix' ? { fix: { path: 'changed.txt', line: 2 } } : {};
      const again = decide('T_3', { decision, note: 'It differs.', ...fix });
      await assess({ concerns: [decide('T_1'), waits, again] });
      expect((await view()).update).toMatchObject({ suggested: expected });
    },
  );

  it('does not stand out when the author answered the rest on the pull request', async () => {
    await poll(threads, onHost(comment('IC_a', world.author, 'The test follows tomorrow.')));
    const waits = { decision: 'waiting' as const, note: 'It follows.', answers: ['IC_a'] };
    await assess({ concerns: [decide('T_2', waits)] });
    expect((await view()).update).toMatchObject({ suggested: false });
  });
});
