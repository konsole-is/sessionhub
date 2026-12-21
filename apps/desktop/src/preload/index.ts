import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Bridge, ConnectionState, SpeechEvent } from '../shared/bridge.ts';
import { channels } from '../shared/bridge.ts';

function subscribe<A extends unknown[]>(
  channel: string,
  listener: (...args: A) => void,
): () => void {
  const handler = (_event: IpcRendererEvent, ...args: unknown[]) => listener(...(args as A));
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

/** Calls a speech handler of the main process, which replies with a result or a message. */
async function speechCall<T>(channel: string, ...args: unknown[]): Promise<T> {
  const reply = (await ipcRenderer.invoke(channel, ...args)) as
    { ok: true; result: T } | { ok: false; message: string };
  if (!reply.ok) throw new Error(reply.message);
  return reply.result;
}

const speechListeners = new Set<(event: SpeechEvent) => void>();
const emitSpeech = (event: SpeechEvent) => {
  for (const listener of speechListeners) listener(event);
};
// The port of the open run. The page sends its audio on it and gets the text back.
let speechPort: MessagePort | null = null;

function dropSpeechPort(): void {
  speechPort?.close();
  speechPort = null;
}

ipcRenderer.on(channels.speechPort, (event) => {
  dropSpeechPort();
  const port = event.ports[0];
  if (!port) return;
  speechPort = port;
  port.onmessage = (message) => {
    const data = message.data as SpeechEvent;
    emitSpeech(data);
    if (data.type === 'final' || data.type === 'error') {
      if (speechPort === port) dropSpeechPort();
    }
  };
});
ipcRenderer.on(channels.speechEvent, (_event, event: SpeechEvent) => {
  // An error ends the run, also when it comes from the main process.
  if (event.type === 'error') dropSpeechPort();
  emitSpeech(event);
});

const bridge: Bridge = {
  revealProjectFile: (params) => ipcRenderer.invoke(channels.revealProjectFile, params),
  pickProjectFile: () => ipcRenderer.invoke(channels.pickProjectFile),
  platform: process.platform,
  async request(method, params) {
    const reply = (await ipcRenderer.invoke(channels.request, method, params)) as
      { ok: true; result: never } | { ok: false; error: { message: string; code: string } };
    // The context bridge keeps only the message of an Error, so the code goes in a plain object.
    if (!reply.ok) throw { message: reply.error.message, code: reply.error.code };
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
  alerts: {
    showInbox: () => ipcRenderer.send(channels.showInbox),
    onInbox: (listener) => {
      const off = subscribe(channels.inbox, listener);
      ipcRenderer.send(channels.inbox);
      return off;
    },
    mark: (ids, read) => ipcRenderer.send(channels.mark, ids, read),
    setShownSession: (sessionId) => ipcRenderer.send(channels.alertShownSession, sessionId),
    onOpen: (listener) => {
      const off = subscribe(channels.alertOpen, listener);
      ipcRenderer.send(channels.alertOpen);
      return off;
    },
    onPlaySound: (listener) => subscribe(channels.alertPlaySound, listener),
  },
  speech: {
    start: (model) => speechCall(channels.speechStart, model),
    pushAudio: (samples) => speechPort?.postMessage(samples),
    stop: () => speechCall(channels.speechStop),
    cancel() {
      dropSpeechPort();
      return speechCall(channels.speechCancel);
    },
    onEvent(listener) {
      speechListeners.add(listener);
      return () => speechListeners.delete(listener);
    },
    listModels: () => speechCall(channels.speechListModels),
    deleteModel: (model) => speechCall(channels.speechDeleteModel, model),
    requestMicrophone: () => speechCall(channels.speechRequestMicrophone),
  },
};

contextBridge.exposeInMainWorld('sessionhub', bridge);
