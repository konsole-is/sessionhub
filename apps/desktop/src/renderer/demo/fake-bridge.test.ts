import { defaultConfig } from '@sessionhub/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createFakeBridge } from './fake-bridge.ts';

describe('createFakeBridge', () => {
  it('sends a notification to the listeners of its name only', () => {
    const { bridge, emit } = createFakeBridge();
    const changed = vi.fn();
    const exited = vi.fn();
    bridge.on('changed', changed);
    bridge.on('terminal.exit', exited);
    emit('changed', { topic: 'sessions', sessionId: 's1' });
    expect(changed).toHaveBeenCalledExactlyOnceWith({ topic: 'sessions', sessionId: 's1' });
    expect(exited).not.toHaveBeenCalled();
  });

  it('sends nothing to a listener that unsubscribed', () => {
    const { bridge, emit } = createFakeBridge();
    const listener = vi.fn();
    bridge.on('changed', listener)();
    emit('changed', { topic: 'sessions', sessionId: null });
    expect(listener).not.toHaveBeenCalled();
  });

  it('answers a method from its handler', async () => {
    const { bridge } = createFakeBridge({ handlers: { 'projects.list': () => [] } });
    await expect(bridge.request('projects.list', {})).resolves.toEqual([]);
  });

  it('rejects a method without a handler and names it', async () => {
    const { bridge } = createFakeBridge();
    await expect(bridge.request('projects.list', {})).rejects.toThrow('projects.list');
  });

  it('gives a saved configuration as the answer of config.get', async () => {
    const { bridge } = createFakeBridge({ handlers: { 'config.get': defaultConfig } });
    const config = { ...defaultConfig(), defaultAgent: 'codex' };
    await bridge.saveConfig(config, config);
    await expect(bridge.request('config.get', {})).resolves.toEqual(config);
  });
});
