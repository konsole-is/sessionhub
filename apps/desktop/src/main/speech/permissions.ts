/**
 * Whether to grant a permission request. Only the microphone is granted, and only to the app's
 * own page: `media` where every requested media type is `audio`.
 */
export function allowRequest(
  permission: string,
  details: { mediaTypes?: string[]; requestingUrl?: string },
  isAppPage: (url: string) => boolean,
): boolean {
  const { mediaTypes = [] } = details;
  return (
    permission === 'media' &&
    mediaTypes.length > 0 &&
    mediaTypes.every((type) => type === 'audio') &&
    isAppPage(details.requestingUrl ?? '')
  );
}

/** Whether a permission check passes. Only a check of the microphone from the app's own page does. */
export function allowCheck(
  permission: string,
  details: { mediaType?: string; requestingUrl?: string },
  isAppPage: (url: string) => boolean,
): boolean {
  return (
    permission === 'media' &&
    details.mediaType === 'audio' &&
    isAppPage(details.requestingUrl ?? '')
  );
}
