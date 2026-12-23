import { useRef } from 'react';
import type { ChangeFile, TestLink, Workspace } from '@sessionhub/protocol';
import { Badge, type Tone } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { when, plural } from '../../components/format.ts';
import { useArrowList } from '../../keys/useArrowList.ts';
import styles from './Changes.module.css';

const checkBadge: Record<TestLink['check'], { tone: Tone; text: string; title: string }> = {
  confirmed: {
    tone: 'done',
    text: 'runs this code',
    title: 'A coverage report from these tests runs the changed lines.',
  },
  missed: {
    tone: 'danger',
    text: 'does not run the changed lines',
    title: 'A coverage report from these tests misses the changed lines.',
  },
  stale: {
    tone: 'attention',
    text: 'check is out of date',
    title: 'The code changed after the coverage check.',
  },
  unchecked: {
    tone: 'neutral',
    text: 'not checked',
    title: 'No coverage report links these tests to the code.',
  },
};

function describeRanges(ranges: Array<[number, number]>): string {
  return ranges.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(', ');
}

export function uncoveredLineCount(file: ChangeFile) {
  return (file.uncovered ?? []).reduce((sum, [from, to]) => sum + to - from + 1, 0);
}

/** The tests of a changed file, as the agent described them, with what coverage says. */
export function TestsDrawer({
  workspace,
  file,
  onOpenTest,
}: {
  workspace: Workspace;
  file: ChangeFile;
  onOpenTest: (testPath: string) => void;
}) {
  // Down and Up move between the buttons that open the test files.
  const drawer = useRef<HTMLElement>(null);
  useArrowList(drawer, { items: '[data-test-row]' });
  if (file.role === 'test' || file.role === 'generated') return null;
  const uncovered = file.uncovered;
  const lineCount = uncoveredLineCount(file);
  return (
    <section ref={drawer} className={styles.tests} aria-label="Tests" data-part>
      <h3 className={styles.testsTitle}>Tests</h3>
      {file.tests.length === 0 && (
        <p className={styles.muted}>No test file is linked to this file.</p>
      )}
      {file.tests.map((test) => {
        const badge = checkBadge[test.check];
        return (
          <div key={test.testPath} className={styles.testFile}>
            <div className={styles.testHeader}>
              <code>{test.testPath}</code>
              <Badge tone={badge.tone} title={badge.title}>
                {badge.text}
              </Badge>
              <Button size="sm" data-test-row onClick={() => onOpenTest(test.testPath)}>
                Open the test code
              </Button>
            </div>
            <ul className={styles.testNotes}>
              {test.notes.map((note, index) => (
                <li key={`${note.line}-${index}`}>
                  <span className={styles.muted}>line {note.line}</span> {note.text}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {!workspace.detailsPending && workspace.coverageAt !== null && uncovered === null && (
        <p className={styles.muted}>The latest coverage report does not include this file.</p>
      )}
      {workspace.coverageAt !== null && uncovered !== null && (
        <p className={lineCount > 0 ? styles.uncoveredNote : styles.muted}>
          {lineCount > 0
            ? `${plural(lineCount, 'changed line')} ran in no test: ${describeRanges(uncovered)}.`
            : 'Every changed line ran in a test.'}{' '}
          Coverage from {when(workspace.coverageAt)}
          {workspace.coverageStale ? ', older than the latest change.' : '.'}
        </p>
      )}
    </section>
  );
}
