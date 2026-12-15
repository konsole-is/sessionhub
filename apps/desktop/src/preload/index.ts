import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Bridge, ConnectionState } from '../shared/bridge.ts';
import { channels } from '../shared/bridge.ts';

function subscribe<A extends unknown[]>(
  channel: string,
  listener: (...args: A) => void,
): () => void {
  const handler = (_event: IpcRendererEvent, ...args: unknown[]) => listener(...(args as A));
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

class BridgeError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

// The speech engine is not built yet.
const notYet = () => Promise.reject(new Error('Speech to text is not available yet.'));

const bridge: Bridge = {
  platform: process.platform,
  async request(method, params) {
    const reply = (await ipcRenderer.invoke(channels.request, method, params)) as
      { ok: true; result: never } | { ok: false; error: { message: string; code: string } };
    if (!reply.ok) throw new BridgeError(reply.error.message, reply.error.code);
    return reply.result;
  },
  on(name, listener) {
    return subscribe(channels.notification, (event: string, params: never) => {
      if (event === name) listener(params);
    });
  },
  onConnection(listener) {
    void (ipcRenderer.invoke(channels.connectionState) as Promise<ConnectionState>).then(listener);
    return subscribe(channels.connection, listener);
  },
  daemonInfo: () => ipcRenderer.invoke(channels.daemonInfo),
  restartDaemon: () => ipcRenderer.invoke(channels.restartDaemon),
  clipboard: {
    readText: () => ipcRenderer.invoke(channels.clipboardRead),
    writeText: (text) => ipcRenderer.invoke(channels.clipboardWrite, text),
    hasOnlyImage: () => ipcRenderer.invoke(channels.clipboardOnlyImage),
  },
  openUrl: (url) => ipcRenderer.invoke(channels.openUrl, url),
  openPath: (path) => ipcRenderer.invoke(channels.openPath, path),
  openPanel: () => ipcRenderer.invoke(channels.openPanel),
  openMain: () => ipcRenderer.invoke(channels.openMain),
  appWindow: {
    minimize: () => ipcRenderer.invoke(channels.windowMinimize),
    toggleMaximize: () => ipcRenderer.invoke(channels.windowToggleMaximize),
    close: () => ipcRenderer.invoke(channels.windowClose),
    onMaximized(listener) {
      void (ipcRenderer.invoke(channels.windowIsMaximized) as Promise<boolean>).then(listener);
      return subscribe(channels.windowMaximized, listener);
    },
  },
  saveConfig: (config) => ipcRenderer.invoke(channels.saveConfig, config),
  showSession: (sessionId) => ipcRenderer.invoke(channels.requestShowSession, sessionId),
  onShowSession: (listener) => subscribe(channels.showSession, listener),
  speech: {
    start: notYet,
    pushAudio: () => {},
    stop: notYet,
    cancel: notYet,
    onEvent: () => () => {},
    listModels: notYet,
    deleteModel: notYet,
    requestMicrophone: notYet,
  },
};

contextBridge.exposeInMainWorld('sessionhub', bridge);
