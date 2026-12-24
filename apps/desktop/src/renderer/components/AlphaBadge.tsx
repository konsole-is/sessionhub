import { Badge } from './Badge.tsx';

/** Marks a feature that is still in early development. */
export function AlphaBadge({ small }: { small?: boolean }) {
  return (
    <Badge small={small} title="Early development: expect changes and rough edges">
      Alpha
    </Badge>
  );
}
