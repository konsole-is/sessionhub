export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const GAP = 16;

/**
 * The top left corner of the card, inside `area`. The card is beside `target` where it fits,
 * else over the bottom `corner` of the area. Without a target it is in the middle.
 */
export function placeCard(
  target: Box | null,
  card: Pick<Box, 'width' | 'height'>,
  area: Box,
  corner: 'left' | 'right' = 'right',
): Pick<Box, 'left' | 'top'> {
  const right = area.left + area.width;
  const bottom = area.top + area.height;
  if (!target)
    return {
      left: Math.round(area.left + (area.width - card.width) / 2),
      top: Math.round(area.top + (area.height - card.height) / 2),
    };
  const within = (value: number, start: number, end: number, size: number) =>
    Math.round(Math.max(start + GAP, Math.min(value, end - size - GAP)));
  const across = within(target.left, area.left, right, card.width);
  const down = within(target.top, area.top, bottom, card.height);
  const targetRight = target.left + target.width;
  const targetBottom = target.top + target.height;
  if (targetRight + card.width + 2 * GAP <= right) return { left: targetRight + GAP, top: down };
  if (target.left - card.width - 2 * GAP >= area.left)
    return { left: target.left - card.width - GAP, top: down };
  if (targetBottom + card.height + 2 * GAP <= bottom)
    return { left: across, top: targetBottom + GAP };
  if (target.top - card.height - 2 * GAP >= area.top)
    return { left: across, top: target.top - card.height - GAP };
  return {
    left: corner === 'left' ? area.left + GAP : right - card.width - GAP,
    top: bottom - card.height - GAP,
  };
}
