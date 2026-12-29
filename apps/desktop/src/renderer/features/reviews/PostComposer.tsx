import { useState } from 'react';
import type { ReviewReplyTarget } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { Composer } from '../../components/chat/Composer.tsx';
import { useReviewState } from './reviewState.ts';
import { useUnpostedReply } from './unsaved.ts';

/** A message field whose text goes out on the code host at once, for everyone to see. */
export function PostComposer({
  target,
  placeholder,
  hint = 'Everyone on the pull request can see this. It goes out at once.',
  active = true,
  value,
  onChange,
  onPost,
}: {
  target: ReviewReplyTarget;
  placeholder: string;
  hint?: string;
  active?: boolean;
  /** The text of the field, for a parent that changes it with `onChange`. */
  value?: string;
  onChange?: (text: string) => void;
  /** Called when the owner posts, before the text goes out. */
  onPost?: (() => void) | undefined;
}) {
  const { view } = useReviewState();
  const { sessionId } = view;
  const [own, setOwn] = useState('');
  const text = value ?? own;
  const [dictating, setDictating] = useState(false);
  useUnpostedReply(sessionId, dictating || text.trim() !== '');
  return (
    <Composer
      active={active}
      value={text}
      onChange={onChange ?? setOwn}
      onDictating={setDictating}
      placeholder={placeholder}
      sendLabel="Post"
      hint={hint}
      onSend={(body) => {
        onPost?.();
        return request('reviews.reply', { sessionId, target, body });
      }}
    />
  );
}
