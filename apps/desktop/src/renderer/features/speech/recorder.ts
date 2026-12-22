// The build compiles the worklet into a file of its own, which the page's script-src 'self' allows.
import workletUrl from './recorder-worklet.ts?worker&url';

const SAMPLE_RATE = 16000;

export interface Recorder {
  /**
   * Stops the microphone immediately. With a callback, delivers any queued audio and the last
   * partial block before calling it. Without one, discards pending audio and callbacks.
   */
  close(onDrained?: () => void): void;
}

/**
 * Records the microphone as 16 kHz mono samples, about 50 ms in each call of onSamples, and
 * gives the level of each call to onLevel. An error of getUserMedia, such as a `NotFoundError`
 * or a `NotAllowedError`, rejects unchanged. Aborting setup releases any acquired microphone.
 */
export async function openRecorder(
  onSamples: (samples: Float32Array) => void,
  onLevel: (level: number) => void,
  media: Pick<MediaDevices, 'getUserMedia'> = navigator.mediaDevices,
  signal?: AbortSignal,
): Promise<Recorder> {
  const stream = await media.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const stopTracks = () => {
    for (const track of stream.getTracks()) track.stop();
  };
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode;
  let node: AudioWorkletNode;
  let aborted = false;
  const abort = () => {
    if (aborted) return;
    aborted = true;
    stopTracks();
    void context?.close();
  };
  try {
    signal?.throwIfAborted();
    // Chromium resamples the microphone to the rate of the context.
    context = new AudioContext({ sampleRate: SAMPLE_RATE });
    signal?.addEventListener('abort', abort);
    await context.audioWorklet.addModule(workletUrl);
    signal?.throwIfAborted();
    source = context.createMediaStreamSource(stream);
    // Without outputs, the node is processed with no path to the speakers.
    node = new AudioWorkletNode(context, 'sessionhub-recorder', {
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    source.connect(node);
  } catch (error) {
    abort();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
  let drained: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    clearTimeout(timer);
    node.port.onmessage = null;
    void context.close();
    drained?.();
  };
  node.port.onmessage = (event: MessageEvent<Float32Array | null>) => {
    if (event.data === null) return finish();
    onSamples(event.data);
    onLevel(levelOf(event.data));
  };
  return {
    close(onDrained) {
      if (!node.port.onmessage) return;
      if (!drained) {
        stopTracks();
        source.disconnect();
      }
      drained = onDrained;
      if (!drained) return finish();
      // A suspended worklet may never acknowledge the stop.
      timer = setTimeout(finish, 1000);
      node.port.postMessage('stop');
    },
  };
}

/** The loudness of samples, from 0 for silence to 1, scaled so speech fills most of the range. */
export function levelOf(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.min(1, Math.sqrt(Math.sqrt(sum / samples.length)) * 1.5);
}
