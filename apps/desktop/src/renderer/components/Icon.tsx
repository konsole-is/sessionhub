const paths = {
  github: (
    <path
      fill="currentColor"
      stroke="none"
      fillRule="evenodd"
      d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.49c-2.23.48-2.7-.95-2.7-.95-.36-.93-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.71 1.22 1.87.87 2.33.67.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.96 0-.88.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.22 2.2.82a7.7 7.7 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.08-1.87 3.75-3.65 3.95.29.25.54.74.54 1.49v2.19c0 .21.15.46.55.38A8 8 0 0 0 8 0Z"
    />
  ),
  gitlab: (
    <g stroke="none">
      <path fill="#e24329" d="M.4 7.4 2.6.9q.3-.6.6 0L5 6h6l1.8-5.1q.3-.6.6 0l2.2 6.5L8 15Z" />
      <path fill="#fc6d26" d="M.9 6H5l3 9-7.6-7.6Zm14.2 0H11l-3 9 7.6-7.6Z" />
      <path fill="#fca326" d="M.9 6 8 15 .5 9.5Q0 9 .2 8Zm14.2 0L8 15l7.5-5.5q.5-.5.3-1.5Z" />
    </g>
  ),
  bitbucket: (
    <path
      stroke="none"
      fill="#579dff"
      fillRule="evenodd"
      d="M.6 1.3h14.8q.6 0 .5.6l-2.2 12.2q-.1.6-.7.6H3q-.6 0-.7-.6L.1 1.9q-.1-.6.5-.6ZM5.3 5.5l.8 5h3.8l.8-5Z"
    />
  ),
  archive: (
    <>
      <rect x="1.5" y="2" width="13" height="3.5" rx="1" />
      <path d="M2.5 5.5V13a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V5.5M6.5 8.5h3" />
    </>
  ),
  warning: (
    <>
      <path d="M7.2 2.3a.9.9 0 0 1 1.6 0L15 13a.8.8 0 0 1-.7 1.2H1.7A.8.8 0 0 1 1 13Z" />
      <path d="M8 6v3m0 2.5v.1" />
    </>
  ),
  computer: (
    <>
      <rect x="1.5" y="2.5" width="13" height="9" rx="1.5" />
      <path d="M8 12v2M5 14h6" />
    </>
  ),
  branch: (
    <>
      <circle cx="4" cy="3" r="1.8" />
      <circle cx="4" cy="13" r="1.8" />
      <circle cx="12" cy="4" r="1.8" />
      <path d="M4 5v6M12 6c0 4-8 1-8 5" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5L14 14" />
    </>
  ),
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  more: (
    <>
      <circle cx="3.5" cy="8" r="1" />
      <circle cx="8" cy="8" r="1" />
      <circle cx="12.5" cy="8" r="1" />
    </>
  ),
  restart: <path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.5h-2.5" />,
  chevron: <path d="M6 3.5l4.5 4.5L6 12.5" />,
  up: <path d="M4 10l4-4 4 4" />,
  down: <path d="M4 6l4 4 4-4" />,
  pullRequest: (
    <>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="12.5" r="1.5" />
      <path d="M4.5 5v6M11.5 11V7a2 2 0 0 0-2-2H7.5M9 3.5 7.5 5 9 6.5" />
    </>
  ),
  issue: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <circle cx="8" cy="8" r="1" fill="currentColor" />
    </>
  ),
  file: <path d="M4 2.5h5l3 3v8H4zM9 2.5v3h3" />,
  folder: <path d="M1.5 3h5l1.5 2h6.5v8h-13z" />,
  document: <path d="M4 2.5h8v11H4zM6 6h4M6 8.5h4M6 11h2.5" />,
  back: <path d="M10 3.5L5.5 8l4.5 4.5" />,
  external: <path d="M9 3h4v4M13 3L7.5 8.5M11.5 9.5V13H3V4.5h3.5" />,
  browser: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M2.5 8h11M8 2.5c-4 3.5-4 7.5 0 11M8 2.5c4 3.5 4 7.5 0 11" />
    </>
  ),
  editor: <path d="M3 13l.7-3L10.5 3.2l2.3 2.3L6 12.3zM9 4.7L11.3 7" />,
  check: <path d="M3 8.5l3 3 7-7" />,
  panelOpen: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M9 3h4v10H9z" fill="currentColor" />
    </>
  ),
  panel: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M9 3v10" />
    </>
  ),
  comment: <path d="M3 3.5h10v7H7l-3 2.5v-2.5H3z" />,
  // The corners average to the center, (8, 8). A triangle centered by its box looks off center.
  send: <path d="M5 3l9 5-9 5z" fill="currentColor" />,
  plus: <path d="M8 3v10M3 8h10" />,
  list: <path d="M3 4.5h10M3 8h10M3 11.5h6" />,
  project: (
    <>
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
    </>
  ),
  terminal: <path d="M3 4.5L6.5 8 3 11.5M8.5 12H13" />,
  gear: (
    <>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M6.7 1.4h2.6l.4 1.8 1.6.9 1.8-.5 1.3 2.2L13 7.1v1.8l1.4 1.3-1.3 2.2-1.8-.5-1.6.9-.4 1.8H6.7l-.4-1.8-1.6-.9-1.8.5-1.3-2.2L3 8.9V7.1L1.6 5.8l1.3-2.2 1.8.5 1.6-.9Z" />
    </>
  ),
  mic: (
    <>
      <rect x="5.5" y="2" width="5" height="8" rx="2.5" />
      <path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2" />
    </>
  ),
  minimize: <path d="M4 8h8" />,
  maximize: <rect x="4" y="4" width="8" height="8" rx="1" />,
  restore: (
    <>
      <rect x="3.5" y="5.5" width="7" height="7" rx="1" />
      <path d="M6 5.5V4.5a1 1 0 0 1 1-1h4.5a1 1 0 0 1 1 1V9a1 1 0 0 1-1 1h-1" />
    </>
  ),
  expand: <path d="M9.5 3H13v3.5M6.5 13H3V9.5M13 3L9 7M3 13l4-4" />,
  grip: (
    <g fill="currentColor" stroke="none">
      <circle cx="6" cy="4" r="1.2" />
      <circle cx="10" cy="4" r="1.2" />
      <circle cx="6" cy="8" r="1.2" />
      <circle cx="10" cy="8" r="1.2" />
      <circle cx="6" cy="12" r="1.2" />
      <circle cx="10" cy="12" r="1.2" />
    </g>
  ),
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}
