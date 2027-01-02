import { useEffect, useRef, useState } from 'react';
import { BackHandler, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import List from 'lucide-react-native/icons/list';
import PanelRight from 'lucide-react-native/icons/panel-right';
import X from 'lucide-react-native/icons/x';
import { ControlIcon, ProjectMark } from './control-icon';
import { KeyboardScreen } from './keyboard-screen';
import { Plan, type ArchivedStep } from './project-plan';
import type { SampleSession } from './sessions';
import {
  DecisionLink,
  openItem,
  ProjectIndex,
  ProjectReader,
  ReviewPanel,
  type ReadingState,
} from './project-reader';
import type { Library } from './project-library';
import type { ActivityPlacement, PaneSplit } from './pane-layout';
import { RepositoryPanel } from './repository-panel';
import type { SessionView, RepositoryView } from './session-work';
import { MoreButton, moreButtonWidth, panelTabs, ViewMenu } from './view-menu';
import { Drawer } from './phone-drawer';
import { ActivityToolbar, LinkRow, OverviewPage, TabBar } from './view-controls';
import { createStyles } from './theme';

const tabs = ['Overview', 'Design', 'Decisions'] as const;
const wideTabs = [...tabs, 'Activity'] as const;
const phoneTabs = ['Overview', 'Decisions', 'Activity'] as const;
const drawerTabs = ['Activity', 'Artifacts', 'Plan', 'Repositories'] as const;
const minPanelTabWidth = 80;
const shared = ['Repositories', 'Artifacts', 'Activity'] as const;
const panels = {
  Overview: shared,
  Design: ['References', 'Plan', ...shared],
  Decisions: ['Impact', 'Plan', ...shared],
} as const;
type Page = (typeof tabs)[number];
type Side = (typeof panels)[Page][number];
export type ProjectView = ReadingState & {
  fromActivity?: string;
  name: string;
  page: Page;
  side?: Side;
  activity?: Side;
  navigationHidden?: boolean;
  repositories?: RepositoryView;
  collapsed?: string[];
};
type Props = {
  activityTab: boolean;
  placement?: ActivityPlacement;
  fontScale: number;
  rightIndex: boolean;
  backToActivity?: () => void;
  project: ProjectView;
  library: Library;
  save: (library: Library) => void;
  sessions: SampleSession[];
  history: ArchivedStep[];
  width: number;
  split?: PaneSplit;
  navigation: 'back' | 'showSidebar' | 'hideSidebar';
  navigate: () => void;
  update: (view: ProjectView) => void;
  startSession: (session: Omit<SampleSession, 'id'>) => void;
  openSession: (session: SampleSession, view?: SessionView) => void;
};

export function ProjectDetail(props: Props) {
  const { colors, ui, styles } = useStyles();
  const { project, sessions, update, openSession, navigation, navigate, width, split } = props;
  const { page, name } = project;
  const { rightIndex, placement, activityTab } = props;
  const { activity } = project;
  const side = project.side ?? (rightIndex && !project.navigationHidden ? 'Navigation' : undefined);
  const docked = !!side && (!!split || width >= 640);
  const wide = navigation !== 'back';
  const drawer = activity ?? (!wide && !activityTab ? project.side : undefined);
  const modal = !!drawer && (!wide || placement?.mode === 'drawer');
  const inline = wide && !!side && !docked && !activity;
  const [menu, setMenu] = useState<'project' | 'panel' | 'drawer'>();
  const cancelConfirmation = useRef<(() => boolean) | null>(null);
  const more = menu === 'project';
  const { library } = props;
  const pending = library.decisions.filter((d) => d.status === 'Pending');
  const questions = sessions.filter((session) => session.state === 'needs_you');
  const attention = pending.length + questions.length;
  const panelWidth = split?.width ?? Math.min(340, width * 0.46);
  const wideSides: Side[] = (
    page === 'Overview' && side === 'Plan' ? ([...shared, 'Plan'] as const) : panels[page]
  ).filter((name) => !activityTab || name !== 'Activity');
  const tabCount = wideSides.length + Number(rightIndex);
  const visibleCount =
    docked && tabCount * minPanelTabWidth * props.fontScale > panelWidth
      ? Math.max(
          1,
          Math.floor((panelWidth - moreButtonWidth) / (minPanelTabWidth * props.fontScale)),
        )
      : tabCount;
  const dockTabs = panelTabs(
    wideSides,
    Math.max(1, visibleCount - Number(rightIndex)),
    project.side,
  );
  const context: Side[] =
    page === 'Design' ? ['References'] : page === 'Decisions' ? ['Impact'] : [];
  const narrowDrawer = placement
    ? (placement.width - (placement.togglePin ? 44 : 0)) / props.fontScale <
      (context.length ? 380 : 336)
    : width < (context.length ? 370 : 320);
  const activityTabs = panelTabs([...drawerTabs, ...context], narrowDrawer ? 3 : 4, drawer);
  const contentWidth = docked ? (split ? width / 2 : width - panelWidth) : width;
  const indexSplit = docked ? undefined : split;
  const sources = sessions.filter((s) => s.attachment || s.links?.length || s.documents?.length);
  const visible = navigation === 'hideSidebar';
  if (
    (wide && more) ||
    (menu === 'panel' && !dockTabs.overflow.length) ||
    (menu === 'drawer' && !activityTabs.overflow.length)
  )
    setMenu(undefined);
  const closePanel = () => {
    setMenu(undefined);
    update(
      activity
        ? { ...project, activity: undefined }
        : { ...project, side: undefined, navigationHidden: rightIndex },
    );
  };
  const showActivity = (next: Side) => {
    setMenu(undefined);
    update(activityTab ? { ...project, activity: next } : { ...project, side: next });
  };
  const showPanel = (next: Side | 'Navigation') => {
    setMenu(undefined);
    update({ ...project, side: next === 'Navigation' ? undefined : next, navigationHidden: false });
  };
  const select = (next: Page) => {
    setMenu(undefined);
    if (next === page) {
      if (inline) closePanel();
      return;
    }
    const available: readonly Side[] = panels[next];
    const keep = project.side && available.includes(project.side);
    const fallback = activityTab ? undefined : panels[next][0];
    update({
      ...project,
      page: next,
      selection: undefined,
      revision: undefined,
      part: undefined,
      activity:
        activity && (activity === 'References' || activity === 'Impact') ? 'Activity' : activity,
      side: docked ? (keep ? project.side : fallback) : undefined,
      navigationHidden: false,
    });
  };
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (menu) setMenu(undefined);
      else if (drawer) closePanel();
      else if (cancelConfirmation.current?.()) return true;
      else if (wide && side) closePanel();
      else if (props.backToActivity) props.backToActivity();
      else if (project.selection && contentWidth < 610)
        update({ ...project, selection: undefined, revision: undefined, part: undefined });
      else if (!visible) navigate();
      else return false;
      return true;
    });
    return () => listener.remove();
  });
  const plan = <Plan {...props} />;
  const decisionLinks = pending.map((decision) => (
    <DecisionLink
      review
      key={decision.id}
      decision={decision}
      onPress={() => {
        if (page === 'Decisions' && project.selection === decision.id) closePanel();
        else openItem(props, 'Decisions', decision.id);
      }}
    />
  ));
  function sideBody(side: Side) {
    switch (side) {
      case 'Plan':
        return plan;
      case 'References':
      case 'Impact':
        return <ReviewPanel {...props} references={side === 'References'} />;
      case 'Activity':
        return (
          <>
            {attention > 0 && (
              <View>
                <Text style={[ui.label, { color: colors.attention }]}>Needs you · {attention}</Text>
                {questions.map((session) => (
                  <LinkRow
                    key={session.id}
                    title={session.title}
                    subtitle={session.message}
                    onPress={() => openSession(session, { tab: 'Chat', panel: undefined })}
                  />
                ))}
                {decisionLinks}
              </View>
            )}
            <View>
              <Text style={ui.label}>Recent activity</Text>
              {sessions.length === 0 && <Text style={ui.detail}>No activity yet.</Text>}
              {sessions.map((s) => (
                <LinkRow
                  key={s.id}
                  title={s.title}
                  subtitle={
                    s.agent +
                    ' · ' +
                    s.updated +
                    ' · ' +
                    (s.replies?.at(-1) ?? s.updates?.at(-1) ?? s.message)
                  }
                  onPress={() => openSession(s)}
                />
              ))}
            </View>
          </>
        );
      case 'Artifacts':
        return sources.length ? (
          sources.map((s) => (
            <LinkRow
              key={s.id}
              title={s.title}
              subtitle={[
                s.attachment?.name,
                ...(s.documents ?? []).map((d) => d.name),
                ...(s.links ?? []).map((l) => l.title),
              ]
                .filter(Boolean)
                .join(' · ')}
              onPress={() => openSession(s, { panel: 'Artifacts' })}
            />
          ))
        ) : (
          <Text style={ui.detail}>No artifacts yet.</Text>
        );
    }
  }
  function renderPanel(selected: Side | 'Navigation', inDrawer: boolean) {
    const showIndex = rightIndex && !inDrawer;
    const panelMore = menu === (inDrawer ? 'drawer' : 'panel');
    const { visible: toolsInRow, overflow: extra } = inDrawer ? activityTabs : dockTabs;
    const items = inDrawer
      ? toolsInRow.map((item) => (item === 'Activity' ? ('Feed' as const) : item))
      : showIndex
        ? (['Navigation', ...toolsInRow] as const)
        : toolsInRow;
    const choose = (next: Side | 'Navigation') =>
      inDrawer && next !== 'Navigation' ? showActivity(next) : showPanel(next);
    const tools = (
      <>
        <View style={ui.fill}>
          <TabBar<Side | 'Feed' | 'Navigation'>
            compact
            items={items}
            iconTab={
              showIndex
                ? {
                    item: 'Navigation',
                    icon: (
                      <List size={18} color={side === 'Navigation' ? colors.text : colors.muted} />
                    ),
                  }
                : undefined
            }
            value={inDrawer && selected === 'Activity' ? 'Feed' : selected}
            onSelect={(next) => choose(next === 'Feed' ? 'Activity' : next)}
          />
        </View>
        {extra.length > 0 && (
          <MoreButton
            label="More panel views"
            expanded={panelMore}
            onPress={() => setMenu(panelMore ? undefined : inDrawer ? 'drawer' : 'panel')}
          />
        )}
      </>
    );
    return (
      <View style={!inDrawer && split?.covered ? styles.hidden : ui.fill}>
        {!inDrawer ? (
          <View style={styles.workspace}>{tools}</View>
        ) : (
          <ActivityToolbar close={closePanel} placement={placement}>
            {tools}
          </ActivityToolbar>
        )}
        <View style={ui.fill}>
          <View style={ui.fill} aria-hidden={panelMore}>
            {selected === 'Navigation' ? (
              <ProjectIndex {...props} split />
            ) : selected === 'Repositories' ? (
              <RepositoryPanel
                sessions={sessions}
                history={props.history}
                selection={project.repositories}
                update={(repositories) => update({ ...project, repositories })}
                open={(s, git) =>
                  openSession(s, git ? { tab: 'Git', panel: undefined, git } : undefined)
                }
              />
            ) : (
              <ScrollView key={selected} contentContainerStyle={ui.page}>
                {sideBody(selected)}
              </ScrollView>
            )}
          </View>
          {panelMore && extra.length > 0 && (
            <ViewMenu items={extra} dismiss={() => setMenu(undefined)} onSelect={choose} />
          )}
        </View>
      </View>
    );
  }
  const panel = side && renderPanel(side, false);
  return (
    <KeyboardScreen style={ui.fill}>
      <View aria-hidden={modal} style={[ui.fill, placement?.contentStyle]}>
        <View style={[ui.row, styles.header, visible && { paddingLeft: 14 }]}>
          {!visible && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                wide
                  ? 'Show sidebar'
                  : props.backToActivity
                    ? 'Back to activity'
                    : 'Back to projects'
              }
              style={ui.iconButton}
              onPress={wide ? navigate : (props.backToActivity ?? navigate)}
            >
              {wide ? (
                <ControlIcon name="sidebar" active={visible} />
              ) : (
                <ChevronLeft size={25} color={colors.accent} />
              )}
            </Pressable>
          )}
          {wide && props.backToActivity && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to activity"
              style={ui.iconButton}
              onPress={props.backToActivity}
            >
              <ChevronLeft size={22} color={colors.accent} />
            </Pressable>
          )}
          <View
            style={[
              ui.fill,
              ui.row,
              styles.project,
              !!split?.gap && { maxWidth: split.width - 116, marginRight: 'auto' },
            ]}
          >
            <ProjectMark />
            <View style={ui.fill}>
              <Text style={ui.title}>{name}</Text>
              <Text style={ui.detail}>
                Project · {sessions.length} {sessions.length === 1 ? 'session' : 'sessions'} ·
                Preview
              </Text>
            </View>
          </View>
          {wide && !activity && (side || !activityTab || page !== 'Overview') && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={side ? 'Close project panel' : 'Open project panel'}
              aria-expanded={!!side}
              style={side || page === 'Overview' ? ui.iconButton : styles.panelButton}
              onPress={() =>
                side ? closePanel() : showPanel(rightIndex ? 'Navigation' : panels[page][0])
              }
            >
              {side ? (
                <X size={18} color={colors.icon} />
              ) : (
                <>
                  {page !== 'Overview' && (
                    <Text style={ui.detail}>{rightIndex ? 'Navigation' : panels[page][0]}</Text>
                  )}
                  <PanelRight size={18} color={colors.icon} />
                </>
              )}
            </Pressable>
          )}
        </View>
        <View style={[ui.fill, styles.workspace, docked && { gap: split?.gap }]}>
          <View style={ui.fill}>
            <View
              style={[styles.workspace, indexSplit?.gap ? { width: indexSplit.width } : undefined]}
            >
              <View style={ui.fill}>
                <TabBar<Page | 'Activity'>
                  compact={wide && activityTab && contentWidth < 410}
                  items={!wide ? phoneTabs : activityTab ? wideTabs : tabs}
                  value={inline || (!wide && page === 'Design') ? undefined : page}
                  indicator={
                    (!wide || activityTab) && !activity && attention > 0
                      ? { item: 'Activity', content: <View style={styles.dot} /> }
                      : undefined
                  }
                  onSelect={(next) => (next === 'Activity' ? showActivity(next) : select(next))}
                />
              </View>
              {!wide && (
                <MoreButton
                  label="More project views"
                  expanded={more}
                  active={page === 'Design'}
                  onPress={() => setMenu(more ? undefined : 'project')}
                />
              )}
            </View>
            <View style={ui.fill}>
              <View style={ui.fill} aria-hidden={more}>
                {inline ? (
                  panel
                ) : page === 'Overview' ? (
                  <OverviewPage
                    hinge={indexSplit?.gap}
                    summary={
                      <>
                        <Text style={ui.section}>Summary</Text>
                        <Text style={ui.body}>{library.summary}</Text>
                        {pending.length > 0 && (
                          <View>
                            <Text style={[ui.section, { color: colors.attention }]}>
                              Waiting for review · {pending.length}
                            </Text>
                            {decisionLinks}
                          </View>
                        )}
                      </>
                    }
                  >
                    <Text style={ui.section}>Plan</Text>
                    {plan}
                  </OverviewPage>
                ) : (
                  <ProjectReader
                    {...props}
                    cancelConfirmation={cancelConfirmation}
                    panes={indexSplit}
                    width={contentWidth}
                    openPanel={wide ? undefined : showActivity}
                  />
                )}
              </View>
              {more && !wide && (
                <ViewMenu
                  items={['Design'] as const}
                  selected={page}
                  dismiss={() => setMenu(undefined)}
                  onSelect={select}
                />
              )}
            </View>
          </View>
          {docked && <View style={[styles.dock, { width: panelWidth }]}>{panel}</View>}
        </View>
      </View>
      {drawer && (
        <Drawer
          edge="right"
          placement={placement}
          close={menu === 'drawer' ? () => setMenu(undefined) : closePanel}
        >
          {renderPanel(drawer, true)}
        </Drawer>
      )}
    </KeyboardScreen>
  );
}
const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    header: {
      minHeight: 54,
      borderBottomWidth: 1,
      borderColor: colors.line,
      paddingHorizontal: 4,
      gap: 3,
    },
    project: { gap: 8 },
    dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.attention },
    panelButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 44,
      paddingHorizontal: 12,
    },
    workspace: { flexDirection: 'row' },
    dock: { borderLeftWidth: 1, borderColor: colors.line },
    hidden: { display: 'none' },
  }),
);
