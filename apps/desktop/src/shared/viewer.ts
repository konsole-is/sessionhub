const PLAIN_FILES = new Set([
  // Documents
  '.pdf',
  '.rtf',
  '.odt',
  '.ods',
  '.odp',
  '.docx',
  '.xlsx',
  '.pptx',
  // Images
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
  '.ico',
  '.heic',
  '.avif',
  // Audio and video
  '.mp3',
  '.wav',
  '.ogg',
  '.flac',
  '.m4a',
  '.mp4',
  '.mov',
  '.webm',
  '.mkv',
]);

export function isHtmlFile(path: string): boolean {
  return /\.(html?|xhtml)$/i.test(path);
}

export function usesDesktopViewer(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 && PLAIN_FILES.has(name.slice(dot).toLowerCase());
}
