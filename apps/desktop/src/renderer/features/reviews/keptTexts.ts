import { useCallback, useMemo, useState } from 'react';

/** The text of a field that is not saved, and the text that it started from. */
export interface KeptText {
  start: string;
  body: string;
}

/** The texts of the fields that go away with their file in Changes, by the name of the field. */
export interface KeptTexts {
  /** The names of the fields that hold a text. */
  names: ReadonlySet<string>;
  /** Read it when the field opens. A change of a text does not render again. */
  read: (name: string) => KeptText | undefined;
  /** Null drops the text. */
  keep: (name: string, text: KeptText | null) => void;
  /** Drops the texts of every other comment. The daemon can use the id of a deleted one again. */
  keepOnly: (commentIds: number[]) => void;
}

export const editName = (commentId: number) => `edit ${commentId}`;
export const chatName = (commentId: number) => `chat ${commentId}`;

export function useKeptTexts(): KeptTexts {
  const [texts] = useState(() => new Map<string, KeptText>());
  const [names, setNames] = useState<ReadonlySet<string>>(new Set());
  const read = useCallback((name: string) => texts.get(name), [texts]);
  const keep = useCallback(
    (name: string, text: KeptText | null) => {
      if (text) texts.set(name, text);
      else texts.delete(name);
      setNames((now) => {
        if (now.has(name) === (text !== null)) return now;
        return new Set(text ? [...now, name] : [...now].filter((each) => each !== name));
      });
    },
    [texts],
  );
  const keepOnly = useCallback(
    (commentIds: number[]) => {
      const known = new Set(commentIds.flatMap((id) => [editName(id), chatName(id)]));
      for (const name of [...texts.keys()]) if (!known.has(name)) keep(name, null);
    },
    [texts, keep],
  );
  return useMemo(() => ({ names, read, keep, keepOnly }), [names, read, keep, keepOnly]);
}
