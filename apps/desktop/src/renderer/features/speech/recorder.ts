// The build compiles the worklet into a file of its own, which the page's script-src 'self' allows.
import workletUrl from './recorder-worklet.ts?worker&url';

const SAMPLE_RATE = 16000;

export interface Recorder {
  /** Stops every track, so the system shows no microphone in use, and closes the audio context. */
  close(): void;
}

/**
 * Records the microphone as 16 kHz mono samples, about 100 ms in each call of onSamples, and
 * gives the level of each call to onLevel. An error of getUserMedia, such as a `NotFoundError`
 * or a `NotAllowedError`, rejects unchanged.
 */
export async function openRecorder(
  onSamples: (samples: Float32Array) => void,
  onLevel: (level: number) => void,
  media: Pick<MediaDevices, 'getUserMedia'> = navigator.mediaDevices,
): Promise<Recorder> {
  const stream = await media.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const stopTracks = () => {
    for (const track of stream.getTracks()) track.stop();
  };
  // Chromium resamples the microphone to the rate of the context.
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  try {
    await context.audioWorklet.addModule(workletUrl);
  } catch (error) {
    stopTracks();
    void context.close();
    throw error;
  }
  const source = context.createMediaStreamSource(stream);
  // Without outputs, the node is processed with no path to the speakers.
  const node = new AudioWorkletNode(context, 'sessionhub-recorder', {
    numberOfOutputs: 0,
    channelCount: 1,
    channelCountMode: 'explicit',
  });
  node.port.onmessage = (event: MessageEvent<Float32Array>) => {
    onSamples(event.data);
    onLevel(levelOf(event.data));
  };
  source.connect(node);
  return {
    close() {
      node.port.onmessage = null;
      source.disconnect();
      stopTracks();
      void context.close();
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
