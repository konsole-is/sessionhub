import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { MessageInput } from './message-input';
import type { LauncherEntry } from '@sessionhub/protocol';
import Bot from 'lucide-react-native/icons/bot';
import Check from 'lucide-react-native/icons/check';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Folder from 'lucide-react-native/icons/folder';
import FolderGit from 'lucide-react-native/icons/folder-git-2';
import { ProjectIcon, ProjectMark } from './control-icon';
import Laptop from 'lucide-react-native/icons/laptop';
import Monitor from 'lucide-react-native/icons/monitor';
import Plus from 'lucide-react-native/icons/plus';
import X from 'lucide-react-native/icons/x';
import { RepositoryPicker } from './repository-picker';
import { destination, type Computer } from './repositories';
import { agents, type SampleSession } from './sessions';
import { createStyles } from './theme';

type Props = {
  sessions: SampleSession[];
  history: { project: string; computer: string }[];
  wide: boolean;
  gap: number;
  create: (session: Omit<SampleSession, 'id'>) => void;
  close: () => void;
};
type Picker = 'Computer' | 'Agent' | 'Project' | 'Folder';
const computers = ['Workstation', 'Laptop'] as const;
function Choice({
  name,
  icon,
  selected,
  choose,
}: {
  name: string;
  icon?: ReactNode;
  selected: boolean;
  choose: () => void;
}) {
  const { colors, ui, styles } = useStyles();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={name}
      aria-checked={selected}
      onPress={choose}
      style={({ pressed }) => [styles.row, pressed && ui.pressed]}
    >
      {icon}
      <Text style={[ui.fill, ui.body]}>{name}</Text>
      {selected && <Check size={17} color={colors.text} />}
    </Pressable>
  );
}

export function NewSession({ sessions, history, wide, gap, create, close }: Props) {
  const { colors, ui, styles } = useStyles();
  const [computer, setComputer] = useState<Computer>('Workstation');
  const [checkout, setCheckout] = useState<LauncherEntry>();
  const [browse, setBrowse] = useState(false);
  const [picker, setPicker] = useState<Picker>();
  const [query, setQuery] = useState('');
  const [project, setProject] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [folder, setFolder] = useState('');
  const [agent, setAgent] = useState('Codex');
  const [voice, setVoice] = useState(false);
  const [prompt, setPrompt] = useState('');
  const started = useRef(false);
  const projects = [
    ...new Set(
      [...sessions, ...history].flatMap((s) =>
        s.computer === computer && s.project ? [s.project] : [],
      ),
    ),
  ];
  const projectName = adding ? name.trim() : project;
  const canCreate = !voice && !!(checkout && prompt.trim() && (!adding || projectName));
  const validFolder = folder
    .trim()
    .split('/')
    .every((part) => part && part !== '.' && part !== '..');
  const Machine = computer === 'Laptop' ? Laptop : Monitor;
  const Place = checkout?.kind === 'folder' ? Folder : FolderGit;
  const choosing = !checkout || browse;
  const back = () => {
    if (picker) setPicker(undefined);
    else if (!wide && browse && checkout) setBrowse(false);
    else close();
  };
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      back();
      return true;
    });
    return () => listener.remove();
  });
  function select(entry: LauncherEntry) {
    setCheckout(entry);
    setPicker(undefined);
    setBrowse(false);
  }
  function start() {
    if (!canCreate || !checkout || started.current) return;
    started.current = true;
    create({
      computer,
      destination: checkout,
      project: projectName,
      agent,
      state: 'idle',
      title: prompt.trim().split('\n')[0]!.slice(0, 72),
      updated: 'Now',
      message: 'Preview created. No agent is connected.',
      launch: { prompt: prompt.trim() },
    });
  }
  const choices = (
    <ScrollView contentContainerStyle={ui.page} keyboardShouldPersistTaps="handled">
      {picker === 'Computer' &&
        computers.map((item) => (
          <Choice
            key={item}
            name={item}
            selected={computer === item}
            choose={() => {
              if (computer !== item) {
                setComputer(item);
                setCheckout(undefined);
                setQuery('');
                setFolder('');
                setProject(undefined);
                setAdding(false);
                setName('');
                setBrowse(false);
              }
              setPicker(undefined);
            }}
          />
        ))}
      {picker === 'Agent' &&
        agents.map((item) => (
          <Choice
            key={item}
            name={item}
            selected={agent === item}
            choose={() => {
              setAgent(item);
              setPicker(undefined);
            }}
          />
        ))}
      {picker === 'Project' && (
        <>
          {[undefined, ...projects].map((item) => (
            <Choice
              key={item ?? ''}
              name={item ?? 'No project'}
              icon={item ? <ProjectMark /> : undefined}
              selected={!adding && project === item}
              choose={() => {
                setAdding(false);
                setProject(item);
                setPicker(undefined);
              }}
            />
          ))}
          <Pressable
            style={styles.row}
            accessibilityRole="button"
            onPress={() => {
              setAdding(true);
              setPicker(undefined);
            }}
          >
            <Plus size={17} color={colors.icon} />
            <Text style={ui.label}>New project</Text>
          </Pressable>
        </>
      )}
      {picker === 'Folder' && (
        <>
          <Text style={ui.detail}>{computer} · ~/projects/</Text>
          <TextInput
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Folder name"
            value={folder}
            onChangeText={setFolder}
            placeholder="Folder inside ~/projects"
            placeholderTextColor={colors.muted}
            style={[ui.body, styles.field]}
          />
          <Pressable
            accessibilityRole="button"
            disabled={!validFolder}
            accessibilityState={{ disabled: !validFolder }}
            onPress={() => select(destination(folder.trim(), 'folder'))}
            style={[styles.create, validFolder && styles.enabled]}
          >
            <Text style={[ui.label, validFolder && styles.enabledLabel]}>Use folder</Text>
          </Pressable>
        </>
      )}
    </ScrollView>
  );
  const browser = (
    <RepositoryPicker
      sessions={sessions}
      computer={computer}
      selected={checkout}
      query={query}
      onQuery={setQuery}
      onChoose={select}
      openFolder={() => setPicker('Folder')}
    />
  );
  const draft = (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
      <View style={styles.group}>
        <Pressable
          disabled={wide}
          accessibilityRole={wide ? undefined : 'button'}
          accessibilityLabel={wide ? undefined : 'Choose repository'}
          onPress={() => setBrowse(true)}
          style={styles.row}
        >
          <Place color={colors.icon} size={19} />
          <View style={ui.fill}>
            <Text style={ui.title}>{checkout?.name ?? 'Choose a repository'}</Text>
            <Text style={ui.detail}>{checkout?.path ?? 'Select a checkout or open a folder.'}</Text>
          </View>
          {!wide && <ChevronRight size={16} color={colors.icon} />}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Choose project"
          onPress={() => setPicker('Project')}
          style={[styles.row, ui.divider]}
        >
          <ProjectIcon size={18} color={colors.icon} />
          <Text style={ui.label}>Project</Text>
          <Text style={styles.value}>{adding ? 'New project' : (project ?? 'No project')}</Text>
          <ChevronRight size={16} color={colors.icon} />
        </Pressable>
        {adding && (
          <TextInput
            accessibilityLabel="Project name"
            value={name}
            onChangeText={setName}
            placeholder="Project name"
            placeholderTextColor={colors.muted}
            style={[ui.body, styles.field, styles.project]}
          />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Choose agent"
          onPress={() => setPicker('Agent')}
          style={[styles.row, ui.divider]}
        >
          <Bot size={17} color={colors.icon} />
          <Text style={ui.label}>Agent</Text>
          <Text style={styles.value}>{agent}</Text>
          <ChevronRight size={16} color={colors.icon} />
        </Pressable>
      </View>
      <View style={styles.prompt}>
        <Text style={ui.label}>First prompt</Text>
        <MessageInput
          voice={voice}
          setVoice={setVoice}
          containerStyle={styles.promptBox}
          accessibilityLabel="First prompt"
          value={prompt}
          onChangeText={setPrompt}
          placeholder="What should the agent work on?"
          placeholderTextColor={colors.muted}
          multiline
          style={[ui.body, styles.input]}
        />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Create session"
        accessibilityState={{ disabled: !canCreate }}
        disabled={!canCreate}
        onPress={start}
        style={({ pressed }) => [styles.create, canCreate && styles.enabled, pressed && ui.pressed]}
      >
        <Text style={[ui.label, canCreate ? styles.enabledLabel : styles.disabledLabel]}>
          Create session
        </Text>
      </Pressable>
      <Text style={[ui.detail, styles.foot]}>
        Preview only. Sessions stay here until you reload.
      </Text>
    </ScrollView>
  );
  const canBack = !!picker || (!wide && browse && !!checkout);
  return (
    <KeyboardAvoidingView
      style={[ui.fill, styles.screen, { maxWidth: wide ? 1060 : 550 }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={[ui.row, styles.header]}>
        {canBack && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to new session"
            onPress={back}
            style={ui.iconButton}
          >
            <ChevronLeft size={22} color={colors.text} />
          </Pressable>
        )}
        <Text accessibilityRole="header" style={[ui.fill, ui.title, !canBack && styles.title]}>
          {picker ?? 'New session'}
        </Text>
        {!picker && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Choose computer"
            onPress={() => setPicker('Computer')}
            style={styles.computer}
          >
            <Machine size={16} color={colors.icon} />
            <Text style={ui.label}>{computer}</Text>
            <ChevronDown size={14} color={colors.icon} />
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cancel new session"
          onPress={close}
          style={ui.iconButton}
        >
          <X size={20} color={colors.icon} />
        </Pressable>
      </View>
      {picker ? (
        <View
          style={[
            ui.fill,
            styles.choices,
            gap > 0 && { width: '50%', paddingRight: gap / 2, alignSelf: 'flex-start' },
          ]}
        >
          {choices}
        </View>
      ) : wide ? (
        <View style={[ui.fill, styles.split, { gap }]}>
          <View style={[ui.fill, styles.browser]}>{browser}</View>
          <View style={ui.fill}>{draft}</View>
        </View>
      ) : choosing ? (
        browser
      ) : (
        draft
      )}
    </KeyboardAvoidingView>
  );
}
const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    screen: { width: '100%', alignSelf: 'center' },
    header: {
      minHeight: 54,
      borderBottomWidth: 1,
      borderColor: colors.line,
      gap: 4,
      paddingRight: 4,
    },
    title: { paddingLeft: 16, fontSize: 17 },
    computer: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 5,
    },
    split: { flexDirection: 'row' },
    browser: { borderRightWidth: 1, borderColor: colors.line },
    choices: { width: '100%', maxWidth: 540, alignSelf: 'center' },
    content: { padding: 16, gap: 17 },
    group: {
      borderRadius: 13,
      backgroundColor: colors.panel,
      borderWidth: 1,
      borderColor: colors.line,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      minHeight: 50,
      paddingHorizontal: 14,
      paddingVertical: 12,
    },
    value: { flex: 1, textAlign: 'right', fontSize: 13, color: colors.muted },
    field: { minHeight: 44, padding: 12, borderRadius: 11, backgroundColor: colors.raised },
    project: { marginHorizontal: 12, marginBottom: 12 },
    prompt: { gap: 10 },
    input: { minHeight: 142, padding: 12, textAlignVertical: 'top' },
    promptBox: {
      backgroundColor: colors.panel,
      borderColor: colors.line,
      borderWidth: 1,
    },
    create: {
      minHeight: 46,
      borderRadius: 12,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: colors.raised,
    },
    enabled: { backgroundColor: colors.accentFill },
    enabledLabel: { color: colors.onAccent },
    disabledLabel: { color: colors.muted },
    foot: { textAlign: 'center', marginTop: -6 },
  }),
);
