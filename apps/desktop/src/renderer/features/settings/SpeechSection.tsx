import { useId } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SpeechModelId } from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { keys, useFeature } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { CheckSetting, RadioSetting, type SaveOutcome } from './fields.tsx';
import { SettingsGroup } from './SettingsGroup.tsx';
import styles from './Settings.module.css';

const modelNames: Record<SpeechModelId, string> = {
  'moonshine-base': 'Moonshine base',
  'parakeet-tdt-0.6b': 'Parakeet TDT 0.6B',
  'parakeet-ultra': 'Parakeet Ultra',
};

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

/**
 * The Speech section of Settings: the model choice, which onSave saves, the mute of other apps
 * on Linux, and the models on disk, each with a Delete button. A model downloads the first time
 * the owner speaks.
 */
export function SpeechSection({
  model,
  onSave,
  error,
  muteOthers,
  onSaveMuteOthers,
  muteOthersError,
}: {
  model: SpeechModelId;
  onSave: (model: SpeechModelId) => Promise<SaveOutcome>;
  error?: string;
  muteOthers: boolean;
  onSaveMuteOthers: (muteOthers: boolean) => Promise<SaveOutcome>;
  muteOthersError?: string;
}) {
  const shortcut = useShortcuts().label('pushToTalk');
  // An older daemon refuses a configuration that names Parakeet Ultra.
  const supportsUltra = useFeature('parakeet-ultra');
  // An older daemon drops the setting when it saves the configuration.
  const canMuteOthers = useFeature('mute-others') && bridge().platform === 'linux';
  const showUltra = supportsUltra || model === 'parakeet-ultra';
  return (
    <SettingsGroup
      id="speech-model"
      names={Object.values(modelNames)}
      description={`${
        shortcut
          ? `Hold ${shortcut}, or click a microphone, and speak. In a text box with a microphone, the text goes in at the cursor. Outside text boxes, ${shortcut} writes to the input of the session's agent.`
          : "Click a microphone and speak. The text goes into its text box, or into the agent's input."
      } The text waits there until you send it. The speech stays on this computer.`}
    >
      <RadioSetting
        cards
        label="Speech model"
        hint={
          supportsUltra === false && !showUltra
            ? 'It downloads the first time you speak. Restart the daemon to get Parakeet Ultra.'
            : 'It downloads the first time you speak.'
        }
        value={model}
        options={[
          { value: 'moonshine-base', label: 'Moonshine base: small and fast, about 290 MB' },
          {
            value: 'parakeet-tdt-0.6b',
            label: 'Parakeet TDT 0.6B: more accurate, more CPU, about 660 MB',
          },
          ...(showUltra
            ? [
                {
                  value: 'parakeet-ultra' as const,
                  label: 'Parakeet Ultra: the most accurate, more CPU, about 670 MB',
                },
              ]
            : []),
        ]}
        error={error}
        onSave={onSave}
      />
      {canMuteOthers && (
        <CheckSetting
          label="Mute other apps while you speak"
          hint="Music, videos and calls go silent while the microphone is on, and come back a second after it turns off. They keep playing in the meantime."
          checked={muteOthers}
          error={muteOthersError}
          onSave={onSaveMuteOthers}
        />
      )}
      <DownloadedModels />
    </SettingsGroup>
  );
}

function DownloadedModels() {
  const labelId = useId();
  const client = useQueryClient();
  const models = useQuery({
    queryKey: keys.speechModels,
    queryFn: () => bridge().speech.listModels(),
    staleTime: 0,
  });
  const remove = useAction();
  const deleteModel = (model: SpeechModelId) =>
    void remove.run(async () => {
      try {
        await bridge().speech.deleteModel(model);
      } finally {
        await client.invalidateQueries({ queryKey: keys.speechModels });
      }
    });
  return (
    <div className={`${styles.row} ${styles.wide}`}>
      <span id={labelId} className={styles.label}>
        Downloaded models
      </span>
      {models.error && <ErrorText error={models.error.message} />}
      {models.data && (
        <ul aria-labelledby={labelId} className={styles.folders}>
          {models.data.length === 0 && <li className={styles.none}>No model is downloaded yet.</li>}
          {models.data.map((info) => (
            <li key={info.id} className={styles.folder}>
              <span>{modelNames[info.id]}</span>
              <span className={styles.hint}>{megabytes(info.bytes)}</span>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Delete ${modelNames[info.id]}`}
                aria-disabled={remove.busy}
                onClick={() => deleteModel(info.id)}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ErrorText error={remove.error} />
    </div>
  );
}
