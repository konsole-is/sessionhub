import { useCallback, useEffect, useState, useRef, type ComponentRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Check from 'lucide-react-native/icons/check';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import FlaskConical from 'lucide-react-native/icons/flask-conical';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import Expand from 'lucide-react-native/icons/expand';
import Shrink from 'lucide-react-native/icons/shrink';
import FileCode from 'lucide-react-native/icons/file-code-2';
import MessageSquare from 'lucide-react-native/icons/message-square';
import Search from 'lucide-react-native/icons/search';
import X from 'lucide-react-native/icons/x';
import {
  diffLines,
  totals,
  type ChangedFile,
  type SessionView,
  type UpdateView,
  type Work,
} from './session-work';
import type { Preferences } from './view-controls';
import { MessageInput } from './message-input';
import type { PaneSplit } from './pane-layout';
import { createStyles } from './theme';

export function Counts({ files }: { files: ChangedFile[] }) {
  const { colors, styles } = useStyles();
  const { added, removed } = totals(files);
  return (
    <Text style={styles.stats}>
      <Text style={{ color: colors.success }}>+{added.toLocaleString('en-US')}</Text>
      {'  '}
      <Text style={{ color: colors.danger }}>−{removed.toLocaleString('en-US')}</Text>
    </Text>
  );
}

type Props = {
  work: Work;
  view: SessionView;
  update: UpdateView;
  settings: Preferences;
  split: boolean;
  panes?: PaneSplit;
};

function folderOf(file: ChangedFile) {
  return file.path.slice(0, file.path.lastIndexOf('/') + 1);
}
function groupKey(file: ChangedFile) {
  return file.change ? 'change:' + file.change.id : 'folder:' + folderOf(file);
}
function nextPending(files: ChangedFile[], current: ChangedFile, reviewed: string[]) {
  const index = files.indexOf(current);
  const pending = (file: ChangedFile) => file !== current && !reviewed.includes(file.path);
  return files.slice(index + 1).find(pending) ?? files.find(pending);
}

function fileGroups(files: ChangedFile[], repo: string) {
  const groups = new Map<string, { heading: string; sources: ChangedFile[] }>();
  const byPath = new Map(files.map((file) => [file.path, file]));
  const tests = new Map<string, ChangedFile[]>();
  for (const file of files) {
    const source = file.testOf && byPath.get(file.testOf);
    if (source && !source.testOf && source.change?.id === file.change?.id) {
      const linked = tests.get(source.path) ?? [];
      linked.push(file);
      tests.set(source.path, linked);
      continue;
    }
    const folder = folderOf(file);
    const key = groupKey(file);
    const group = groups.get(key) ?? {
      heading: file.change?.title ?? (folder || repo + ' /'),
      sources: [],
    };
    group.sources.push(file);
    groups.set(key, group);
  }
  return { groups, tests };
}

export function Changes({ work, view, update, settings, split, panes }: Props) {
  const { colors, ui, styles } = useStyles();
  const { files } = work;
  const [openTests, setOpenTests] = useState<string>();
  const reviewed = view.reviewed ?? [];
  const large = files.length > 12;
  const [query, setQuery] = useState('');
  const [remaining, setRemaining] = useState(false);
  const term = query.trim().toLowerCase();
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const [searchFolds, setSearchFolds] = useState<Record<string, boolean>>({});
  const expanded = term ? searchFolds : folds;
  const setExpanded = term ? setSearchFolds : setFolds;
  const offset = useRef(0);
  const list = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const restore = useCallback((node: ComponentRef<typeof ScrollView> | null) => {
    list.current = node;
    if (node && offset.current) node.scrollTo({ y: offset.current, animated: false });
  }, []);
  const search = (value: string) => {
    setQuery(value);
    setSearchFolds({});
    offset.current = 0;
    list.current?.scrollTo({ y: 0, animated: false });
  };
  const showFiles = split && !view.diffExpanded;
  const selected = files.find((f) => f.path === view.file) ?? (split ? files[0] : undefined);
  useEffect(() => {
    if (selected && view.file !== selected.path) update({ file: selected.path });
  }, [selected, view.file, update]);
  if (!files.length)
    return (
      <View style={ui.page}>
        <Text style={ui.detail}>No changed files yet.</Text>
      </View>
    );
  const matches = files.filter(
    (f) =>
      !term || f.path.toLowerCase().includes(term) || f.change?.title.toLowerCase().includes(term),
  );
  const visible = remaining ? matches.filter((f) => !reviewed.includes(f.path)) : matches;
  const { groups, tests } = fileGroups(visible, work.repo);
  const next = large && selected ? nextPending(matches, selected, reviewed) : undefined;
  const openFile = (file: ChangedFile) => {
    setOpenTests(file.testOf ?? file.path);
    update({ file: file.path, reviewLine: undefined });
  };
  const fileRow = (file: ChangedFile, sharedFolder: string, nested = false): React.ReactElement => {
    const checked = reviewed.includes(file.path);
    const folder = folderOf(file);
    const showPath = !sharedFolder && !!folder && (!!file.change || nested);
    const Icon = checked ? CircleCheck : nested || file.testOf ? FlaskConical : FileCode;
    const linked = tests.get(file.path);
    const showTests =
      !!term || openTests === file.path || selected === file || selected?.testOf === file.path;
    return (
      <View key={file.path}>
        <View style={[styles.fileRow, selected === file && styles.current]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={'Open ' + file.path}
            aria-selected={selected === file}
            onPress={() => openFile(file)}
            style={({ pressed }) => [ui.fill, styles.file, pressed && ui.pressed]}
          >
            <Icon size={16} color={checked ? colors.success : colors.muted} />
            <View style={[ui.fill, styles.name, !showPath && ui.row]}>
              <Text style={[ui.label, !showPath && ui.fill, styles.name]}>
                {file.path.slice(folder.length)}
              </Text>
              <View style={ui.row}>
                {showPath && (
                  <Text
                    style={[ui.detail, ui.fill, styles.name]}
                    numberOfLines={1}
                    ellipsizeMode="middle"
                  >
                    {folder}
                  </Text>
                )}
                <Counts files={[file]} />
              </View>
            </View>
          </Pressable>
          {linked && !showTests && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={'Show tests for ' + file.path}
              style={({ pressed }) => [styles.action, pressed && ui.pressed]}
              onPress={() => setOpenTests(file.path)}
            >
              <Text style={ui.detail}>
                {linked.length} {linked.length === 1 ? 'test' : 'tests'}
              </Text>
              <ChevronRight size={13} color={colors.muted} />
            </Pressable>
          )}
        </View>
        {linked && showTests && (
          <View style={styles.tests}>
            {linked.map((test) => fileRow(test, sharedFolder, true))}
          </View>
        )}
      </View>
    );
  };
  const review = (file: ChangedFile) =>
    update({
      file: file.path,
      reviewed: reviewed.includes(file.path)
        ? reviewed.filter((p) => p !== file.path)
        : [...reviewed, file.path],
    });
  return (
    <View style={[ui.fill, styles.workspace, { gap: panes?.gap }]}>
      {(showFiles || !selected) && (
        <View
          style={
            split
              ? [styles.sidebar, panes && { width: panes.width, maxWidth: panes.width }]
              : ui.fill
          }
        >
          <View style={styles.summary}>
            <View style={ui.row}>
              <Text style={[ui.fill, ui.title]}>
                {files.length} {files.length === 1 ? 'file' : 'files'}
              </Text>
              <Counts files={files} />
            </View>
            <Text style={ui.detail}>
              {reviewed.length} of {files.length} reviewed
            </Text>
            <View style={styles.progress}>
              <View
                style={[styles.done, { width: `${(reviewed.length / files.length) * 100}%` }]}
              />
            </View>
            {large && (
              <View style={ui.row}>
                <View style={[ui.fill, styles.search]}>
                  <Search size={15} color={colors.muted} />
                  <TextInput
                    style={[ui.body, ui.fill, styles.name]}
                    accessibilityLabel="Search changed files"
                    placeholder="Find file or group"
                    placeholderTextColor={colors.muted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={query}
                    onChangeText={search}
                  />
                  {!!query && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Clear file search"
                      style={ui.iconButton}
                      onPress={() => search('')}
                    >
                      <X size={15} color={colors.muted} />
                    </Pressable>
                  )}
                </View>
                <Pressable
                  accessibilityRole="button"
                  aria-pressed={remaining}
                  accessibilityLabel="Unreviewed"
                  style={styles.disclosure}
                  onPress={() => {
                    setRemaining(!remaining);
                    search(query);
                  }}
                >
                  <View style={[styles.checkbox, remaining && styles.checked]}>
                    {remaining && <Check size={12} color={colors.text} />}
                  </View>
                  <Text style={ui.label}>Unreviewed</Text>
                </Pressable>
              </View>
            )}
          </View>
          <ScrollView
            ref={restore}
            scrollEventThrottle={50}
            onScroll={(event) => {
              offset.current = event.nativeEvent.contentOffset.y;
            }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={styles.files}
          >
            {!groups.size && (
              <Text style={ui.detail}>{term ? 'No matching files' : 'All files reviewed'}</Text>
            )}
            {Array.from(groups, ([key, group], index) => {
              const members = group.sources.flatMap((f) => [f, ...(tests.get(f.path) ?? [])]);
              const count = members.filter((f) => reviewed.includes(f.path)).length;
              const open =
                !large || (expanded[key] ?? (index === 0 || (!!term && visible.length <= 24)));
              const folder = large && open && members[0]?.change ? folderOf(members[0]) : '';
              const common =
                folder && members.every((file) => folderOf(file) === folder) ? folder : '';
              const Chevron = open ? ChevronDown : ChevronRight;
              return (
                <View key={key}>
                  {large ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={group.heading}
                      aria-expanded={open}
                      style={({ pressed }) => [
                        ui.divider,
                        styles.disclosure,
                        pressed && ui.pressed,
                      ]}
                      onPress={() => setExpanded({ ...expanded, [key]: !open })}
                    >
                      <Chevron size={15} color={colors.icon} />
                      <Text style={[ui.label, ui.fill]}>{group.heading}</Text>
                      <Text
                        style={[ui.detail, count === members.length && { color: colors.success }]}
                      >
                        {remaining || term
                          ? members.length + (members.length === 1 ? ' file' : ' files')
                          : count + ' / ' + members.length}
                      </Text>
                    </Pressable>
                  ) : (
                    <Text style={[ui.detail, styles.folder]}>{group.heading}</Text>
                  )}
                  {!!common && <Text style={[ui.detail, styles.groupPath]}>{common}</Text>}
                  {open && group.sources.map((file) => fileRow(file, common))}
                </View>
              );
            })}
          </ScrollView>
        </View>
      )}
      {selected && (
        <Diff
          key={selected.path}
          file={selected}
          settings={settings}
          reviewed={reviewed.includes(selected.path)}
          back={
            split || view.diffExpanded || view.reviewLine
              ? undefined
              : () => update({ file: undefined })
          }
          onReview={() => review(selected)}
          progress={large ? reviewed.length + ' of ' + files.length + ' reviewed' : undefined}
          next={
            next
              ? () => {
                  setExpanded({ ...expanded, [groupKey(next)]: true });
                  openFile(next);
                }
              : undefined
          }
          view={view}
          update={update}
        />
      )}
    </View>
  );
}

type Line = ChangedFile['lines'][number];

function Diff({
  file,
  settings,
  reviewed,
  back,
  onReview,
  progress,
  next,
  view,
  update,
}: {
  file: ChangedFile;
  settings: Preferences;
  reviewed: boolean;
  back?: () => void;
  onReview: () => void;
  progress?: string;
  next?: () => void;
  view: SessionView;
  update: UpdateView;
}) {
  const { colors, ui, styles } = useStyles();
  const [excerpt, setExcerpt] = useState<Line[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!file.excerpt) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function read(url: string) {
      const response = await fetch(url, { signal, cache: 'no-store' });
      if (!response.ok) throw new Error('Excerpt unavailable');
      const [before, after, patch]: [number, number, string] = await response.json();
      if (!signal.aborted) setExcerpt(diffLines(patch.split('\n'), before, after));
    }
    void read(file.excerpt).catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [file.excerpt, attempt]);
  const lines = excerpt ?? file.lines;
  const [voice, setVoice] = useState(false);
  const [explaining, setExplaining] = useState(false);
  const [context, setContext] = useState(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const reviewLine = view.reviewLine?.path === file.path ? view.reviewLine.line : undefined;
  const revealed = useRef<number | undefined>(undefined);
  const { notes = {}, noteDrafts = {} } = view;
  const draft = noteDrafts[file.path];
  const text = draft?.text ?? '';
  const keyFor = (row: Line) => file.path + '#' + (row.after ?? 'old' + row.before);
  const line = lines.find((row) => keyFor(row) === draft?.key);
  const edit = (key: string, value: string) =>
    update({ file: file.path, noteDrafts: { ...noteDrafts, [file.path]: { key, text: value } } });
  const closeEditor = () => update({ noteDrafts: { ...noteDrafts, [file.path]: undefined } });
  const fontSize = settings.codeSize;
  const size = { fontSize, lineHeight: fontSize + 7 };
  const first = lines.findIndex((row) => row.sign !== ' ');
  const hasHiddenNote = lines
    .slice(0, first - 1)
    .some(
      (row) =>
        notes[keyFor(row)] ||
        row === line ||
        (reviewLine !== undefined && row.after === reviewLine),
    );
  const start = context || hasHiddenNote ? 0 : Math.max(0, first - 1);
  const shown = lines.slice(start);
  const before = shown.filter((row) => row.before !== undefined);
  const after = shown.filter((row) => row.after !== undefined);
  const rows = shown.map((row) => {
    const key = keyFor(row);
    const note = notes[key];
    const added = row.sign === '+',
      removed = row.sign === '-';
    const color = added ? colors.inserted : removed ? colors.deleted : colors.text;
    const target = reviewLine !== undefined && row.after === reviewLine;
    return (
      <View
        key={key}
        onLayout={
          target
            ? (event) => {
                if (revealed.current === reviewLine) return;
                revealed.current = reviewLine;
                const y = event.nativeEvent.layout.y;
                requestAnimationFrame(() =>
                  scroll.current?.scrollTo({ y: Math.max(0, y - 54), animated: false }),
                );
              }
            : undefined
        }
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            (note ? 'Edit' : 'Add') +
            ' note on ' +
            (removed ? 'old' : 'new') +
            ' line ' +
            (row.after ?? row.before)
          }
          style={({ pressed }) => [
            styles.line,
            added && styles.added,
            removed && styles.removed,
            (pressed || row === line || target) && styles.current,
          ]}
          disabled={!!line}
          onPress={() => edit(key, note ?? '')}
        >
          {settings.numbers && (
            <Text style={[ui.code, styles.number, size]}>{row.after ?? row.before}</Text>
          )}
          <Text style={[ui.code, styles.sign, size, { color }]}>{row.sign}</Text>
          <Text style={[ui.code, size, { color }, settings.wrap && ui.fill]}>{row.code}</Text>
        </Pressable>
        {note && (
          <View style={[ui.row, styles.note]}>
            <MessageSquare size={14} color={colors.attention} />
            <Text style={[ui.body, ui.fill]}>{note}</Text>
          </View>
        )}
      </View>
    );
  });
  return (
    <View style={ui.fill}>
      {!view.diffExpanded && view.reviewLine?.path === file.path && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to review thread"
          style={[ui.row, styles.toolbar]}
          onPress={() => update({ tab: 'Git', reviewLine: undefined })}
        >
          <ChevronLeft size={17} color={colors.icon} />
          <Text style={ui.label}>
            PR #{view.git?.selected} · Review thread · Line {view.reviewLine.line}
          </Text>
        </Pressable>
      )}
      <View style={styles.toolbar}>
        {back && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to changed files"
            style={ui.iconButton}
            onPress={back}
          >
            <ChevronLeft color={colors.muted} size={20} />
          </Pressable>
        )}
        <Text
          style={[ui.fill, ui.label, styles.path]}
          numberOfLines={2}
          accessibilityLabel={file.path}
        >
          {progress ? file.path.slice(folderOf(file).length) : file.path}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={reviewed ? 'Mark file unreviewed' : 'Mark file reviewed'}
          style={styles.action}
          disabled={!lines.length}
          onPress={onReview}
        >
          <Check size={16} color={reviewed ? colors.success : colors.icon} />
          <Text style={[ui.label, { color: reviewed ? colors.success : colors.muted }]}>
            {reviewed ? 'Reviewed' : 'Mark reviewed'}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={view.diffExpanded ? 'Restore diff layout' : 'Expand diff'}
          onPress={() => update({ diffExpanded: !view.diffExpanded })}
          style={({ pressed }) => [ui.iconButton, pressed && ui.pressed]}
        >
          {view.diffExpanded ? (
            <Shrink size={17} color={colors.icon} />
          ) : (
            <Expand size={17} color={colors.icon} />
          )}
        </Pressable>
      </View>
      <ScrollView
        ref={scroll}
        contentContainerStyle={styles.diff}
        keyboardShouldPersistTaps="handled"
      >
        {file.change && !view.diffExpanded && (
          <View style={styles.explanation}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                explaining ? 'Hide change explanation' : 'Show change explanation'
              }
              aria-expanded={explaining}
              style={styles.disclosure}
              onPress={() => setExplaining(!explaining)}
            >
              {explaining ? (
                <ChevronDown size={16} color={colors.muted} />
              ) : (
                <ChevronRight size={16} color={colors.muted} />
              )}
              <Text style={ui.detail}>Why this changed</Text>
            </Pressable>
            {explaining && (
              <View style={styles.reason}>
                <Text style={ui.label}>{file.change.title}</Text>
                {!!progress && <Text style={ui.detail}>{file.path}</Text>}
                <Text style={ui.body}>{file.change.summary}</Text>
                {file.note && (
                  <Text style={ui.detail}>
                    <Text style={ui.label}>Agent · </Text>
                    {file.note}
                  </Text>
                )}
              </View>
            )}
          </View>
        )}
        {file.excerpt && (
          <View style={[ui.row, styles.hint]}>
            <Text style={[ui.detail, ui.fill]}>
              {failed
                ? 'Could not load excerpt'
                : excerpt
                  ? 'Sample excerpt · File totals'
                  : 'Loading excerpt…'}
            </Text>
            {failed ? (
              <Pressable
                accessibilityRole="button"
                style={styles.action}
                onPress={() => {
                  setFailed(false);
                  setAttempt(attempt + 1);
                }}
              >
                <Text style={ui.label}>Retry</Text>
              </Pressable>
            ) : (
              <Counts files={[file]} />
            )}
          </View>
        )}
        {!!lines.length && (
          <>
            <View style={styles.hunk}>
              <Text style={[ui.code, ui.fill, styles.range]}>
                @@ −{before[0]?.before ?? 0},{before.length} +{after[0]?.after ?? 0},{after.length}{' '}
                @@
              </Text>
              {first > 1 && !hasHiddenNote && (
                <Pressable
                  accessibilityRole="button"
                  style={styles.action}
                  onPress={() => setContext(!context)}
                >
                  <Text style={[ui.label, { color: colors.accent }]}>
                    {context ? 'Less context' : 'More context'}
                  </Text>
                </Pressable>
              )}
            </View>
            {settings.wrap ? (
              rows
            ) : (
              <ScrollView horizontal contentContainerStyle={styles.unwrapped}>
                <View style={{ flexGrow: 1 }}>{rows}</View>
              </ScrollView>
            )}
            <Text style={[ui.detail, styles.hint]}>Tap a line to leave a local note.</Text>
          </>
        )}
      </ScrollView>
      {progress && !line && !view.diffExpanded && (
        <View style={[ui.row, ui.divider, styles.reviewFooter]}>
          <Text style={[ui.detail, ui.fill]}>{progress}</Text>
          {next && (
            <Pressable
              accessibilityRole="button"
              onPress={next}
              accessibilityLabel="Next unreviewed"
              style={({ pressed }) => [styles.action, pressed && ui.pressed]}
            >
              <Text style={ui.label}>Next unreviewed</Text>
              <ChevronRight size={16} color={colors.icon} />
            </Pressable>
          )}
        </View>
      )}
      {line && (
        <View style={[ui.divider, styles.editor]}>
          <View style={ui.row}>
            <Text style={[ui.label, ui.fill]}>Line {line.after ?? line.before} · Local note</Text>
            <Pressable accessibilityRole="button" style={styles.action} onPress={closeEditor}>
              <Text style={ui.detail}>Cancel</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              style={styles.action}
              disabled={voice || (!text.trim() && !notes[keyFor(line)])}
              onPress={() => {
                update({ file: file.path, notes: { ...notes, [keyFor(line)]: text.trim() } });
                closeEditor();
              }}
            >
              <Text style={[ui.label, { color: colors.accent }]}>
                {!text.trim() && notes[keyFor(line)] ? 'Delete note' : 'Save note'}
              </Text>
            </Pressable>
          </View>
          <MessageInput
            voice={voice}
            setVoice={setVoice}
            autoFocus
            accessibilityLabel="Line note"
            value={text}
            onChangeText={(value) => edit(keyFor(line), value)}
            multiline
            style={[ui.body, styles.input]}
          />
        </View>
      )}
    </View>
  );
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    workspace: { flexDirection: 'row' },
    sidebar: {
      width: '42%',
      maxWidth: 420,
      flexGrow: 0,
      flexShrink: 0,
      borderRightColor: colors.line,
      borderRightWidth: 1,
    },
    summary: { padding: 12, paddingBottom: 6, gap: 5 },
    files: { paddingHorizontal: 12, paddingBottom: 16 },
    checkbox: {
      width: 15,
      height: 15,
      borderRadius: 4,
      borderColor: colors.muted,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checked: { backgroundColor: colors.sent, borderColor: colors.accent },
    search: {
      flexDirection: 'row',
      gap: 7,
      paddingLeft: 10,
      borderRadius: 7,
      backgroundColor: colors.raised,
      height: 36,
      alignItems: 'center',
    },
    stats: { fontSize: 12, fontVariant: ['tabular-nums'], fontWeight: '600' },
    progress: { height: 3, marginVertical: 6, backgroundColor: colors.raised, borderRadius: 6 },
    done: { height: 3, borderRadius: 6, backgroundColor: colors.success },
    groupPath: { marginLeft: 20, marginBottom: 4 },
    reviewFooter: { paddingLeft: 12, minHeight: 44 },
    folder: { marginTop: 8, marginBottom: 4, paddingLeft: 6 },
    fileRow: { flexDirection: 'row', alignItems: 'center', borderRadius: 6 },
    name: { minWidth: 0 },
    tests: { marginLeft: 15, paddingLeft: 5, borderLeftWidth: 1, borderLeftColor: colors.line },
    explanation: { paddingHorizontal: 10 },
    disclosure: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 44 },
    reason: { gap: 7, paddingBottom: 12 },
    file: {
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      minHeight: 44,
      padding: 8,
    },
    current: { backgroundColor: colors.sent },
    toolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 46,
      backgroundColor: colors.panel,
    },
    path: { paddingLeft: 8, minWidth: 0 },
    action: {
      flexDirection: 'row',
      gap: 5,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 44,
      minWidth: 44,
      paddingHorizontal: 9,
    },
    diff: { paddingBottom: 24 },
    unwrapped: { flexGrow: 1 },
    hunk: {
      backgroundColor: colors.sent,
      paddingLeft: 12,
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 36,
    },
    range: { fontSize: 11, color: colors.range },
    line: { flexDirection: 'row', paddingVertical: 3, paddingRight: 10, alignItems: 'flex-start' },
    added: { backgroundColor: colors.added },
    removed: { backgroundColor: colors.removed },
    sign: { width: 20, textAlign: 'center' },
    number: { textAlign: 'right', color: colors.muted, minWidth: 31, paddingRight: 4 },
    hint: { margin: 12 },
    note: { padding: 10, backgroundColor: colors.prompt },
    editor: { paddingHorizontal: 10, paddingBottom: 10 },
    input: {
      minHeight: 44,
      maxHeight: 110,
      backgroundColor: colors.raised,
      borderRadius: 10,
      padding: 10,
    },
  }),
);
