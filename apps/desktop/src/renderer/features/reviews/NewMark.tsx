import { Badge } from '../../components/Badge.tsx';
import { useReviewState } from './reviewState.ts';

/** Marks the comment `id` while it is new to the owner. */
export function NewMark({ id }: { id: string }) {
  return useReviewState().fresh?.has(id) ? <Badge tone="attention">New</Badge> : null;
}
