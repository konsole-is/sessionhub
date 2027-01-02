export const previewHingeWidth = 24;

export type PaneSplit = { width: number; gap: number; covered?: boolean };

export type ActivityPlacement = {
  mode: 'drawer' | 'pinned';
  width: number;
  contentStyle?: { marginRight?: number };
  togglePin?: () => void;
};

export function paneLayout(width: number, fontScale: number, hingeWidth: number) {
  const scale = Math.max(1, fontScale);
  const minPaneWidth = 300 * scale;
  const wide = width >= 2 * minPaneWidth + hingeWidth;
  const centerGap = wide ? hingeWidth : 0;
  const balanced = wide && (centerGap > 0 || width / scale < 960);
  const listWidth = balanced ? (width - centerGap) / 2 : Math.min(width / 2, 340 * scale);
  return { width, scale, minPaneWidth, wide, centerGap, balanced, listWidth };
}

type Workspace = {
  sidebarHidden: boolean;
  expanded: boolean;
  docked: boolean;
  activity: boolean;
  pinned: boolean;
  togglePin: () => void;
};

export function workspaceLayout(
  { width, scale, wide, centerGap, balanced, listWidth }: ReturnType<typeof paneLayout>,
  { sidebarHidden, expanded, docked, activity, pinned, togglePin }: Workspace,
) {
  const open = wide && activity && !expanded;
  const pin = open && pinned;
  const panelWidth = centerGap ? listWidth : Math.min(380, Math.floor(width / 2));
  const reserved = pin ? panelWidth + centerGap : 0;
  const panelNeedsSpace =
    wide && (docked || pin) && (balanced || (width - reserved - listWidth) / scale < 640);
  const showList = wide && !expanded && !sidebarHidden && !panelNeedsSpace;
  const available = width - (showList ? listWidth + centerGap : 0);
  const coverNavigation = pin && docked && (width - reserved) / scale < 640;
  const detailWidth = (available - (coverNavigation ? 0 : reserved)) / scale;
  const split: PaneSplit | undefined = coverNavigation
    ? { width: panelWidth, gap: centerGap, covered: true }
    : balanced && !showList && !pin && !expanded
      ? { width: listWidth, gap: centerGap }
      : undefined;

  const placement: ActivityPlacement | undefined = open
    ? {
        mode: pin ? 'pinned' : 'drawer',
        width: pin || centerGap ? panelWidth : Math.min(available, 420),
        contentStyle: pin && !coverNavigation ? { marginRight: reserved } : undefined,
        togglePin,
      }
    : undefined;
  return { placement, split, detailWidth, showList, panelNeedsSpace };
}
