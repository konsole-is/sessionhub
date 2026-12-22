import { describe, expect, it } from 'vitest';
import { needsX11Restart, X11_SWITCH } from './x11-setting.ts';

const wayland = { WAYLAND_DISPLAY: 'wayland-0' };
const argv = ['/opt/sessionhub/sessionhub-app'];

describe('needsX11Restart', () => {
  it('restarts under Wayland when the setting asks for XWayland', () => {
    expect(needsX11Restart('linux', wayland, argv, true)).toBe(true);
  });

  it('does not restart once the command line has the switch', () => {
    expect(needsX11Restart('linux', wayland, [...argv, X11_SWITCH], true)).toBe(false);
  });

  it('does not restart when the caller selects another Ozone platform', () => {
    expect(needsX11Restart('linux', wayland, [...argv, '--ozone-platform=headless'], true)).toBe(
      false,
    );
    expect(needsX11Restart('linux', wayland, [...argv, '--ozone-platform', 'wayland'], true)).toBe(
      false,
    );
  });

  it('still applies the setting when only a platform hint is present', () => {
    expect(needsX11Restart('linux', wayland, [...argv, '--ozone-platform-hint=auto'], true)).toBe(
      true,
    );
  });

  it('does not restart when the setting is off', () => {
    expect(needsX11Restart('linux', wayland, argv, false)).toBe(false);
  });

  it('does not restart outside Wayland', () => {
    expect(needsX11Restart('linux', {}, argv, true)).toBe(false);
    expect(needsX11Restart('darwin', wayland, argv, true)).toBe(false);
  });
});
