import type { GitAlert } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';

export function ResolveQuestion({ itemKey, entry }: { itemKey: string; entry: GitAlert['entry'] }) {
  const action = useAction();
  const { askedAt } = entry;
  if (askedAt === undefined) return null;
  const resolve = () =>
    action.run(() =>
      request('git.resolveDiscussion', {
        key: itemKey,
        ref: entry.threadId ?? entry.id,
        askedAt,
      }),
    );
  return (
    <>
      <Button size="sm" disabled={action.busy} onClick={() => void resolve()}>
        Resolve discussion
      </Button>
      <ErrorText error={action.error} />
    </>
  );
}
