import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { onPageEnd, TerminalAttachments } from './terminal-attachments.ts';

describe('TerminalAttachments', () => {
  it('asks for the daemon detach only when the last pane detaches', () => {
    const attachments = new TerminalAttachments();
    attachments.attach('t1', 1);
    attachments.attach('t1', 2);
    attachments.attach('t1', 2);

    expect(attachments.detach('t1', 2)).toBe(false);
    expect(attachments.detach('t1', 1)).toBe(false);
    expect(attachments.detach('t1', 2)).toBe(true);
  });

  it('lets a detach of a terminal that it does not know through', () => {
    expect(new TerminalAttachments().detach('t1', 1)).toBe(true);
  });

  it('ignores a detach from a window that holds no attach while another window does', () => {
    const attachments = new TerminalAttachments();
    attachments.attach('t1', 1);
    expect(attachments.detach('t1', 2)).toBe(false);
    expect(attachments.detach('t1', 1)).toBe(true);
  });

  it('releases the terminals that only a closed window held', () => {
    const attachments = new TerminalAttachments();
    attachments.attach('t1', 1);
    attachments.attach('t2', 1);
    attachments.attach('t2', 2);

    expect(attachments.forgetWindow(1)).toEqual(['t1']);
    expect(attachments.detach('t2', 2)).toBe(true);
  });

  it('forgets every attach on clear', () => {
    const attachments = new TerminalAttachments();
    attachments.attach('t1', 1);
    attachments.attach('t1', 2);
    attachments.clear();
    expect(attachments.detach('t1', 1)).toBe(true);
  });
});

describe('onPageEnd', () => {
  function page() {
    const contents = new EventEmitter();
    let ended = 0;
    onPageEnd(contents, () => ended++);
    return { contents, ended: () => ended };
  }

  it('keeps the page on a navigation that will-navigate cancels', () => {
    const { contents, ended } = page();
    contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    contents.emit('will-navigate', { preventDefault() {} });
    expect(ended()).toBe(0);
  });

  it('ends the page on a committed navigation, such as a reload', () => {
    const { contents, ended } = page();
    contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    contents.emit('did-navigate');
    expect(ended()).toBe(1);
  });

  it('ends the page when the renderer process is gone', () => {
    const { contents, ended } = page();
    contents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(ended()).toBe(1);
  });

  it('ends the page on a failed main-frame load, but not on a cancelled one or a subframe', () => {
    const { contents, ended } = page();
    contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'file:///drop.txt', true);
    contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://x.test/', false);
    expect(ended()).toBe(0);
    contents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///gone.html', true);
    expect(ended()).toBe(1);
  });

  it('ends the page when the contents is destroyed', () => {
    const { contents, ended } = page();
    contents.emit('destroyed');
    expect(ended()).toBe(1);
  });
});
