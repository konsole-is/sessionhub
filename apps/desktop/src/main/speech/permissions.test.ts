// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { allowCheck, allowRequest } from './permissions.ts';

const APP = 'file:///app/index.html';
const isAppPage = (url: string) => url === APP;

describe('allowRequest', () => {
  it('allows the microphone for the app page', () => {
    expect(allowRequest('media', { mediaTypes: ['audio'], requestingUrl: APP }, isAppPage)).toBe(
      true,
    );
  });

  it.each([
    ['audio and video', ['audio', 'video']],
    ['video', ['video']],
    ['no media type', []],
  ])('refuses %s', (_name, mediaTypes) => {
    expect(allowRequest('media', { mediaTypes, requestingUrl: APP }, isAppPage)).toBe(false);
  });

  it('refuses media without media types', () => {
    expect(allowRequest('media', { requestingUrl: APP }, isAppPage)).toBe(false);
  });

  it('refuses the microphone for another page', () => {
    const details = { mediaTypes: ['audio'], requestingUrl: 'https://example.com/' };
    expect(allowRequest('media', details, isAppPage)).toBe(false);
  });

  it('refuses the microphone when the page is not known', () => {
    expect(allowRequest('media', { mediaTypes: ['audio'] }, isAppPage)).toBe(false);
  });

  it.each(['notifications', 'geolocation', 'clipboard-read', 'display-capture'])(
    'refuses %s',
    (permission) => {
      expect(
        allowRequest(permission, { mediaTypes: ['audio'], requestingUrl: APP }, isAppPage),
      ).toBe(false);
    },
  );
});

describe('allowCheck', () => {
  it('allows a check of the microphone from the app page', () => {
    expect(allowCheck('media', { mediaType: 'audio', requestingUrl: APP }, isAppPage)).toBe(true);
  });

  it.each(['video', 'unknown', undefined])('refuses a check of media type %s', (mediaType) => {
    expect(allowCheck('media', { mediaType, requestingUrl: APP }, isAppPage)).toBe(false);
  });

  it('refuses a check from another page', () => {
    const details = { mediaType: 'audio', requestingUrl: 'https://example.com/' };
    expect(allowCheck('media', details, isAppPage)).toBe(false);
  });

  it.each(['notifications', 'clipboard-read'])('refuses a check of %s', (permission) => {
    expect(allowCheck(permission, { mediaType: 'audio', requestingUrl: APP }, isAppPage)).toBe(
      false,
    );
  });
});
