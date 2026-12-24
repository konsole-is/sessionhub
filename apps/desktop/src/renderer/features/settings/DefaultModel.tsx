import type { ParamsOf } from '@sessionhub/protocol';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { bridge, request } from '../../api/bridge.ts';
import { Button } from '../../components/Button.tsx';
import { SelectSetting, TextSetting, type SaveOutcome } from './fields.tsx';
import styles from './Settings.module.css';

// A model name cannot start with a dash.
const CUSTOM = '-custom';

/** Keep the saved model selectable even when the CLI no longer lists it. */
export function DefaultModel({
  agent,
  command,
  value,
  error,
  onSave,
}: {
  agent: ParamsOf<'agents.models'>['agent'];
  command: string;
  value: string;
  error?: string;
  onSave: (value: string) => Promise<SaveOutcome>;
}) {
  const [custom, setCustom] = useState(false);
  const models = useQuery({
    queryKey: ['agent-models', agent, command],
    queryFn: async () => {
      const { features } = await bridge().daemonInfo();
      if (!features.includes('agent-models')) return null;
      return request('agents.models', { agent });
    },
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  const choices = models.isSuccess ? models.data : [];
  if (choices === null)
    return <p className={styles.hint}>Restart the daemon to set a default model.</p>;

  const options = [{ value: '', label: 'Use agent default' }, ...choices];
  if (value && !options.some((choice) => choice.value === value))
    options.push({ value, label: value });
  options.push({ value: CUSTOM, label: 'Custom model…' });

  return (
    <>
      <SelectSetting
        label="Default model"
        value={custom ? CUSTOM : value}
        hint={
          models.isFetching
            ? 'Loading models…'
            : models.isError
              ? 'Could not load models. Retry or enter a custom model.'
              : 'For new sessions that do not request a model.'
        }
        options={options}
        error={custom ? undefined : error}
        onSave={async (choice) => {
          setCustom(choice === CUSTOM);
          if (choice === CUSTOM) return 'cancelled';
          return onSave(choice);
        }}
      >
        {models.isError && (
          <Button size="sm" disabled={models.isFetching} onClick={() => void models.refetch()}>
            Retry
          </Button>
        )}
      </SelectSetting>
      {custom && (
        <TextSetting
          explicitSave
          label="Custom model"
          hint="Enter a model name or ID."
          value={value}
          error={error}
          onSave={async (name) => {
            const result = await onSave(name);
            if (result === 'saved') setCustom(false);
            return result;
          }}
        />
      )}
    </>
  );
}
