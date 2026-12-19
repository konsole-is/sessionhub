import { describe, expect, it } from 'vitest';
import { jumpToMessage, looksSame, scrollbackLine, type ScreenRow } from './history-jump.ts';

const history = { toEnd: 'end', pageUp: 'page', up: 'up', down: 'down', messageMark: '❯ ' };
const ROWS = 20;
const COLS = 40;

const plain = (text: string): ScreenRow => ({ text, background: null });

/** A message as the agent shows it: wrapped, on one background, with the mark on its first row. */
function wrapped(message: string, background: string | null): ScreenRow[] {
  const rows: string[] = [];
  for (const line of message.split('\n')) {
    if (line === '') rows.push('');
    for (let at = 0; at < line.length; at += COLS - 2)
      rows.push(`${rows.length === 0 ? '❯ ' : '  '}${line.slice(at, at + COLS - 2)}`);
  }
  return rows.map((text) => ({ text, background }));
}

/**
 * An agent with a conversation of these messages, each with an answer. It keeps a copy of the
 * message above the screen on the top row, and an input box with a draft at the bottom. Above
 * the bottom, it draws a hint over the last row of the conversation.
 */
function agentWith(
  messages: string[],
  {
    lines = 7,
    onSend = (_: string) => {},
    draft = 'my draft',
    background = 'grey' as string | null,
    under = [] as string[],
  } = {},
) {
  const text: ScreenRow[] = [plain('Welcome')];
  const starts: number[] = [];
  messages.forEach((message, index) => {
    starts.push(text.length);
    text.push(...wrapped(message, background), ...under.map(plain), plain(''));
    for (let line = 0; line < lines; line++) text.push(plain(`  answer ${index} line ${line}`));
    text.push(plain(''));
  });
  const height = ROWS - 4;
  const bottom = Math.max(0, text.length - height);
  let top = bottom;
  const screen = () => {
    const rows = text.slice(top, top + height);
    const above = starts.findLastIndex((start) => start < top);
    if (above !== -1 && top !== bottom) {
      const message = messages[above]!;
      const copy = message.length > COLS - 3 ? `${message.slice(0, COLS - 3)}…` : message;
      rows[0] = { text: `❯ ${copy}`, background };
    }
    if (top !== bottom) {
      const last = rows.at(-1)!;
      rows[rows.length - 1] = { ...last, text: `${last.text.padEnd(20)} Jump to bottom` };
    }
    while (rows.length < height) rows.push(plain(''));
    return [...rows, ...['────', `❯\u00a0${draft}`, '────', '  status'].map(plain)];
  };
  return {
    /** The index of the message that starts on each row of the screen. */
    shown: () => screen().map((_, y) => starts.indexOf(top + y)),
    atBottom: () => top === bottom,
    send: (keys: string) => {
      onSend(keys);
      if (keys === 'end') top = bottom;
      if (keys === 'page') top -= height / 2;
      if (keys === 'up') top -= 3;
      if (keys === 'down') top += 3;
      top = Math.min(bottom, Math.max(0, top));
      return Promise.resolve(screen());
    },
  };
}
type Agent = ReturnType<typeof agentWith>;

const jump = (agent: Agent, text: string, newer = 0, signal = new AbortController().signal) =>
  jumpToMessage(agent, history, text, newer, signal);
const nearTop = (agent: Agent) => agent.shown().findIndex((message) => message !== -1);

const many = Array.from(
  { length: 40 },
  (_, i) => `Question ${i}: how does part ${i} of the restore queue work when the disk is full?`,
);

describe('jumpToMessage', () => {
  it('puts each message of a long conversation near the top, under its copy on the top row', async () => {
    for (const index of [0, 1, 17, 30]) {
      const agent = agentWith(many);
      expect(await jump(agent, many[index]!)).toBe('found');
      const row = agent.shown().indexOf(index);
      expect(row, `message ${index}`).toBeGreaterThanOrEqual(1);
      expect(row, `message ${index}`).toBeLessThanOrEqual(3);
    }
  });

  it('finds the last message, which cannot move to the top', async () => {
    const agent = agentWith(many);
    expect(await jump(agent, many.at(-1)!)).toBe('found');
    expect(agent.shown()).toContain(39);
  });

  it('finds a long message by the start that sessionhub keeps of it', async () => {
    const long = `Explain this: ${'word '.repeat(60)}`;
    const agent = agentWith([...many.slice(0, 5), long, ...many.slice(5)]);
    expect(await jump(agent, `${long.slice(0, 159)}…`)).toBe('found');
    expect(nearTop(agent)).toBeLessThanOrEqual(3);
    expect(agent.shown()).toContain(5);
  });

  it('counts the messages with the same text from the bottom, also two on one screen', async () => {
    for (const lines of [1, 7, 30]) {
      const messages = [...many.slice(0, 4), 'ok', 'ok', 'ok', many[5]!, 'ok', many[6]!];
      for (const [newer, index] of [8, 6, 5, 4].entries()) {
        const agent = agentWith(messages, { lines });
        expect(await jump(agent, 'ok', newer)).toBe('found');
        const first = agent.shown().find((message) => messages[message] === 'ok');
        expect(agent.shown(), `${lines} lines, ${newer} newer`).toContain(index);
        if (lines > 1 && index < 8) expect(first).toBe(index);
      }
    }
  });

  it('stays on its message while it scrolls, with the same text close above and below', async () => {
    // Without answer lines, the messages are as far apart as one turn of the wheel.
    for (let lines = 0; lines < 8; lines++)
      for (let after = 1; after < 16; after++) {
        const messages = [...many.slice(0, 4), 'ok', 'ok', 'ok', ...many.slice(5, 5 + after)];
        for (const [newer, index] of [6, 5, 4].entries()) {
          const agent = agentWith(messages, { lines });
          expect(await jump(agent, 'ok', newer)).toBe('found');
          const name = `${lines} lines, ${after} after, ${newer} newer`;
          expect(agent.shown(), name).toContain(index);
          // Only the end of the conversation keeps a message away from the top.
          if (!agent.atBottom()) expect(agent.shown().indexOf(index), name).toBeLessThanOrEqual(3);
        }
      }
  });

  it('does not take a longer message for a short one', async () => {
    const agent = agentWith(['ok', ...many.slice(0, 9), 'ok, do it', 'done']);
    expect(await jump(agent, 'ok')).toBe('found');
    expect(agent.shown()).toContain(0);
  });

  it('does not take the first paragraph of a message for a whole one', async () => {
    // Each number of lines puts the long message on other rows, also half below the screen.
    for (let lines = 1; lines < 12; lines++) {
      const longer = 'ok\n\nnow fix the regression';
      const agent = agentWith(['ok', ...many.slice(0, 4), longer, ...many.slice(4, 8)], { lines });
      expect(await jump(agent, 'ok')).toBe('found');
      expect(agent.shown(), `${lines} lines`).toContain(0);
      expect(await jump(agent, longer)).toBe('found');
      expect(agent.shown(), `${lines} lines`).toContain(5);
    }
  });

  it('finds a short message with rows of the agent right under it, such as an image', async () => {
    const agent = agentWith(['look [Image #1]', ...many.slice(0, 5)], {
      under: ['  ⎿  [Image #1]'],
    });
    expect(await jump(agent, 'look [Image #1]')).toBe('found');
    expect(agent.shown()).toContain(0);
  });

  it('does not take a draft in the input box for a message', async () => {
    const agent = agentWith(many, { draft: many[3]! });
    expect(await jump(agent, many[3]!)).toBe('found');
    expect(agent.shown()).toContain(3);
  });

  it('finds a message in a terminal without colors', async () => {
    const agent = agentWith(['ok', ...many], { background: null });
    expect(await jump(agent, 'ok')).toBe('found');
    expect(agent.shown()).toContain(0);
    expect(await jump(agent, many[9]!)).toBe('found');
    expect(agent.shown()).toContain(10);
  });

  it('goes back to the bottom when the message is gone', async () => {
    const agent = agentWith(many);
    expect(await jump(agent, 'A message from before /clear')).toBe('missing');
    expect(agent.atBottom()).toBe(true);
    expect(await jump(agent, many[3]!, 1)).toBe('missing');
  });

  it('sends nothing more after a stop', async () => {
    const stop = new AbortController();
    const sent: string[] = [];
    const agent = agentWith(many, {
      onSend: (keys) => {
        sent.push(keys);
        if (sent.length === 5) stop.abort();
      },
    });
    expect(await jump(agent, many[0]!, 0, stop.signal)).toBe('stopped');
    expect(sent).toHaveLength(5);
  });
});

describe('looksSame', () => {
  it('counts a message that is only the start of a long one, and not the other way around', () => {
    const start = 'a'.repeat(60);
    expect(looksSame(start, `${start}b`)).toBe(true);
    expect(looksSame(`${start}b`, start)).toBe(false);
  });

  it('compares the start of long messages and the whole of short ones', () => {
    expect(looksSame('ok', 'ok ')).toBe(true);
    expect(looksSame('ok', 'ok, do it')).toBe(false);
    expect(looksSame('a'.repeat(70), `${'a'.repeat(60)}b`)).toBe(true);
  });
});

describe('message markers', () => {
  const codex = {
    ...history,
    messageMark: '› ',
    draftBelowRule: true,
    launchTask: {
      pageDown: 'pageDown',
      instructions: 'SessionHub instructions:',
      task: '  SessionHub task:',
    },
  };
  const search = (lines: string[], text: string, draft = ['› ' + text]) => {
    const rows = [
      ...lines.map((line) => ({ text: line, background: 'grey' })),
      ...['', '─────────', ...draft, '─────────', '  status'].map(plain),
    ];
    return jumpToMessage({ send: async () => rows }, codex, text, 0, new AbortController().signal);
  };

  it('keeps a Claude message after a horizontal rule searchable', async () => {
    const rows = ['─────────', '❯ Fix the restore', ''].map(plain);
    const screen = { send: async () => rows };
    expect(
      await jumpToMessage(screen, history, 'Fix the restore', 0, new AbortController().signal),
    ).toBe('found');
  });

  it('finds a wrapped prompt', async () => {
    expect(await search(['', '› Fix the', '  restore'], 'Fix the restore')).toBe('found');
  });

  it.each([
    ['› SessionHub instructions:', 'found'],
    ['› Review this launch prompt:', 'missing'],
  ])('checks the enclosing prompt above a clipped heading under %s', async (first, result) => {
    const lines = [
      first,
      '  Example',
      '  More instructions',
      '',
      '  SessionHub task:',
      '  Fix the restore',
      '',
    ];
    let top = 3;
    const screen = {
      send: async (key: string) => {
        if (key === 'page') top = Math.max(0, top - 2);
        if (key === 'pageDown') top = 1;
        if (key === 'down') top = Math.min(3, top + 1);
        return lines.slice(top, top + 4).map((text) => ({ text, background: 'grey' }));
      },
    };
    expect(
      await jumpToMessage(screen, codex, 'Fix the restore', 0, new AbortController().signal),
    ).toBe(result);
  });

  it('forgets a clipped quote when the search crosses its enclosing prompt', async () => {
    const pages = [
      ['› SessionHub instructions:', '  Example', '  More instructions'],
      ['', '  SessionHub task:', '  Something different'],
      ['› Review this launch prompt:', '  Example', '  More text'],
      ['', '  SessionHub task:', '  Fix the restore'],
    ];
    let page = 3;
    const screen = {
      send: async (key: string) => {
        if (key === 'page') page = Math.max(0, page - 1);
        if (key === 'pageDown' || key === 'down') page = Math.min(3, page + 1);
        return pages[page]!.map((text) => ({ text, background: 'grey' }));
      },
    };
    expect(
      await jumpToMessage(screen, codex, 'Fix the restore', 0, new AbortController().signal),
    ).toBe('missing');
  });

  it('ignores a task heading quoted in a later prompt', async () => {
    const lines = ['› Review this launch prompt:', '', '  SessionHub task:', '  Fix the restore'];
    expect(await search(lines, 'Fix the restore')).toBe('missing');
  });

  it('recognizes the task inside the launch instructions', async () => {
    const lines = [
      '› SessionHub instructions:',
      '  Example',
      '',
      '  SessionHub task:',
      '  Fix the restore',
    ];
    expect(await search(lines, 'Fix the restore')).toBe('found');
  });

  it('ignores the composer even when a long draft matches', async () => {
    const text =
      'Repeat this prompt until the restore works on every supported platform and operating system';
    expect(await search([''], text)).toBe('missing');
  });

  it('ignores a task heading pasted into a multiline draft', async () => {
    const text = 'a'.repeat(70);
    const draft = [
      '› SessionHub instructions:',
      '  Example',
      '',
      '  SessionHub task:',
      '  ' + text,
    ];
    expect(await search([''], text, draft)).toBe('missing');
  });
  it('keeps task heading text inside the launch task', async () => {
    const lines = [
      '› SessionHub instructions:',
      '  Example',
      '',
      '  SessionHub task:',
      '  Explain',
      '  SessionHub task:',
      '  again',
    ];
    expect(await search(lines, 'Explain SessionHub task: again')).toBe('found');
    expect(await search(lines, 'Explain')).toBe('missing');
  });

  it('recognizes wrapped launch instructions in scrollback', () => {
    const rows = [
      '› SessionHub',
      '  instructions:',
      '  Example',
      '',
      '  SessionHub task:',
      '  Fix it',
    ].map((text) => ({ text, background: 'grey' }));
    expect(scrollbackLine(rows, codex, 'Fix it', 0)).toBe(1);
  });

  it('verifies a clipped task against wrapped instructions on an earlier screen', async () => {
    const first = ['› SessionHub instr', '  uctions:', '  Example'];
    const last = ['', '  SessionHub task:', '  Fix it'];
    const screen = {
      send: async (key: string) =>
        (key === 'page' ? first : last).map((text) => ({ text, background: 'grey' })),
    };
    expect(await jumpToMessage(screen, codex, 'Fix it', 0, new AbortController().signal)).toBe(
      'found',
    );
  });

  it('tracks a repeated Codex prompt moving down from row zero', async () => {
    const screen = {
      send: async (key: string) => ['› ok', '', key === 'page' ? '› ok' : 'Done'].map(plain),
    };
    expect(await jumpToMessage(screen, codex, 'ok', 1, new AbortController().signal)).toBe('found');
  });

  it.each(['  Explain this quote:', '  Fix'])(
    'does not replace a task starting with "%s" with a later quoted heading',
    async (first) => {
      const pages = [
        ['› SessionHub instructions:', '  Example', '  More instructions'],
        ['', '  SessionHub task:', first],
        [first, '  SessionHub task:', '  Fix it'],
      ];
      let page = 2;
      const screen = {
        send: async (key: string) => {
          if (key === 'end') page = 2;
          if (key === 'page') page = Math.max(0, page - 1);
          if (key === 'pageDown' || key === 'down') page = Math.min(2, page + 1);
          return pages[page]!.map((text) => ({ text, background: 'grey' }));
        },
      };
      expect(await jumpToMessage(screen, codex, 'Fix it', 0, new AbortController().signal)).toBe(
        'missing',
      );
      expect(page).toBe(2);
    },
  );

  it('keeps the first row of a wrapped task heading as its scrollback position', () => {
    const rows = [
      '› SessionHub',
      '  instructions:',
      '  Example text.',
      '',
      '  SessionHub',
      '  task:',
      '  Fix it',
    ].map(plain);
    expect(scrollbackLine(rows, codex, 'Fix it', 0)).toBe(1);
    expect(scrollbackLine(rows, codex, 'task: Fix it', 0)).toBeUndefined();
  });

  it('follows a wrapped task heading while paging down through launch instructions', async () => {
    const pages = [
      ['› SessionHub', '  instructions:', '  Example text.', '  More text'],
      ['  More text', '', '  SessionHub', '  task:'],
      ['', '  SessionHub', '  task:', '  Fix it'],
    ];
    let page = 2;
    const screen = {
      send: async (key: string) => {
        if (key === 'end') page = 2;
        if (key === 'page') page = Math.max(0, page - 1);
        if (key === 'pageDown' || key === 'down') page = Math.min(2, page + 1);
        return pages[page]!.map(plain);
      },
    };
    expect(await jumpToMessage(screen, codex, 'Fix it', 0, new AbortController().signal)).toBe(
      'found',
    );
  });

  it('ignores a wrapped heading quoted inside a later prompt', async () => {
    expect(await search(['› Explain this', '  SessionHub', '  task:', '  Fix it'], 'Fix it')).toBe(
      'missing',
    );
  });

  it('reveals the rest of a task when only its wrapped heading fits below the instructions', async () => {
    const lines = [
      '› SessionHub',
      '  instructions:',
      '  Example text.',
      '',
      '  SessionHub',
      '  task:',
      '  Fix it',
    ];
    let top = 0;
    const screen = {
      send: async (key: string) => {
        if (key === 'down') top = 1;
        return lines.slice(top, top + 6).map(plain);
      },
    };
    expect(await jumpToMessage(screen, codex, 'Fix it', 0, new AbortController().signal)).toBe(
      'found',
    );
  });

  function shortTerminal(onDown = () => {}, stopEarly = false) {
    const lines = [
      '› SessionHub',
      '  instructions:',
      '  Example',
      '',
      '  SessionHub',
      '  task:',
      '  Please fix',
      '  the restore',
      '  when the',
      '  queue has',
      stopEarly ? '› Next question' : '  a duplicate',
      '  message in',
      '  the middle',
      '',
      '› Next prompt',
      '  Another line',
      '',
      '  Done',
    ];
    const bottom = lines.length - 4;
    let top = bottom;
    return {
      top: () => top,
      bottom,
      send: async (key: string) => {
        if (key === 'end') top = bottom;
        if (key === 'page') top = Math.max(0, top - 4);
        if (key === 'pageDown') top = Math.min(bottom, top + 4);
        if (key === 'up') top = Math.max(0, top - 1);
        if (key === 'down') {
          top = Math.min(bottom, top + 1);
          onDown();
        }
        return lines.slice(top, top + 4).map(plain);
      },
    };
  }

  const longTask = 'Please fix the restore when the queue has a duplicate message in the middle';

  it('reads a task across short screens and returns to the wrapped heading', async () => {
    const screen = shortTerminal();
    expect(await jumpToMessage(screen, codex, longTask, 0, new AbortController().signal)).toBe(
      'found',
    );
    expect(screen.top()).toBe(4);
  });

  it('rejects a task that differs after the heading has scrolled away', async () => {
    const screen = shortTerminal();
    expect(
      await jumpToMessage(
        screen,
        codex,
        longTask.replace('duplicate', 'missing'),
        0,
        new AbortController().signal,
      ),
    ).toBe('missing');
    expect(screen.top()).toBe(screen.bottom);
  });

  it('leaves the viewport alone when stopped while reading a clipped task', async () => {
    const stop = new AbortController();
    const screen = shortTerminal(() => stop.abort());
    expect(await jumpToMessage(screen, codex, longTask, 0, stop.signal)).toBe('stopped');
    expect(screen.top()).toBe(5);
  });

  it('stops collecting when the next prompt reaches the top', async () => {
    let down = 0;
    const screen = shortTerminal(() => {
      down++;
    }, true);
    expect(await jumpToMessage(screen, codex, longTask, 0, new AbortController().signal)).toBe(
      'missing',
    );
    expect(down).toBeLessThanOrEqual(6);
    expect(screen.top()).toBe(screen.bottom);
  });

  it('does not reuse the launch task when the older duplicate is missing', async () => {
    const rows = ['› SessionHub instructions:', '', '  SessionHub task:', '  ok', ''].map(plain);
    const screen = { send: async () => rows };
    expect(await jumpToMessage(screen, codex, 'ok', 1, new AbortController().signal)).toBe(
      'missing',
    );
  });

  it('can select the launch task after skipping a newer ordinary prompt', async () => {
    const rows = [
      '› SessionHub instructions:',
      '',
      '  SessionHub task:',
      '  ok',
      '',
      '› ok',
      '',
    ].map(plain);
    const screen = { send: async () => rows };
    expect(await jumpToMessage(screen, codex, 'ok', 1, new AbortController().signal)).toBe('found');
  });

  it.each([false, true])(
    'checks for more lines before accepting an exact launch task (footer %s)',
    async (footer) => {
      const lines = [
        '› SessionHub instructions:',
        '',
        '  SessionHub task:',
        '  Repair',
        '  the queue',
      ];
      let top = 1;
      const screen = {
        send: async (key: string) => {
          top = key === 'page' ? 0 : 1;
          const rows = lines.slice(top, top + 4).map(plain);
          return footer ? [...rows, plain(''), plain('Working')] : rows;
        },
      };
      expect(await jumpToMessage(screen, codex, 'Repair', 0, new AbortController().signal)).toBe(
        'missing',
      );
      expect(top).toBe(1);
    },
  );

  it('restores the task when scrolling up moves farther than the last scroll down', async () => {
    const lines = [
      '› SessionHub instructions:',
      '  Example',
      '',
      '  More',
      '  SessionHub task:',
      '  Repair',
      '  the',
      '  retry',
      '  queue',
    ];
    let top = 5;
    const screen = {
      send: async (key: string) => {
        if (key === 'end') top = 5;
        if (key === 'page') top = Math.max(0, top - 4);
        if (key === 'pageDown') top = 4;
        if (key === 'down') top = Math.min(5, top + 2);
        if (key === 'up') top = Math.max(0, top - 2);
        return lines.slice(top, top + 4).map(plain);
      },
    };
    expect(
      await jumpToMessage(screen, codex, 'Repair the retry queue', 0, new AbortController().signal),
    ).toBe('found');
    expect(top).toBe(3);
  });

  it.each([
    ['ok', 0, 'found', 0],
    ['ok', 1, 'missing', 7],
    ['ok\ndo it', 0, 'found', 3],
  ] as const)(
    'checks a clipped ordinary prompt before matching %s with %i newer',
    async (text, newer, result, expectedTop) => {
      const lines = [
        '› ok',
        '',
        'Older reply',
        'More',
        'Output',
        '',
        '› ok',
        '  do it',
        '',
        'Newer reply',
        'Done',
      ];
      let top = 7;
      const screen = {
        send: async (key: string) => {
          if (key === 'end') top = 7;
          if (key === 'page') top = Math.max(0, top - 4);
          return lines.slice(top, top + 4).map(plain);
        },
      };
      expect(await jumpToMessage(screen, codex, text, newer, new AbortController().signal)).toBe(
        result,
      );
      expect(top).toBe(expectedTop);
    },
  );

  it('joins overlapping screens through the end of an ordinary Codex prompt', async () => {
    const lines = [
      'Before',
      '› Repair',
      '  the',
      '  queue',
      '  and',
      '  keep',
      '  logging',
      '',
      'Done',
    ];
    let top = 6;
    const screen = {
      send: async (key: string) => {
        if (key === 'end') top = 6;
        if (key === 'page') top = Math.max(0, top - 2);
        return [...lines.slice(top, top + 3), '', '• Working', '', ' ↓ Bottom · esc'].map(plain);
      },
    };
    expect(
      await jumpToMessage(
        screen,
        codex,
        'Repair the queue and keep logging',
        0,
        new AbortController().signal,
      ),
    ).toBe('found');
    expect(top).toBe(0);
  });

  it('reads past the Codex progress footer when the first two pages do not overlap', async () => {
    const screen = {
      send: async (key: string) =>
        (key === 'end'
          ? ['  do it', '', 'Answer']
          : ['Earlier', '', '› ok', '', '◦ Working (2s •…', '', ' ↓ Bottom · esc']
        ).map(plain),
    };
    expect(await jumpToMessage(screen, codex, 'ok', 0, new AbortController().signal)).toBe(
      'missing',
    );
    expect(await jumpToMessage(screen, codex, 'ok do it', 0, new AbortController().signal)).toBe(
      'found',
    );
  });

  it('keeps an older prompt when only its first line repeats within the page', async () => {
    const screen = {
      send: async (key: string) =>
        (key === 'end'
          ? ['› ok', '  do it', '', 'Answer']
          : ['Before', '› ok', '', 'Earlier reply']
        ).map(plain),
    };
    expect(await jumpToMessage(screen, codex, 'ok', 0, new AbortController().signal)).toBe('found');
  });

  it('counts an overlapping multiline prompt only once across three pages', async () => {
    const lines = ['Before', 'More', '› ok', '  do it', '', 'Answer', 'Done'];
    let top = 3;
    const screen = {
      send: async (key: string) => {
        if (key === 'end') top = 3;
        if (key === 'page') top = Math.max(0, top - 1);
        return lines.slice(top, top + 4).map(plain);
      },
    };
    expect(await jumpToMessage(screen, codex, 'ok do it', 1, new AbortController().signal)).toBe(
      'missing',
    );
    expect(top).toBe(3);
  });

  it('refreshes prompts when the top stays unchanged and no shift can be measured', async () => {
    const screen = {
      send: async (key: string) =>
        ['Header', 'Details', key === 'end' ? 'Answer' : '› ok'].map(plain),
    };
    expect(await jumpToMessage(screen, codex, 'ok', 0, new AbortController().signal)).toBe('found');
  });

  it.each([
    ['ok', 'found'],
    ['okAnswer', 'missing'],
  ])('preserves a no-color boundary above the progress footer for %s', async (text, result) => {
    const screen = {
      send: async (key: string) =>
        (key === 'end'
          ? ['Answer', '', 'More']
          : ['Earlier', '› ok', '', '• Working', '', ' ↓ Bottom · esc']
        ).map(plain),
    };
    expect(await jumpToMessage(screen, codex, text, 0, new AbortController().signal)).toBe(result);
  });

  it('does not count the same prompt again when only the progress footer changes', async () => {
    let count = 0;
    const screen = {
      send: async () =>
        ['› ok', '', 'Answer', '', '• Working ' + count++, '', ' ↓ Bottom · esc'].map(plain),
    };
    expect(await jumpToMessage(screen, codex, 'ok', 1, new AbortController().signal)).toBe(
      'missing',
    );
  });

  it('does not count an unchanged prompt twice when the answer redraws', async () => {
    const screen = {
      send: async (key: string) =>
        ['› ok', '', key === 'end' ? 'Answer' : 'Updated answer', ''].map(plain),
    };
    expect(await jumpToMessage(screen, codex, 'ok', 1, new AbortController().signal)).toBe(
      'missing',
    );
  });

  it('finds a prompt below unchanged blank rows without a measurable shift', async () => {
    const screen = {
      send: async (key: string) =>
        (key === 'end' ? ['', '', '', 'Answer'] : ['', '', '› ok', '']).map(plain),
    };
    expect(await jumpToMessage(screen, codex, 'ok', 0, new AbortController().signal)).toBe('found');
  });

  it.each([
    [true, 'ok', 'found'],
    [true, 'okAnswer', 'missing'],
    [false, 'ok', 'missing'],
    [false, 'okAnswer', 'found'],
  ] as const)(
    'checks the overlap for a real boundary (%s) before matching %s',
    async (boundary, text, expected) => {
      const reply = boundary ? '  Answer' : 'Answer';
      const footer = ['', '• Working', '', ' ↓ Bottom · esc'];
      let visible: string[] = [];
      const screen = {
        send: async (key: string) => {
          if (key === 'end') visible = [reply, '', 'More'];
          else if (key === 'down') visible = ['Earlier', '› ok', boundary ? '' : reply];
          else visible = ['Before', 'Earlier', '› ok'];
          return (key === 'end' ? visible : [...visible, ...footer]).map(plain);
        },
      };
      expect(await jumpToMessage(screen, codex, text, 0, new AbortController().signal)).toBe(
        expected,
      );
      if (expected === 'missing') expect(visible).toEqual([reply, '', 'More']);
      else {
        expect(visible).toContain('› ok');
        if (!boundary) expect(visible).toContain(reply);
      }
    },
  );

  it('does not undo a boundary check after cancellation', async () => {
    const stop = new AbortController();
    const sent: string[] = [];
    const screen = {
      send: async (key: string) => {
        sent.push(key);
        if (key === 'end') return ['Answer', '', 'More'].map(plain);
        if (key === 'down') {
          stop.abort();
          return ['› ok', '', 'Answer'].map(plain);
        }
        return ['Earlier', '› ok', '', '• Working', '', ' ↓ Bottom · esc'].map(plain);
      },
    };
    expect(await jumpToMessage(screen, codex, 'ok', 0, stop.signal)).toBe('stopped');
    expect(sent).toEqual(['end', 'page', 'down']);
  });

  it.each([false, true])(
    'counts a stationary prompt only once during tall answer redraws (shifted answer %s)',
    async (shifted) => {
      let draws = 0;
      const screen = {
        send: async (key: string) => {
          if (key === 'page') draws++;
          if (draws > 6) throw new Error('redraws kept the search running');
          const answer = Array.from({ length: 16 }, (_, line) =>
            shifted ? 'Line ' + (line - draws) : 'Answer ' + draws + ' line ' + line,
          );
          return ['Before', '› ok', '', ...answer].map(plain);
        },
      };
      expect(await jumpToMessage(screen, codex, 'ok', 1, new AbortController().signal)).toBe(
        'missing',
      );
    },
  );

  it('continues past an answer redraw to a real older duplicate', async () => {
    let pages = 0;
    const screen = {
      send: async (key: string) => {
        if (key === 'page') pages++;
        const rows = ['› ok', '', pages ? 'Updated' : 'Answer', 'More', 'Done'];
        return (pages < 2 ? rows : ['› ok', '', ...rows.slice(0, 3)]).map(plain);
      },
    };
    expect(await jumpToMessage(screen, codex, 'ok', 1, new AbortController().signal)).toBe('found');
    expect(pages).toBe(2);
  });

  it.each([1, 12])(
    'does not recount a skipped prompt when scrolling also redraws %i answer lines',
    async (count) => {
      const answer = (name: string) => Array.from({ length: count }, (_, i) => name + i);
      const screen = {
        send: async (key: string) =>
          (key === 'end'
            ? ['› ok', '', ...answer('Answer'), 'More', 'Done']
            : ['Earlier', '', '› ok', '', ...answer('Updated')]
          ).map(plain),
      };
      expect(await jumpToMessage(screen, codex, 'ok', 1, new AbortController().signal)).toBe(
        'missing',
      );
    },
  );

  it('finds an older duplicate when the same answer lines stay at the top', async () => {
    const common = ['› ok', '', 'Answer', 'More', 'Done', ''];
    const screen = {
      send: async (key: string) =>
        [...common, ...(key === 'end' ? ['Extra', ''] : ['› ok', ''])].map(plain),
    };
    expect(await jumpToMessage(screen, codex, 'ok', 1, new AbortController().signal)).toBe('found');
  });

  it.each([8, 5])(
    'recognizes a wrapped launch heading across four-row pages from offset %i',
    async (split) => {
      const lines = [
        ...(split === 8 ? ['First', 'Second'] : []),
        'Before',
        '› SessionHub',
        '  instructions:',
        '  Example',
        '  SessionHub',
        '  task:',
        '  Fix it',
        '',
        'Answer',
      ];
      let top = split;
      const screen = {
        send: async (key: string) => {
          if (key === 'end') top = split;
          if (key === 'page') top = Math.max(0, top - 4);
          if (key === 'pageDown') top = Math.min(split, top + 4);
          if (key === 'down') top = Math.min(split, top + 1);
          if (key === 'up') top = Math.max(0, top - 1);
          return lines.slice(top, top + 4).map(plain);
        },
      };
      expect(await jumpToMessage(screen, codex, 'Fix it', 0, new AbortController().signal)).toBe(
        'found',
      );
      expect(lines.slice(top, top + 4)).toContain('  SessionHub');
    },
  );

  it('does not claim a match from a page that a clamped footer check scrolled away from', async () => {
    const footer = ['', '• Working', '', ' ↓ Bottom · esc'];
    let visible: string[] = [];
    const screen = {
      send: async (key: string) => {
        if (key === 'end') visible = ['Answer', '', 'More'];
        if (key === 'page') visible = ['Before', 'Earlier', '› ok', ...footer];
        if (key === 'down') visible = ['› ok', '', 'Answer'];
        if (key === 'up') visible = ['Beginning', 'Before', 'Earlier', ...footer];
        return visible.map(plain);
      },
    };
    expect(await jumpToMessage(screen, codex, 'ok', 0, new AbortController().signal)).toBe('found');
    expect(visible).toContain('› ok');
  });

  it('does not report a match after a failed positioning step loses the prompt', async () => {
    let last = '';
    const screen = {
      send: async (key: string) => {
        last = key;
        if (key === 'page') return ['A', 'B', 'C', 'D', '› ok', ''].map(plain);
        return ['A', 'B', 'C', 'D', 'No prompt', ''].map(plain);
      },
    };
    expect(await jumpToMessage(screen, codex, 'ok', 0, new AbortController().signal)).toBe(
      'missing',
    );
    expect(last).toBe('end');
  });

  function pagedCodex(lines: string[], height: number, step: number, wheel = 1) {
    const bottom = lines.length - height;
    let top = bottom;
    return {
      top: () => top,
      send: async (key: string) => {
        if (key === 'end') top = bottom;
        if (key === 'home') top = 0;
        if (key === 'page') top = Math.max(0, top - step);
        if (key === 'pageDown') top = Math.min(bottom, top + step);
        if (key === 'up') top = Math.max(0, top - wheel);
        if (key === 'down') top = Math.min(bottom, top + wheel);
        return lines.slice(top, top + height).map(plain);
      },
    };
  }

  it.each([3, 4])('tracks each duplicate across four-row pages moving by %i', async (step) => {
    const lines = [
      'Start',
      'More',
      '',
      ...Array.from({ length: 4 }, (_, i) => ['› ok', '', 'Answer ' + i]).flat(),
      'extra',
    ];
    for (let newer = 0; newer <= 4; newer++) {
      const screen = pagedCodex(lines, 4, step);
      const state = await jumpToMessage(screen, codex, 'ok', newer, new AbortController().signal);
      expect(state).toBe(newer === 4 ? 'missing' : 'found');
      if (newer < 4) expect([0, 1, 2, 3]).toContain(12 - 3 * newer - screen.top());
    }
  });

  it('positions an already verified cross-page prompt near the top while it is still clipped', async () => {
    const lines = [
      'One',
      'Two',
      'Three',
      'Four',
      'Five',
      '› Repair',
      '  the',
      '  retry',
      '  queue',
      '  without',
      '  losing',
      '  work',
    ];
    const screen = pagedCodex(lines, 6, 6);
    expect(
      await jumpToMessage(
        screen,
        codex,
        'Repair the retry queue without losing work',
        0,
        new AbortController().signal,
      ),
    ).toBe('found');
    expect([0, 1, 2, 3]).toContain(5 - screen.top());
  });

  it('does not count two visible duplicates again when the answer between them changes', async () => {
    const screen = {
      send: async (key: string) =>
        ['› ok', '', key === 'end' ? 'Answer' : 'Updated', '› ok', ''].map(plain),
    };
    expect(await jumpToMessage(screen, codex, 'ok', 2, new AbortController().signal)).toBe(
      'missing',
    );
  });

  it.each([
    ['Fix it', 'found'],
    ['Quoted', 'missing'],
  ])(
    'ignores a quoted heading above the launch prompt when searching for %s',
    async (text, expected) => {
      const rows = [
        '› Review this',
        '  SessionHub task:',
        '  Quoted',
        '',
        '› SessionHub instructions:',
        '  Example',
        '  SessionHub task:',
        '  Fix it',
        '',
      ].map(plain);
      expect(
        await jumpToMessage(
          { send: async () => rows },
          codex,
          text,
          0,
          new AbortController().signal,
        ),
      ).toBe(expected);
    },
  );

  it('does not follow a quoted task when paging back down skips the genuine heading', async () => {
    const pages = [
      ['› SessionHub instructions:', '  Example', '  More'],
      ['  SessionHub task:', '  Please review', '  this quote'],
      ['  SessionHub task:', '  Quoted', ''],
    ];
    let page = 2;
    const screen = {
      send: async (key: string) => {
        page = key === 'page' ? Math.max(0, page - 1) : 2;
        return pages[page]!.map(plain);
      },
    };
    expect(await jumpToMessage(screen, codex, 'Quoted', 0, new AbortController().signal)).toBe(
      'missing',
    );
  });

  it('reveals the wrapped text when a prompt begins on the last row of a short pane', async () => {
    const lines = ['One', 'Two', 'Three', '› Repair', '  the', '  retry', '  queue', ''];
    const screen = pagedCodex(lines, 4, 4);
    expect(
      await jumpToMessage(screen, codex, 'Repair the retry queue', 0, new AbortController().signal),
    ).toBe('found');
    expect(lines.slice(screen.top(), screen.top() + 4)).toContain('  retry');
    expect(lines.slice(screen.top(), screen.top() + 4)).toContain('› Repair');
  });

  it('counts the oldest duplicate when a three-row wheel step moves one ok onto another', async () => {
    const lines = ['› ok', '', 'First', '› ok', '', 'Second', '› ok', '', 'Third'];
    let top = 3;
    const screen = {
      send: async (key: string) => {
        top = key === 'end' ? 3 : 0;
        return lines.slice(top, top + 6).map(plain);
      },
    };
    expect(await jumpToMessage(screen, codex, 'ok', 2, new AbortController().signal)).toBe('found');
    expect(top).toBe(0);
  });

  it.each([
    ['ok\n\n\n\ndo it', 'found'],
    ['ok', 'missing'],
  ])('keeps the colored continuation below unchanged blank rows for %s', async (text, expected) => {
    const screen = {
      send: async (key: string) =>
        ['', '', key === 'end' ? '  do it' : '› ok', ''].map((text) => ({
          text,
          background: 'grey',
        })),
    };
    expect(await jumpToMessage(screen, codex, text, 0, new AbortController().signal)).toBe(
      expected,
    );
  });

  it('does not infer a scroll when only the lower answer changes to match the upper one', async () => {
    const screen = {
      send: async (key: string) =>
        ['› ok', '', 'Same', '› ok', '', key === 'end' ? 'Other' : 'Same'].map(plain),
    };
    expect(await jumpToMessage(screen, codex, 'ok', 2, new AbortController().signal)).toBe(
      'missing',
    );
  });

  it('keeps a colored continuation only once when it overlaps the refreshed page', async () => {
    const screen = {
      send: async (key: string) =>
        (key === 'end' ? ['', '', '  do it', '', '', ''] : ['', '', '› ok', '', '', '  do it']).map(
          (text) => ({ text, background: 'grey' }),
        ),
    };
    expect(await jumpToMessage(screen, codex, 'ok do it', 0, new AbortController().signal)).toBe(
      'found',
    );
  });

  const instructionsWithExample = [
    '› SessionHub instructions:',
    '  Example:',
    '  SessionHub task:',
    '  Example only',
    '  More rules',
    '',
    '  SessionHub',
    '  task:',
    '  Fix it',
    '',
    'Answer',
    'Done',
  ];

  it('uses the separated launch heading in scrollback even after an instruction example', () => {
    const rows = instructionsWithExample.map(plain);
    expect(scrollbackLine(rows, codex, 'Fix it', 0)).toBe(3);
    expect(scrollbackLine(rows, codex, 'Example only More rules', 0)).toBeUndefined();
  });

  it.each([4, 6, 12])(
    'skips an instruction example in a %i-row full-screen pane',
    async (height) => {
      const screen = pagedCodex(instructionsWithExample, height, height);
      expect(await jumpToMessage(screen, codex, 'Fix it', 0, new AbortController().signal)).toBe(
        'found',
      );
      expect(instructionsWithExample.slice(screen.top(), screen.top() + height)).toContain(
        '  Fix it',
      );
      expect(
        await jumpToMessage(
          screen,
          codex,
          'Example only More rules',
          0,
          new AbortController().signal,
        ),
      ).toBe('missing');
    },
  );

  it('skips an example at the top of the next page when the preceding line is an instruction', async () => {
    const lines = [
      ...instructionsWithExample.slice(0, 2),
      '  Example follows',
      '  Read this:',
      ...instructionsWithExample.slice(2),
    ];
    const screen = pagedCodex(lines, 4, 4);
    expect(await jumpToMessage(screen, codex, 'Fix it', 0, new AbortController().signal)).toBe(
      'found',
    );
    expect(lines.slice(screen.top(), screen.top() + 4)).toContain('  Fix it');
  });

  it('skips examples when a reconnect notice leaves two rows for the wrapped heading', async () => {
    const lines = [
      '› SessionHub',
      '  instructions:',
      '  Example:',
      '  SessionHub',
      '  task:',
      '  Example only',
      '',
      '  SessionHub',
      '  task:',
      '  Fix it',
      '  now',
      '',
    ];
    const pane = pagedCodex(lines, 2, 1);
    const screen = {
      send: async (key: string) => [
        ...(await pane.send(key)).map((row) => ({ ...row, background: 'grey' })),
        ...[
          '',
          '• Reconnecting.…',
          '  └ Connection',
          '    failed:',
          '    error…',
          '',
          ' ↓ Bottom · esc',
          '────',
          '› draft',
        ].map(plain),
      ],
    };
    expect(await jumpToMessage(screen, codex, 'Fix it now', 0, new AbortController().signal)).toBe(
      'found',
    );
    expect(lines.slice(pane.top(), pane.top() + 2)).toContain('  Fix it');
  });

  it('finds the actual task after an indented inline example wraps into a heading', async () => {
    const lines = [
      '› SessionHub',
      '  instructions:',
      '  Use this',
      '  format:',
      '',
      '   SessionHub',
      '  task:',
      '  PlaceholderEx',
      '  ample',
      '',
      '  SessionHub',
      '  task:',
      '  Fix it',
      '',
      'Answer',
    ];
    expect(scrollbackLine(lines.map(plain), codex, 'Fix it', 0)).toBe(7);
    const screen = pagedCodex(lines, 5, 4);
    expect(await jumpToMessage(screen, codex, 'Fix it', 0, new AbortController().signal)).toBe(
      'found',
    );
    expect(lines.slice(screen.top(), screen.top() + 5)).toContain('  Fix it');
  });

  it.each([true, false])(
    'keeps prompts after output rules in both buffers (composer %s)',
    async (composer) => {
      const rows = ['Output', '────', '› First', '', 'Answer', '', '› Later', '', 'Done'].map(
        plain,
      );
      if (composer) rows.push(...['────', '› Draft', '  line two', '────', '  status'].map(plain));
      const screen = { send: async () => rows };
      for (const [text, expected] of [
        ['First', 0],
        ['Later', 3],
        ['Draft line two', undefined],
      ] as const) {
        expect(scrollbackLine(rows, codex, text, 0)).toBe(expected);
        expect(await jumpToMessage(screen, codex, text, 0, new AbortController().signal)).toBe(
          expected === undefined ? 'missing' : 'found',
        );
      }
    },
  );

  it('keeps a sent prompt below a rule without a composer', () => {
    expect(scrollbackLine(['────', '› Sent', '', 'Answer'].map(plain), codex, 'Sent', 0)).toBe(0);
  });

  it.each(['Repair the retry queue', 'Repair'])(
    'checks %s across wheel steps that replace the entire viewport',
    async (text) => {
      const lines = [
        '› SessionHub instructions:',
        '  Example',
        '',
        '  SessionHub task:',
        '  Repair',
        '  the',
        '  retry',
        '  queue',
        '',
      ];
      const screen = pagedCodex(lines, 3, 3, 3);
      const found = text !== 'Repair';
      expect(await jumpToMessage(screen, codex, text, 0, new AbortController().signal)).toBe(
        found ? 'found' : 'missing',
      );
      expect(screen.top()).toBe(found ? 3 : 6);
    },
  );

  const withQuotedWrapper = [
    '› SessionHub instructions:',
    '  Real context',
    '',
    '  SessionHub task:',
    '  Original',
    '',
    '› SessionHub instructions:',
    '  Quoted context',
    '',
    '  SessionHub task:',
    '  Quoted',
    '',
  ];
  it('only treats the original wrapper as the launch task in scrollback', () => {
    const rows = withQuotedWrapper.map(plain);
    expect(scrollbackLine(rows, codex, 'Quoted', 0)).toBeUndefined();
    expect(scrollbackLine(rows, codex, 'Original', 0)).toBe(0);
  });

  it.each([4, 12])('ignores a later quoted wrapper in a %i-row pane', async (height) => {
    const screen = pagedCodex(withQuotedWrapper, height, height);
    expect(await jumpToMessage(screen, codex, 'Quoted', 0, new AbortController().signal)).toBe(
      'missing',
    );
    expect(await jumpToMessage(screen, codex, 'Original', 0, new AbortController().signal)).toBe(
      'found',
    );
  });

  it('does not cross into a later wrapper when the original has no blank separator', async () => {
    const lines = withQuotedWrapper.filter((_, y) => y !== 2);
    const screen = pagedCodex(lines, 4, 4);
    expect(scrollbackLine(lines.map(plain), codex, 'Quoted', 0)).toBeUndefined();
    expect(await jumpToMessage(screen, codex, 'Quoted', 0, new AbortController().signal)).toBe(
      'missing',
    );
  });

  it.each(['Build', '› Retry'])(
    'finds an older prompt when full pages repeat %s',
    async (first) => {
      const lines = ['› Find me', '', ...Array(8).fill([first, 'Test', 'Done', '']).flat()];
      const screen = pagedCodex(lines, 4, 4);
      expect(await jumpToMessage(screen, codex, 'Find me', 0, new AbortController().signal)).toBe(
        'found',
      );
      expect(screen.top()).toBe(0);
    },
  );

  it('pages back through repeating launch instructions to the task', async () => {
    const lines = [
      '› SessionHub instructions:',
      '  Example',
      ...Array(8).fill(['  Build', '  Test', '  Done', '']).flat(),
      '  SessionHub task:',
      '  Original',
      '',
      'Answer',
    ];
    const screen = pagedCodex(lines, 4, 4);
    expect(await jumpToMessage(screen, codex, 'Original', 0, new AbortController().signal)).toBe(
      'found',
    );
    expect(lines.slice(screen.top(), screen.top() + 4)).toContain('  Original');
  });

  it('keeps task text visible if a reconnect shrinks the pane while restoring the heading', async () => {
    const lines = [
      '› SessionHub instructions:',
      '  Example',
      '  More',
      '',
      '  SessionHub',
      '  task:',
      '  Fix it',
      '  now',
      '',
      'Answer',
      'More',
      'Done',
    ];
    const pane = pagedCodex(lines, 4, 4);
    let height = 4;
    const screen = {
      send: async (key: string) => {
        const visible = await pane.send(key);
        if (key === 'up' && pane.top() === 4) height = 2;
        return visible.slice(0, height);
      },
    };
    expect(await jumpToMessage(screen, codex, 'Fix it now', 0, new AbortController().signal)).toBe(
      'found',
    );
    expect(lines.slice(pane.top(), pane.top() + height)).toContain('  Fix it');
  });

  const withHome = { ...codex, toStart: 'home' };
  it('checks the top when Page Up and the wheel both land on identical output', async () => {
    const lines = ['› Find me', '', ...Array(8).fill(['Build', 'Test', 'Done']).flat()];
    const screen = pagedCodex(lines, 6, 6, 3);
    expect(await jumpToMessage(screen, withHome, 'Find me', 0, new AbortController().signal)).toBe(
      'found',
    );
    expect(screen.top()).toBe(0);
  });

  it.each([2, 4, 7, 8])(
    'counts %i newer prompts across identical three-row blocks',
    async (newer) => {
      const lines = ['Start', '', ...Array(8).fill(['› ok', '', 'Answer']).flat()];
      const screen = pagedCodex(lines, 6, 6, 3);
      const result = await jumpToMessage(
        screen,
        withHome,
        'ok',
        newer,
        new AbortController().signal,
      );
      if (newer === 8) {
        expect(result).toBe('missing');
        expect(screen.top()).toBe(lines.length - 6);
      } else {
        expect(result).toBe('found');
        expect(screen.top()).toBe(2 + (7 - newer) * 3);
      }
    },
  );

  it('does not count the same two prompts again at the actual top', async () => {
    const screen = pagedCodex(Array(2).fill(['› ok', '', 'Answer']).flat(), 6, 6, 3);
    expect(await jumpToMessage(screen, withHome, 'ok', 2, new AbortController().signal)).toBe(
      'missing',
    );
  });

  it('stops during the boundary check without replaying the search', async () => {
    const stop = new AbortController();
    const sent: string[] = [];
    const screen = {
      send: async (key: string) => {
        sent.push(key);
        if (key === 'home') stop.abort();
        return Array(2).fill(['Build', 'Test', 'Done']).flat().map(plain);
      },
    };
    expect(await jumpToMessage(screen, withHome, 'Find me', 0, stop.signal)).toBe('stopped');
    expect(sent.at(-1)).toBe('home');
  });

  it('finds a prompt between repeated output and the top with a progress footer', async () => {
    const lines = [
      ...Array(10).fill('Before'),
      '› Find me',
      '',
      ...Array(8).fill(['Build', 'Test', 'Done']).flat(),
    ];
    const pane = pagedCodex(lines, 6, 6, 3);
    const screen = {
      send: async (key: string) => [
        ...(await pane.send(key)),
        ...['', '• Working', '', ' ↓ Bottom · esc'].map(plain),
      ],
    };
    expect(await jumpToMessage(screen, withHome, 'Find me', 0, new AbortController().signal)).toBe(
      'found',
    );
    expect(lines.slice(pane.top(), pane.top() + 6)).toContain('› Find me');
  });

  it.each([2, 6])(
    'restores a repeated launch task with %i rows left after a redraw',
    async (height) => {
      const lines = [
        '› SessionHub instructions:',
        '  Example',
        '',
        '  SessionHub',
        '  task:',
        '  Test jump',
        ...Array(48).fill('  Build'),
        '  Last',
        '',
        'Answer',
      ];
      const pane = pagedCodex(lines, 6, 6);
      let size = 6;
      const screen = {
        send: async (key: string) => {
          const rows = await pane.send(key);
          if (key === 'down' && pane.top() === 7) size = height;
          return rows.slice(0, size);
        },
      };
      const task = 'Test jump' + ' Build'.repeat(48) + ' Last';
      expect(await jumpToMessage(screen, withHome, task, 0, new AbortController().signal)).toBe(
        'found',
      );
      expect(lines.slice(pane.top(), pane.top() + size)).toContain('  Test jump');
    },
  );
});
