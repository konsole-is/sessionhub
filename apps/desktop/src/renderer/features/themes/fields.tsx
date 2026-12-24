import { midnight, readTheme, type Fill } from '@sessionhub/protocol/themes';
import { useId, useState } from 'react';
import { Button } from '../../components/Button.tsx';
import settings from '../settings/Settings.module.css';
import styles from './Themes.module.css';

export function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <span className={styles.color}>
      <input
        type="color"
        aria-label={label}
        className={styles.swatch}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <input
        aria-label={`${label}, as text`}
        className={styles.hex}
        spellCheck={false}
        value={typed ?? value}
        onChange={(event) => {
          const text = event.target.value;
          setTyped(text);
          if (/^#[0-9a-f]{6}$/i.test(text)) onChange(text.toLowerCase());
        }}
        onBlur={() => setTyped(null)}
      />
    </span>
  );
}

export function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<[T, string]>;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <span role="radiogroup" aria-label={label} className={settings.segmented}>
      {options.map(([option, text]) => (
        <label key={option} className={styles.choice}>
          <input
            type="radio"
            name={name}
            checked={option === value}
            onChange={() => onChange(option)}
          />
          {text}
        </label>
      ))}
    </span>
  );
}

export function Slider({
  label,
  value,
  max = 1,
  step = 0.05,
  onChange,
}: {
  label: string;
  value: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
}) {
  return (
    <input
      type="range"
      aria-label={label}
      className={styles.slider}
      min={0}
      max={max}
      step={step}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    />
  );
}

export function FillField({
  label,
  value,
  solidOnly,
  onChange,
}: {
  label: string;
  value: Fill;
  solidOnly: boolean;
  onChange: (value: Fill) => void;
}) {
  const gradient = typeof value === 'string' ? null : value;
  const stops = gradient?.stops ?? [value as string];
  return (
    <div className={styles.fill}>
      {!solidOnly && (
        <Choice
          label={`${label}, kind`}
          value={gradient ? 'gradient' : 'solid'}
          options={[
            ['solid', 'Solid'],
            ['gradient', 'Gradient'],
          ]}
          onChange={(kind) =>
            onChange(kind === 'solid' ? stops[0]! : { angle: 160, stops: [stops[0]!, stops[0]!] })
          }
        />
      )}
      {stops.map((stop, index) => (
        <ColorField
          key={index}
          label={gradient ? `${label}, color ${index + 1}` : label}
          value={stop}
          onChange={(color) =>
            onChange(gradient ? { ...gradient, stops: stops.with(index, color) } : color)
          }
        />
      ))}
      {gradient && (
        <span className={styles.gradientTools}>
          <Slider
            label={`${label}, angle`}
            max={355}
            step={5}
            value={gradient.angle}
            onChange={(angle) => onChange({ ...gradient, angle })}
          />
          <Button
            size="sm"
            disabled={stops.length >= 4}
            onClick={() => onChange({ ...gradient, stops: [...stops, stops.at(-1)!] })}
          >
            Add color
          </Button>
          <Button
            size="sm"
            disabled={stops.length <= 2}
            onClick={() => onChange({ ...gradient, stops: stops.slice(0, -1) })}
          >
            Remove color
          </Button>
        </span>
      )}
    </div>
  );
}

const fonts = {
  interfaceFont: [
    [midnight.base.interfaceFont, 'Geist'],
    ['system-ui, sans-serif', 'System'],
    ["Georgia, 'Times New Roman', serif", 'Serif'],
    [midnight.base.codeFont, 'Geist Mono'],
  ],
  codeFont: [
    [midnight.base.codeFont, 'Geist Mono'],
    ["'JetBrains Mono', monospace", 'JetBrains Mono'],
    ['ui-monospace, monospace', 'System mono'],
  ],
} satisfies Record<string, Array<[string, string]>>;

const OTHER = 'other';

/** A choice of fonts, with a field for the name of any other font on this computer. */
export function FontField({
  kind,
  label,
  value,
  onChange,
}: {
  kind: keyof typeof fonts;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const listed = fonts[kind].some(([font]) => font === value);
  const [other, setOther] = useState(!listed);
  const [typed, setTyped] = useState<string | null>(null);
  const read = (font: string) => {
    const { theme, problems } = readTheme({ base: { [kind]: font } }, midnight);
    return problems.length ? null : theme.base[kind];
  };
  const wrong = typed !== null && read(typed) === null;
  return (
    <span className={styles.fill}>
      <select
        aria-label={label}
        className={settings.select}
        value={other || !listed ? OTHER : value}
        onChange={(event) => {
          setOther(event.target.value === OTHER);
          setTyped(null);
          if (event.target.value !== OTHER) onChange(event.target.value);
        }}
      >
        {fonts[kind].map(([font, name]) => (
          <option key={name} value={font}>
            {name}
          </option>
        ))}
        <option value={OTHER}>Another font</option>
      </select>
      {(other || !listed) && (
        <input
          aria-label={`${label}, name`}
          aria-invalid={wrong}
          title="The name of an installed font, such as Inter. Put commas between several names."
          className={settings.input}
          spellCheck={false}
          value={typed ?? value}
          onChange={(event) => {
            setTyped(event.target.value);
            const font = read(event.target.value);
            if (font) onChange(font);
          }}
          onBlur={() => setTyped(null)}
        />
      )}
    </span>
  );
}
