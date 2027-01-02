import type { PaneSplit } from './pane-layout';
import { useState, type RefObject } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Search from 'lucide-react-native/icons/search';
import X from 'lucide-react-native/icons/x';
import History from 'lucide-react-native/icons/history';
import { DecisionReview, type DecisionPart } from './decision-review';
import type { Decision, Library, Section } from './project-library';
import type { ProjectView } from './project-detail';
import type { SampleSession } from './sessions';
import { createStyles } from './theme';

export type ReadingState = {
  selection?: string;
  revision?: number;
  part?: DecisionPart;
  designSearch?: string;
  decisionSearch?: string;
};
type ReaderProps = {
  project: ProjectView;
  update: (project: ProjectView) => void;
  library: Library;
  save: (library: Library) => void;
  width: number;
  panes?: PaneSplit;
};
type Context = Pick<ReaderProps, 'project' | 'update' | 'library'>;
export function openItem({ project, update }: Context, page: 'Design' | 'Decisions', id: string) {
  update({
    ...project,
    page,
    selection: id,
    side: undefined,
    activity: undefined,
    navigationHidden: false,
    revision: undefined,
    part: undefined,
  });
}

export function DecisionLink({
  decision,
  onPress,
  review = false,
}: {
  decision: Decision;
  onPress: () => void;
  review?: boolean;
}) {
  const { colors, ui, styles } = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={(review ? 'Review decision ' : 'Open linked decision ') + decision.id}
      onPress={onPress}
      style={({ pressed }) => [styles.link, pressed && ui.pressed]}
    >
      <View style={[ui.fill, styles.linkBody]}>
        <Text style={ui.label}>{decision.title}</Text>
        <Text style={ui.detail}>
          {decision.id} · Revision {decision.revisions.length} · {decision.author}
          {!review ? ' · ' + decision.status : ''}
        </Text>
      </View>
      <ChevronRight size={16} color={colors.icon} />
    </Pressable>
  );
}

function SectionReader({
  section,
  openDecision,
}: {
  section: Section;
  openDecision: (id: string) => void;
}) {
  const { colors, ui, styles } = useStyles();
  const [history, setHistory] = useState(false);
  const [expanded, setExpanded] = useState<number>();
  const [full, setFull] = useState(true);
  const current = section.versions.at(-1)!;
  return (
    <ScrollView contentContainerStyle={ui.page}>
      <Text style={ui.detail}>
        {section.shared ? 'Project-wide' : 'Section'} · v{section.versions.length}
      </Text>
      <Text accessibilityRole="header" style={styles.heading}>
        {section.title}
      </Text>
      <Text selectable numberOfLines={full ? undefined : 3} style={ui.body}>
        {current.body}
      </Text>
      {full && current.notes && (
        <View style={styles.notes}>
          <Text style={ui.label}>Supporting notes and examples</Text>
          <Text selectable style={ui.body}>
            {current.notes}
          </Text>
        </View>
      )}
      {(current.notes || current.body.length > 150) && (
        <Pressable
          accessibilityRole="button"
          aria-expanded={full}
          style={styles.inline}
          onPress={() => setFull(!full)}
        >
          <Text style={styles.blue}>{full ? 'Show less' : 'Show more'}</Text>
        </Pressable>
      )}
      <Text style={ui.detail}>
        {current.author} · {current.date} · {current.reason}
      </Text>
      {current.decision && (
        <Pressable
          accessibilityRole="button"
          style={styles.inline}
          onPress={() => openDecision(current.decision!)}
        >
          <Text style={styles.blue}>Decision {current.decision}</Text>
          <ChevronRight color={colors.accent} size={15} />
        </Pressable>
      )}
      {section.versions.length > 1 && (
        <>
          <Pressable
            accessibilityRole="button"
            aria-expanded={history}
            onPress={() => setHistory(!history)}
            style={[styles.inline, ui.divider]}
          >
            <History size={16} color={colors.icon} />
            <Text style={[ui.fill, ui.label]}>Revision history</Text>
            {history ? (
              <ChevronDown size={16} color={colors.icon} />
            ) : (
              <ChevronRight size={16} color={colors.icon} />
            )}
          </Pressable>
          {history &&
            section.versions
              .slice(0, -1)
              .reverse()
              .map((v, index) => {
                const number = section.versions.length - index - 1;
                return (
                  <View style={styles.notes} key={number}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={'Read version ' + number}
                      aria-expanded={expanded === number}
                      style={styles.inline}
                      onPress={() => setExpanded(expanded === number ? undefined : number)}
                    >
                      <Text style={[ui.fill, ui.label]}>
                        v{number} · {v.reason}
                      </Text>
                      <ChevronDown size={14} color={colors.icon} />
                    </Pressable>
                    {expanded === number && (
                      <>
                        <Text style={ui.detail}>
                          {v.author} · {v.date}
                        </Text>
                        <Text selectable style={ui.body}>
                          {v.body}
                        </Text>
                        {v.notes && <Text style={ui.body}>{v.notes}</Text>}
                      </>
                    )}
                  </View>
                );
              })}
        </>
      )}
    </ScrollView>
  );
}

function rowsFor({ project, library }: Context) {
  const design = project.page === 'Design';
  const term = ((design ? project.designSearch : project.decisionSearch) ?? '')
    .trim()
    .toLowerCase();
  const rows = design
    ? library.sections.map((section) => ({
        id: section.title,
        title: section.title,
        group: section.shared ? 'Project-wide' : 'Sections',
        detail: 'v' + section.versions.length,
      }))
    : library.decisions.map((d) => ({
        id: d.id,
        title: d.title,
        group: d.status,
        detail: d.id + ' · Revision ' + d.revisions.length + ' · ' + d.author,
      }));
  return rows.filter((row) =>
    [row.title, row.detail, row.group].join(' ').toLowerCase().includes(term),
  );
}

export function ProjectIndex(props: Context & { split: boolean }) {
  const { colors, ui, styles } = useStyles();
  const { project, update, split } = props;
  const { selection, side } = project;
  const design = project.page === 'Design';
  const groups = design ? ['Project-wide', 'Sections'] : ['Pending', 'Accepted', 'Rejected'];
  const label = design ? 'design sections' : 'decisions';
  const search = design ? project.designSearch : project.decisionSearch;
  function filter(value: string) {
    update({
      ...project,
      selection: undefined,
      revision: undefined,
      part: undefined,
      [design ? 'designSearch' : 'decisionSearch']: value,
    });
  }
  const rows = rowsFor(props);
  const current = selection ?? (split || side ? rows[0]?.id : undefined);
  const select = (id: string) =>
    update({ ...project, selection: id, revision: undefined, part: undefined });
  return (
    <View style={ui.fill}>
      <View style={styles.search}>
        <Search color={colors.icon} size={15} />
        <TextInput
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={'Search ' + label}
          value={search ?? ''}
          onChangeText={filter}
          placeholder={'Search ' + label}
          placeholderTextColor={colors.muted}
          style={[ui.fill, styles.field]}
        />
        {!!search && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear search"
            style={ui.iconButton}
            onPress={() => filter('')}
          >
            <X size={15} color={colors.icon} />
          </Pressable>
        )}
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        {!rows.length && (
          <Text style={[ui.detail, styles.empty]}>
            {search ? 'No matches.' : 'No ' + label + ' yet.'}
          </Text>
        )}
        {groups.map((name) => {
          const members = rows.filter((row) => row.group === name);
          if (!members.length) return null;
          const color =
            name === 'Pending'
              ? colors.attention
              : name === 'Accepted'
                ? colors.success
                : name === 'Rejected'
                  ? colors.danger
                  : colors.muted;
          return (
            <View key={name}>
              <View style={styles.group}>
                <Text style={[ui.label, { color }]}>{name}</Text>
                <Text style={ui.detail}>{members.length}</Text>
              </View>
              {members.map((row) => (
                <Pressable
                  key={row.id}
                  accessibilityRole="button"
                  accessibilityLabel={(design ? 'Open section ' : 'Open decision ') + row.id}
                  accessibilityState={{ selected: current === row.id }}
                  onPress={() => select(row.id)}
                  style={({ pressed }) => [
                    styles.row,
                    current === row.id && styles.selected,
                    pressed && ui.pressed,
                  ]}
                >
                  <View style={[ui.fill, styles.linkBody]}>
                    <Text style={ui.label}>{row.title}</Text>
                    {!design && <Text style={ui.detail}>{row.detail}</Text>}
                  </View>
                  {design && <Text style={ui.detail}>{row.detail}</Text>}
                  {!split && <ChevronRight color={colors.icon} size={15} />}
                </Pressable>
              ))}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

export function ProjectReader(
  props: ReaderProps & {
    cancelConfirmation: RefObject<(() => boolean) | null>;
    openPanel?: (panel: 'References' | 'Impact') => void;
    rightIndex: boolean;
  },
) {
  const { colors, ui, styles } = useStyles();
  const { project, update, library, save, width, panes } = props;
  const { page, selection, side } = project;
  const design = page === 'Design';
  const split = !props.rightIndex && (!!panes || width >= 610);
  const label = design ? 'design sections' : 'decisions';
  const current =
    selection ??
    (split || (side && !props.openPanel) || props.rightIndex ? rowsFor(props)[0]?.id : undefined);
  const section = design ? library.sections.find((s) => s.title === current) : undefined;
  const decision = !design ? library.decisions.find((d) => d.id === current) : undefined;
  const related = design ? 'References' : 'Impact';
  return (
    <View style={[styles.workspace, ui.fill, { gap: panes?.gap }]}>
      {!props.rightIndex && (split || !current) && (
        <View
          style={
            split ? [styles.index, panes && { width: panes.width, maxWidth: panes.width }] : ui.fill
          }
        >
          <ProjectIndex {...props} split={split} />
        </View>
      )}
      {props.rightIndex && !current && (
        <Text style={[ui.detail, styles.empty]}>No matching {label}.</Text>
      )}
      {current && (
        <View style={ui.fill}>
          {!split && !props.rightIndex && (
            <View style={styles.navigation}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={'Back to ' + label}
                onPress={() =>
                  update({
                    ...project,
                    selection: undefined,
                    part: undefined,
                    revision: undefined,
                    side: undefined,
                  })
                }
                style={styles.inline}
              >
                <ChevronLeft size={17} color={colors.icon} />
                <Text style={ui.label}>{design ? 'Sections' : 'Decisions'}</Text>
              </Pressable>
              {props.openPanel && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={related}
                  style={styles.inline}
                  onPress={() => props.openPanel?.(related)}
                >
                  <Text style={ui.detail}>{related}</Text>
                </Pressable>
              )}
            </View>
          )}
          {section && (
            <SectionReader
              key={section.title}
              section={section}
              openDecision={(id) => openItem(props, 'Decisions', id)}
            />
          )}
          {decision && (
            <DecisionReview
              key={decision.id}
              cancelConfirmation={props.cancelConfirmation}
              library={library}
              save={save}
              decision={decision}
              revision={project.revision ?? decision.revisions.length}
              part={project.part ?? 'Proposal'}
              selectRevision={(revision) =>
                update({ ...project, selection: decision.id, revision })
              }
              selectPart={(part) => update({ ...project, selection: decision.id, part })}
              openSection={(title) => openItem(props, 'Design', title)}
            />
          )}
        </View>
      )}
    </View>
  );
}

export function ReviewPanel(
  props: Context & {
    references: boolean;
    sessions: SampleSession[];
    openSession: (s: SampleSession) => void;
  },
) {
  const { colors, ui, styles } = useStyles();
  const { project, library, sessions, openSession } = props;
  const id = project.selection ?? rowsFor(props)[0]?.id;
  const { references } = props;
  const section = library.sections.find((s) => s.title === id);
  const decision = library.decisions.find((d) => d.id === id);
  const revision = decision?.revisions[(project.revision ?? decision.revisions.length) - 1];
  if (!id) return <Text style={ui.detail}>No selection.</Text>;
  const linked = sessions.filter((s) =>
    references
      ? section?.shared || section?.sessions.includes(s.exampleId ?? s.id)
      : revision?.sessions.includes(s.exampleId ?? s.id),
  );
  const decisions = library.decisions.filter((d) =>
    references
      ? d.revisions.at(-1)?.edits.some((e) => e.section === id)
      : decision?.related.includes(d.id),
  );
  return (
    <>
      <Text style={ui.detail}>
        {references
          ? section?.title
          : decision &&
            'Decision ' +
              decision.id +
              ' · Revision ' +
              (project.revision ?? decision.revisions.length)}
      </Text>
      <Text style={ui.section}>{references ? 'Used by' : 'Affected sessions'}</Text>
      {!linked.length && <Text style={ui.detail}>No linked sessions.</Text>}
      {linked.map((s) => (
        <Pressable
          key={s.id}
          accessibilityRole="button"
          accessibilityLabel={
            (references ? 'Open linked step ' : 'Open affected session ') + s.title
          }
          onPress={() => openSession(s)}
          style={[styles.inline, ui.divider]}
        >
          <View style={[ui.fill, styles.linkBody]}>
            <Text style={ui.label}>{s.title}</Text>
            <Text style={ui.detail}>
              {s.destination.name} · {s.agent}
            </Text>
          </View>
          <ChevronRight size={16} color={colors.icon} />
        </Pressable>
      ))}
      <Text style={ui.section}>{references ? 'Decisions' : 'Related decisions'}</Text>
      {decisions.length ? (
        decisions.map((d) => (
          <DecisionLink
            key={d.id}
            decision={d}
            onPress={() => openItem(props, 'Decisions', d.id)}
          />
        ))
      ) : (
        <Text style={ui.detail}>No related decisions.</Text>
      )}
    </>
  );
}
const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    workspace: { flexDirection: 'row' },
    index: { width: '38%', maxWidth: 340, borderRightColor: colors.line, borderRightWidth: 1 },
    search: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      paddingLeft: 11,
      margin: 10,
      backgroundColor: colors.raised,
      borderRadius: 10,
    },
    field: { color: colors.text, fontSize: 13, minHeight: 44 },
    group: {
      flexDirection: 'row',
      gap: 8,
      alignItems: 'center',
      paddingHorizontal: 14,
      paddingVertical: 9,
      backgroundColor: colors.panel,
    },
    empty: { padding: 14 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 50,
      gap: 8,
      padding: 13,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    selected: { backgroundColor: colors.sent },
    heading: { fontSize: 19, lineHeight: 24, fontWeight: '600', color: colors.text },
    notes: {
      borderLeftWidth: 2,
      borderLeftColor: colors.faint,
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 8,
      backgroundColor: colors.panel,
    },
    navigation: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    inline: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
    blue: { color: colors.accent, fontWeight: '500', fontSize: 13 },
    link: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    linkBody: { gap: 5 },
  }),
);
