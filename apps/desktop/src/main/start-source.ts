import { createRequire } from 'node:module';
import { needsX11Restart, readX11Setting, X11_SWITCH } from './x11-setting.ts';

/** Give Electron the display switch on its first launch, before it creates any processes. */
export function sourceArgs(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  wantX11: boolean,
): string[] {
  const args: string[] = env.ELECTRON_CLI_ARGS ? JSON.parse(env.ELECTRON_CLI_ARGS) : [];
  if (needsX11Restart(platform, env, args, wantX11)) args.push(X11_SWITCH);
  return args;
}

export async function startSource(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, dev: boolean) {
  const args = sourceArgs(platform, env, readX11Setting());
  if (dev || (platform !== 'linux' && platform !== 'darwin') || !process.execve) {
    // Node exposes execve even on platforms where calling it throws.
    env.ELECTRON_CLI_ARGS = JSON.stringify(args);
    const { createServer, preview } = await import('electron-vite');
    if (dev) await createServer({}, {});
    else await preview({}, { skipBuild: true });
  } else {
    // Replace Node so a source build has no idle launcher and receives signals directly.
    const electron: string = env.ELECTRON_EXEC_PATH || createRequire(import.meta.url)('electron');
    if (env.NO_SANDBOX === '1') args.push('--no-sandbox');
    process.execve(electron, [electron, env.ELECTRON_ENTRY || '.', ...args], env);
  }
}

if (import.meta.main) await startSource(process.platform, process.env, process.argv[2] === 'dev');
