import {
  builtInThemes,
  KEPT_THEME,
  themeInUse,
  type Theme,
  type ThemeSettings,
} from '@sessionhub/protocol/themes';
import { useMemo, type ReactNode } from 'react';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { CheckSetting } from '../settings/fields.tsx';
import { SettingsGroup } from '../settings/SettingsGroup.tsx';
import type { SectionProps } from '../settings/SettingsView.tsx';
import { ThemeSample } from './ThemeSample.tsx';
import styles from './Themes.module.css';

function ThemeCard({
  theme,
  inUse,
  animated,
  children,
}: {
  theme: Theme;
  inUse: boolean;
  animated: boolean;
  children: ReactNode;
}) {
  const shown = useMemo(() => (animated ? theme : { ...theme, scenes: [] }), [theme, animated]);
  return (
    <li className={styles.card} data-in-use={inUse || undefined}>
      <div className={styles.picture}>
        <ThemeSample theme={shown} />
      </div>
      <div className={styles.about}>
        <div className={styles.nameRow}>
          <h4 className={styles.name}>{theme.name}</h4>
          {inUse && <Badge tone="accent">In use</Badge>}
          {theme.seasonal && <Badge>Seasonal</Badge>}
        </div>
        {theme.description && <p className={styles.description}>{theme.description}</p>}
        <div className={styles.cardButtons}>{children}</div>
      </div>
    </li>
  );
}

/** The Themes page: a picture of the app in each theme, and the switch for animations. */
export function ThemesSection({ config, save, errors }: SectionProps) {
  const settings: ThemeSettings | undefined = config.theme;
  if (!settings)
    return <p className={styles.description}>Restart the sessionhub daemon to use themes.</p>;
  const change = (values: Partial<ThemeSettings>) =>
    save('theme', (current) => ({ ...current, theme: { ...current.theme, ...values } }));
  const used = themeInUse(settings);
  return (
    <>
      <SettingsGroup id="built-in-themes" card={false}>
        <ul className={styles.grid}>
          {builtInThemes.map((theme) => {
            const inUse = theme.id === used.id;
            return (
              <ThemeCard key={theme.id} theme={theme} inUse={inUse} animated={settings.animations}>
                {/* The button stays in place after a click, so that the focus stays on it. */}
                <Button
                  size="sm"
                  variant={inUse ? 'default' : 'primary'}
                  aria-label={inUse ? `${theme.name} is in use` : `Apply ${theme.name}`}
                  aria-disabled={inUse}
                  onClick={() => !inUse && void change({ use: theme.id })}
                >
                  {inUse ? 'Applied' : 'Apply'}
                </Button>
              </ThemeCard>
            );
          })}
        </ul>
        {used.id === KEPT_THEME && (
          <p className={styles.description}>
            sessionhub uses “{used.name}”, a look that you kept from an agent. Apply a theme to
            replace it.
          </p>
        )}
        <ErrorText error={errors.theme ?? null} />
      </SettingsGroup>
      <SettingsGroup id="theme-animations">
        <CheckSetting
          label="Animate themes"
          hint="Show the moving drawings of a theme, such as the snow of Christmas. They also stop when your system asks for less motion."
          checked={settings.animations}
          onSave={(animations) => change({ animations })}
        />
      </SettingsGroup>
    </>
  );
}
