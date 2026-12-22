import { bridge } from '../../api/bridge.ts';

export async function requestProjectFile(): Promise<string | null> {
  return bridge().pickProjectFile?.() ?? null;
}
