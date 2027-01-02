import { useRef, type ComponentRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import CornerDownLeft from 'lucide-react-native/icons/corner-down-left';
import { createStyles } from './theme';
import Plus from 'lucide-react-native/icons/plus';
import X from 'lucide-react-native/icons/x';
import { AgentComposer, type ComposerProps } from './conversation';
import { completedStepTitles } from './phases';
import type { Work, SessionView, UpdateView, Shell } from './session-work';

function response(command: string, work: Work, path: string) {
  if (!work.branch && command.startsWith('git ')) return 'This folder has no Git repository.';
  switch (command) {
    case 'help':
      return 'Sample commands: pwd, ls, git status, git diff --stat, clear';
    case 'pwd':
      return path;
    case 'ls':
      return work.files.map((file) => file.path).join('  ');
    case 'git status':
      return ['On branch ' + work.branch, ...work.files.map((f) => '  modified: ' + f.path)].join(
        '\n',
      );
    case 'git diff --stat':
      return work.files.map((f) => f.path + '  +' + f.added + ' -' + f.removed).join('\n');
    default:
      return 'Unknown sample command. Type help to see the available commands.';
  }
}

export function TerminalPreview({
  work,
  view,
  update,
  codeSize,
  composer,
}: {
  work: Work;
  view: SessionView;
  update: UpdateView;
  codeSize: number;
  composer: ComposerProps;
}) {
  const { colors, ui, styles } = useStyles();
  const { session, setVoice } = composer;
  const { shells = [], activeShell, nextShell = 1 } = session.state === 'ended' ? {} : view;
  const shell = shells.find((s) => s.id === activeShell);
  const { command = '', output = [] } = shell ?? {};
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const tabs = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollAfterCommand = useRef(false);
  const font = [ui.code, { fontSize: codeSize, lineHeight: codeSize + 6 }];
  function addShell() {
    setVoice(false);
    update({
      shells: [...shells, { id: nextShell, command: '', output: [] }],
      nextShell: nextShell + 1,
      activeShell: nextShell,
    });
  }
  function closeShell() {
    const remaining = shells.filter((s) => s.id !== activeShell);
    update({ shells: remaining, activeShell: remaining.at(-1)?.id });
  }
  function edit(patch: Partial<Pick<Shell, 'command' | 'output'>>) {
    update({ shells: shells.map((s) => (s.id === activeShell ? { ...s, ...patch } : s)) });
  }
  function send(input: string) {
    const value = input.trim();
    if (!value || !shell) return;
    scrollAfterCommand.current = true;
    edit({
      command: '',
      output:
        value === 'clear'
          ? []
          : [...output, '$ ' + value, response(value, work, session.destination.path)].slice(-100),
    });
  }
  function terminalTab(label: string, id?: number) {
    const active = id === activeShell;
    return (
      <Pressable
        key={label}
        accessibilityRole="tab"
        aria-selected={active}
        onPress={() => {
          setVoice(false);
          update({ activeShell: id });
        }}
        style={[styles.terminalTab, active && styles.selected]}
      >
        <Text style={[ui.label, { color: active ? colors.text : colors.muted }]}>{label}</Text>
      </Pressable>
    );
  }
  return (
    <View style={[ui.fill, styles.screen]}>
      <View style={styles.strip}>
        {terminalTab('Agent')}
        <ScrollView
          ref={tabs}
          horizontal
          showsHorizontalScrollIndicator={false}
          onContentSizeChange={() => {
            if (activeShell === nextShell - 1) tabs.current?.scrollToEnd({ animated: false });
          }}
        >
          {shells.map((s) => terminalTab('Shell ' + s.id, s.id))}
        </ScrollView>
        {session.state !== 'ended' && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add shell"
            style={[styles.terminalTab, ui.row]}
            onPress={addShell}
          >
            <Plus size={16} color={colors.muted} />
            <Text style={ui.label}>Add shell</Text>
          </Pressable>
        )}
      </View>
      {shell && (
        <View style={[styles.status, ui.row]}>
          <Text style={[ui.detail, ui.fill]}>Shell {shell.id} · Local simulation</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={'Close Shell ' + shell.id}
            style={ui.iconButton}
            onPress={closeShell}
          >
            <X size={17} color={colors.muted} />
          </Pressable>
        </View>
      )}
      <ScrollView
        key={shell?.id ?? 'agent'}
        ref={scroll}
        contentContainerStyle={styles.log}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          if (scrollAfterCommand.current) scroll.current?.scrollToEnd({ animated: false });
          scrollAfterCommand.current = false;
        }}
      >
        <Text selectable style={[font, styles.green]}>
          {session.destination.path} <Text style={styles.blue}>{work.branch}</Text>
        </Text>
        {shell ? (
          <>
            <Text style={[font, styles.dim]}>Type help or tap a command below.</Text>
            {output.map((line, i) => (
              <Text key={i} selectable style={[font, i % 2 === 0 && styles.blue]}>
                {line}
              </Text>
            ))}
          </>
        ) : (
          <>
            <Text selectable style={font}>
              $ {session.agent.toLowerCase()}
            </Text>
            <Text selectable style={[font, styles.blue]}>
              › {work.summary}
            </Text>
            {work.events.length
              ? work.events.map((event) => (
                  <View key={event.time}>
                    <Text selectable style={font}>
                      <Text style={styles.dim}>{event.time} </Text>$ {event.command}
                    </Text>
                    <Text selectable style={[font, styles.green]}>
                      {event.result}
                    </Text>
                  </View>
                ))
              : completedStepTitles(work, session).map((step) => (
                  <Text key={step} selectable style={font}>
                    ✓ {step}
                  </Text>
                ))}
            {work.files.length > 0 && (
              <View>
                <Text style={font}>$ git diff --stat</Text>
                <Text selectable style={[font, styles.green]}>
                  {response('git diff --stat', work, session.destination.path)}
                </Text>
              </View>
            )}
            <Text selectable style={[font, styles.dim]}>
              {session.agent} · {session.updated}
            </Text>
            <Text selectable style={font}>
              {session.message}
            </Text>
            {session.updates?.map((message) => (
              <Text key={message} selectable style={font}>
                {message}
              </Text>
            ))}
            {session.replies?.map((message, i) => (
              <Text key={i} style={[font, styles.blue]}>
                › {message}
              </Text>
            ))}
          </>
        )}
      </ScrollView>
      {!shell && (
        <AgentComposer
          {...composer}
          onSend={(text) => {
            scrollAfterCommand.current = true;
            composer.onSend(text);
          }}
        />
      )}
      {shell && (
        <View style={ui.divider}>
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="always"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.keys}
          >
            {['git status', 'git diff --stat', 'ls', 'pwd', 'clear'].map((item) => (
              <Pressable
                accessibilityRole="button"
                style={styles.key}
                key={item}
                onPress={() => send(item)}
              >
                <Text style={ui.code}>{item}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <View style={styles.prompt}>
            <Text style={[font, styles.green]}>$</Text>
            <TextInput
              accessibilityLabel="Sample command"
              value={command}
              onChangeText={(text) => edit({ command: text })}
              autoCorrect={false}
              autoCapitalize="none"
              style={[font, ui.fill, { minHeight: 44 }]}
              returnKeyType="send"
              onSubmitEditing={() => send(command)}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Run sample command"
              style={ui.iconButton}
              onPress={() => send(command)}
            >
              <CornerDownLeft size={18} color={colors.muted} />
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}
const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    screen: { backgroundColor: colors.ground },
    status: { backgroundColor: colors.panel, paddingLeft: 14 },
    strip: { flexDirection: 'row', borderBottomWidth: 1, borderColor: colors.line },
    terminalTab: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: 12,
      borderBottomWidth: 2,
      borderBottomColor: 'transparent',
    },
    selected: { borderBottomColor: colors.accent },
    log: { padding: 14, gap: 12 },
    blue: { color: colors.accent },
    green: { color: colors.success },
    dim: { color: colors.muted },
    keys: { paddingHorizontal: 8, gap: 6, paddingTop: 6 },
    key: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: 12,
      borderRadius: 8,
      backgroundColor: colors.raised,
    },
    prompt: { flexDirection: 'row', alignItems: 'center', paddingLeft: 14, gap: 8 },
  }),
);
