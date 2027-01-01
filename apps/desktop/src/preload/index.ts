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

/** Calls a handler of the main process that replies with a result or a message. */
async function messageCall<T>(channel: string, ...args: unknown[]): Promise<T> {
  const reply = (await ipcRenderer.invoke(channel, ...args)) as
    { ok: true; result: T } | { ok: false; message: string };
  if (!reply.ok) throw new Error(reply.message);
  return reply.result;
}

const speechListeners = new Set<(event: SpeechEvent) => void>();
const emitSpeech = (event: SpeechEvent) => {
  for (const listener of speechListeners) listener(event);
};
interface SpeechRun {
  id: number;
  ready: PromiseWithResolvers<void>;
  port?: MessagePort;
}

let requests = 0;
let speechRun: SpeechRun | null = null;

function dropSpeechRun(error?: unknown): void {
  if (!speechRun) return;
  if (speechRun.port) speechRun.port.close();
  else speechRun.ready.reject(error ?? new Error('Speech to text was cancelled.'));
  speechRun = null;
}

ipcRenderer.on(channels.speechPort, (event, id: number) => {
  const port = event.ports[0];
  if (!port) return;
  const run = speechRun;
  if (!run || run.id !== id) return port.close();
  run.port = port;
  port.onmessage = (message) => {
    if (speechRun !== run) return;
    const data = message.data as SpeechEvent;
    if (data.type === 'final' || data.type === 'error') dropSpeechRun();
    emitSpeech(data);
  };
  run.ready.resolve();
});
ipcRenderer.on(channels.speechEvent, (_event, event: SpeechEvent, id: number) => {
  if (speechRun?.id !== id) return;
  if (event.type === 'error') dropSpeechRun(new Error(event.message));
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
  onThemeTrial(listener) {
    const stop = subscribe(channels.themeTrial, listener);
    ipcRenderer.send(channels.themeTrial);
    return stop;
  },
  daemonInfo: () => ipcRenderer.invoke(channels.daemonInfo),
  restartDaemon: () => ipcRenderer.invoke(channels.restartDaemon),
  lookAgain: () => ipcRenderer.invoke(channels.lookAgain),
  pickFolder: () => ipcRenderer.invoke(channels.pickFolder),
  clipboard: {
    readText: () => ipcRenderer.invoke(channels.clipboardRead),
    writeText: (text) => ipcRenderer.invoke(channels.clipboardWrite, text),
    hasOnlyImage: () => ipcRenderer.invoke(channels.clipboardOnlyImage),
  },
  openUrl: (url) => ipcRenderer.invoke(channels.openUrl, url),
  openPath: (sessionId, path) => ipcRenderer.invoke(channels.openPath, sessionId, path),
  openPathIn: (place, path, line) => messageCall(channels.openPathIn, place, path, line),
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
    onCloseNotice: (listener) => subscribe(channels.windowCloseNotice, listener),
    onHide: (listener) => subscribe(channels.windowHide, listener),
  },
  saveConfig: (config, base) => ipcRenderer.invoke(channels.saveConfig, config, base),
  startTheme: ipcRenderer.sendSync(channels.startTheme) as Bridge['startTheme'],
  showSession: (sessionId) => ipcRenderer.invoke(channels.requestShowSession, sessionId),
  onShowSession: (listener) => subscribe(channels.showSession, listener),
  onLeaveTour: (listener) => subscribe(channels.leaveTour, listener),
  alerts: {
    showInbox: () => ipcRenderer.send(channels.showInbox),
    onInbox: (listener) => {
      const off = subscribe(channels.inbox, listener);
      ipcRenderer.send(channels.inbox);
      return off;
    },
    mark: (ids, read) => ipcRenderer.send(channels.mark, ids, read),
    setShownSession: (sessionId) => ipcRenderer.send(channels.alertShownSession, sessionId),
    setShownProject: (projectId) => ipcRenderer.send(channels.alertShownProject, projectId),
    onOpen: (listener) => {
      const off = subscribe(channels.alertOpen, listener);
      ipcRenderer.send(channels.alertOpen);
      return off;
    },
    onPlaySound: (listener) => subscribe(channels.alertPlaySound, listener),
  },
  speech: {
    start(model) {
      dropSpeechRun();
      const run: SpeechRun = { id: ++requests, ready: Promise.withResolvers<void>() };
      speechRun = run;
      messageCall(channels.speechStart, model, run.id).catch((error: unknown) => {
        if (speechRun !== run) return;
        dropSpeechRun(error);
        if (run.port)
          emitSpeech({ type: 'error', reason: 'engine', message: (error as Error).message });
      });
      return run.ready.promise;
    },
    pushAudio: (samples) => speechRun?.port?.postMessage(samples),
    async stop() {
      // Only the audio port guarantees that stop follows every queued sample.
      speechRun?.port?.postMessage('stop');
    },
    cancel() {
      dropSpeechRun();
      return messageCall(channels.speechCancel);
    },
    onEvent(listener) {
      speechListeners.add(listener);
      return () => speechListeners.delete(listener);
    },
    listModels: () => messageCall(channels.speechListModels),
    deleteModel: (model) => messageCall(channels.speechDeleteModel, model),
    requestMicrophone: () => messageCall(channels.speechRequestMicrophone),
    muteOthers: (muted) => messageCall(channels.speechMuteOthers, muted),
  },
};

contextBridge.exposeInMainWorld('sessionhub', bridge);
