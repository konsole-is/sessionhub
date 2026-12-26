import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { TourId } from '../../../shared/page-address.ts';
import { useConfig } from '../../api/queries.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { pageZone } from '../../keys/focus-map.ts';
import { useFocusZone } from '../../keys/FocusZones.tsx';
import type { SectionProps } from '../settings/SettingsView.tsx';
import { useSave } from '../settings/useSave.ts';
import { tours } from '../tour/tours.ts';
import { AgentsStep } from './AgentsStep.tsx';
import { FoldersStep } from './FoldersStep.tsx';
import { RecommendedStep } from './RecommendedStep.tsx';
import { SetupDone } from './SetupDone.tsx';
import { Welcome } from './Welcome.tsx';
import styles from './SetupPage.module.css';

const steps = [
  {
    id: 'agents',
    label: 'Agents',
    title: 'Connect your agents',
    intro:
      'sessionhub runs the coding agents that you already use. Connect an agent, and sessionhub can show what it does and when it needs you.',
    Content: AgentsStep,
  },
  {
    id: 'folders',
    label: 'Repositories',
    title: 'Find your repositories',
    intro:
      'You start an agent in a repository. sessionhub offers the repositories that it finds in these folders.',
    Content: FoldersStep,
  },
  {
    id: 'recommended',
    label: 'Settings',
    title: 'Recommended settings',
    intro: 'These settings change how your agents work. You can change them later in Settings.',
    Content: RecommendedStep,
  },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  title: string;
  intro: string;
  Content: (props: SectionProps) => ReactNode;
}>;

export type SetupScreen = 'welcome' | (typeof steps)[number]['id'] | 'done';

const screens: SetupScreen[] = ['welcome', ...steps.map(({ id }) => id), 'done'];

const offers = (Object.entries(tours) as [TourId, (typeof tours)[TourId]][]).map(
  ([id, { subject, summary }]) => ({ id, subject, summary }),
);

/**
 * The welcome screen, the three steps of setup and the screen after them. The steps work on the
 * live app, and each change saves at once. The title takes the focus on each screen.
 */
export function SetupPage({
  startAt = 'welcome',
  onScreen,
  onClose,
  onOpenLauncher,
  onStartTour,
}: {
  startAt?: SetupScreen;
  /** The user goes to another screen. */
  onScreen?: (screen: SetupScreen) => void;
  /** The user skips setup. */
  onClose: () => void;
  onOpenLauncher: () => void;
  onStartTour: (tour: TourId, defaultAgent: string) => void;
}) {
  const [screen, setScreen] = useState<SetupScreen>(startAt);
  const page = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const config = useConfig();
  const { save, errors } = useSave();
  useFocusZone(pageZone, page, () => title.current?.focus());
  useEffect(() => {
    title.current?.focus();
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [screen]);

  const go = (by: number) => {
    const next = screens[screens.indexOf(screen) + by]!;
    setScreen(next);
    onScreen?.(next);
  };
  const position = steps.findIndex(({ id }) => id === screen);
  const step = steps[position];

  return (
    <main ref={page} data-section="setup" aria-label="Setup" className={styles.page}>
      {step && (
        <ol aria-label="Steps of setup" className={styles.progress}>
          {steps.map(({ id, label }, index) => (
            <li
              key={id}
              aria-current={index === position ? 'step' : undefined}
              className={index < position ? styles.passed : undefined}
            >
              <span className={styles.number} aria-hidden="true">
                {index < position ? <Icon name="check" size={11} /> : index + 1}
              </span>
              {label}
            </li>
          ))}
        </ol>
      )}
      <div ref={scroller} data-main-scroller className={styles.scroller}>
        {screen === 'welcome' && (
          <Welcome titleRef={title} onStart={() => go(1)} onSkip={onClose} />
        )}
        {screen === 'done' && (
          <>
            <ErrorText error={config.error?.message ?? null} />
            <SetupDone
              titleRef={title}
              // A tour needs the default agent, which the configuration holds.
              offers={config.data ? offers : []}
              onStartTour={(tour) => onStartTour(tour, config.data!.defaultAgent)}
              onOpenLauncher={onOpenLauncher}
            />
          </>
        )}
        {step && (
          <div className={styles.step}>
            <header>
              <h1 ref={title} tabIndex={-1} className={styles.title}>
                {step.title}
              </h1>
              <p className={styles.intro}>{step.intro}</p>
            </header>
            <ErrorText error={config.error?.message ?? null} />
            {config.data && <step.Content config={config.data} save={save} errors={errors} />}
          </div>
        )}
      </div>
      {step && (
        <footer className={styles.footer}>
          <Button onClick={() => go(-1)}>Back</Button>
          <Button variant="ghost" className={styles.skip} onClick={onClose}>
            Skip setup
          </Button>
          <Button variant="primary" onClick={() => go(1)}>
            Continue
          </Button>
        </footer>
      )}
    </main>
  );
}
