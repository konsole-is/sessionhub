import type { ThemeSettings } from '@sessionhub/protocol/themes';
import {
  Fragment,
  type ComponentType,
  type PropsWithChildren,
  useCallback,
  useRef,
  useState,
  type ComponentRef,
} from 'react';
import {
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import Plus from 'lucide-react-native/icons/plus';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import { sampleLibrary, type Library } from './project-library';
import { ProjectDetail, type ProjectView } from './project-detail';
import { archivedSteps, type ArchivedStep } from './project-plan';
import { ClearSessions, type ArchiveRequest } from './clear-sessions';
import { NewSession } from './new-session';
import Bell from 'lucide-react-native/icons/bell';
import { ControlIcon, ProjectIcon } from './control-icon';
import House from 'lucide-react-native/icons/house';
import Search from 'lucide-react-native/icons/search';
import Settings from 'lucide-react-native/icons/settings';
import X from 'lucide-react-native/icons/x';
import {
  appName,
  mark,
  samples,
  sessionGroup,
  stopDone,
  withReply,
  type Choice,
  type SampleSession,
} from './sessions';
import { paneLayout, previewHingeWidth, workspaceLayout } from './pane-layout';
import { Drawer } from './phone-drawer';
import { SessionList } from './session-list';
import type { GitState } from './git-items';
import { openReview, reviewAlerts } from './review-threads';
import { ReviewAlerts } from './review-conversation';
import { SessionDetail } from './session-detail';
import { DocumentReader } from './document-reader';
import type { Panel, SessionTab, SessionView } from './session-work';
import { initialSettings, SettingsView } from './view-controls';
import { createStyles, useMobileTheme, ThemeContext, type MobileTheme } from './theme';
import { ThemeArea } from './theme-area';

const tabs = [
  { name: 'Home', Icon: House },
  { name: 'Projects', Icon: ProjectIcon },
  { name: 'Alerts', Icon: Bell },
] as const;
type Tab = (typeof tabs)[number]['name'];
type Props = {
  desktopTheme?: ThemeSettings;
  initialSettingsOpen?: boolean;
  initialSidebarHidden?: boolean;
  Frame?: ComponentType<PropsWithChildren>;
  activityTab?: boolean;
  phoneDrawers?: boolean;
  projectNavigation?: boolean;
  hingeWidth?: number;
  initialSessions?: SampleSession[];
  initialTab?: Tab;
  initialNew?: boolean;
  initialProject?: string;
  initialProjectPage?: ProjectView['page'];
  initialPanel?: Panel;
  initialView?: SessionTab;
  initialReview?: boolean;
};

function withoutSessions<T>(values: Record<string, T>, ids: Set<string>) {
  const remaining = { ...values };
  for (const id of ids) delete remaining[id];
  return remaining;
}

function searchKey(value: string) {
  return value.toLowerCase().replace(/\s+/g, '');
}

export function Preview(props: Props) {
  return <SessionWorkspace {...props} />;
}

export function SessionWorkspace({
  width,
  fontScale,
  desktopTheme,
  Frame = Fragment,
  ...props
}: Props & { width?: number; fontScale?: number }) {
  const [measured, setMeasured] = useState(0);
  const dimensions = useWindowDimensions();
  const theme = useMobileTheme(desktopTheme);
  return (
    <ThemeContext.Provider value={theme.appearance}>
      <ThemeArea place="base">
        <Frame>
          <View
            style={{ flex: 1 }}
            onLayout={(event) => setMeasured(event.nativeEvent.layout.width)}
          >
            <Workspace
              {...props}
              theme={theme}
              width={width ?? measured}
              fontScale={fontScale ?? dimensions.fontScale}
            />
          </View>
        </Frame>
      </ThemeArea>
    </ThemeContext.Provider>
  );
}

type WorkspaceProps = Props & { width: number; fontScale: number; theme: MobileTheme };

function Workspace({
  theme,
  initialSettingsOpen = false,
  initialSidebarHidden = false,
  activityTab,
  phoneDrawers,
  projectNavigation,
  hingeWidth,
  initialSessions = samples,
  initialTab = 'Home',
  initialView,
  initialReview,
  initialPanel,
  initialNew = false,
  initialProject,
  initialProjectPage = 'Overview',
  width,
  fontScale = 1,
}: WorkspaceProps) {
  const { colors, ui, styles } = useStyles('sidebar');
  const [settings, setSettings] = useState(initialSettings);
  const layout = paneLayout(
    width,
    fontScale,
    hingeWidth ?? (settings.dualScreen ? previewHingeWidth : 0),
  );
  const { scale, minPaneWidth, wide, centerGap, listWidth } = layout;
  const [sessions, setSessions] = useState(initialSessions);
  const [history, setHistory] = useState<ArchivedStep[]>([]);
  const [archive, setArchive] = useState<ArchiveRequest>();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [query, setQuery] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [openId, setOpenId] = useState(
    initialView || initialPanel ? initialSessions[0]?.id : undefined,
  );
  const [views, setViews] = useState<Record<string, SessionView>>(() =>
    openId
      ? {
          [openId]: {
            tab: initialView,
            panel: initialPanel,
            git: initialReview ? openReview(84, '84/mask') : undefined,
          },
        }
      : {},
  );
  const [showSettings, setShowSettings] = useState(initialSettingsOpen);
  const [showNew, setShowNew] = useState(initialNew);
  const [libraries, setLibraries] = useState<Map<string, Library>>(() => new Map());
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [chosenProject, setProject] = useState<ProjectView | undefined>(
    initialProject ? { name: initialProject, page: initialProjectPage } : undefined,
  );
  const nextId = useRef(1);
  const [sidebarHidden, setSidebarHidden] = useState(initialSidebarHidden);
  const offset = useRef(0);
  const restoreOffset = useCallback((node: ComponentRef<typeof ScrollView> | null) => {
    if (node && offset.current > 0) node.scrollTo({ y: offset.current, animated: false });
  }, []);

  function choose(choice: Choice) {
    setSessions((current) => current.map((session) => withReply(session, choice)));
  }

  function clearDone(rows: SampleSession[], now: number) {
    const ids = new Set(rows.map((s) => s.id));
    setSessions((current) => current.map((s) => (ids.has(s.id) ? stopDone(s, now) : s)));
  }
  function confirmArchive() {
    if (!archive) return;
    const requested = new Set(archive.rows.map((s) => s.id));
    const ended = sessions.filter((s) => requested.has(s.id) && sessionGroup(s) === 'Ended');
    const ids = new Set(ended.map((s) => s.id));
    setHistory((current) => [...current, ...archivedSteps(ended)]);
    setSessions((current) => current.filter((s) => !ids.has(s.id)));
    setDrafts((current) => withoutSessions(current, ids));
    setViews((current) => withoutSessions(current, ids));
    if (openId && ids.has(openId)) setOpenId(undefined);
    setArchive(undefined);
  }
  const search = searchKey(query);
  const matches = sessions.filter((session) =>
    [
      session.title,
      session.agent,
      session.project,
      session.computer,
      session.destination.path,
    ].some((value) => value && searchKey(value).includes(search)),
  );
  const pending = sessions.flatMap((session) =>
    reviewAlerts(session, views[session.id]).map((alert) => ({ ...alert, session })),
  );
  const alerts =
    pending.length + sessions.filter((session) => session.state === 'needs_you').length;
  const reviewMatches = search ? pending.filter((a) => matches.includes(a.session)) : pending;
  const needsReply = matches.filter((session) => session.state === 'needs_you');
  const grouped = new Map<string, SampleSession[]>();
  if (tab === 'Projects') {
    for (const session of matches) {
      if (!session.project) continue;
      const rows = grouped.get(session.project) ?? [];
      rows.push(session);
      grouped.set(session.project, rows);
    }
    for (const step of history) {
      if (!grouped.has(step.project) && searchKey(step.project).includes(search))
        grouped.set(step.project, []);
    }
  }
  const firstProject = grouped.keys().next().value;
  const first =
    tab === 'Projects'
      ? undefined
      : (needsReply[0] ??
        (tab === 'Home'
          ? (matches.find((s) => sessionGroup(s) === 'Active') ?? (search ? matches[0] : undefined))
          : undefined));
  const project: ProjectView | undefined =
    chosenProject ??
    (wide && !openId && firstProject ? { name: firstProject, page: 'Overview' } : undefined);
  const open =
    sessions.find((session) => session.id === openId) ?? (wide && !project ? first : undefined);
  const [drawer, setDrawer] = useState(false);
  const useDrawers = !!phoneDrawers && !!activityTab && !wide;
  const sessionsOpen = useDrawers && !!open && drawer;
  if (drawer && !sessionsOpen) setDrawer(false);
  const sessionReviews = pending.filter((alert) => alert.session === open);
  const document = open?.documents?.find((file) => file.name === views[open.id]?.document);

  const rightIndex = !!projectNavigation && wide && !!project && project.page !== 'Overview';
  const currentView = open && views[open.id];
  const activity = open ? activityTab && currentView?.panel : project?.activity;
  const [pinned, setPinned] = useState(false);
  if (pinned && !activity) setPinned(false);
  const docked = open
    ? !activityTab && !!currentView?.panel
    : !!project && (!!project.side || (rightIndex && !project.navigationHidden));
  const { placement, split, detailWidth, showList, panelNeedsSpace } = workspaceLayout(layout, {
    sidebarHidden,
    expanded: !!currentView?.diffExpanded,
    docked,
    activity: !!activity,
    pinned: pinned || (!!centerGap && !!document),
    togglePin: () => setPinned(!pinned),
  });
  const sessionTab = currentView?.tab ?? 'Chat';
  const singleColumn = open ? sessionTab === 'Chat' || sessionTab === 'Terminal' : rightIndex;
  const spanningContent = currentView?.diffExpanded || (!!split?.gap && !docked && singleColumn);
  const contentSplit = spanningContent ? undefined : split;
  const navigation = !wide ? 'back' : showList ? 'hideSidebar' : 'showSidebar';
  const modal = placement?.mode === 'drawer';
  function dismissActivity() {
    if (open) updateSession(open.id, { panel: undefined });
    else if (project) setProject({ ...project, activity: undefined });
  }
  function updateSession(id: string, patch: Partial<SessionView>) {
    setOpenId(id);
    setViews((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  }
  function selectTab(name: Tab) {
    const exitToHome = name === 'Home' && !wide;
    if (exitToHome) {
      setDrawer(false);
      setSidebarHidden(false);
    }
    if (exitToHome || (tab !== name && !sessionsOpen)) {
      setOpenId(undefined);
      setProject(undefined);
    }
    setTab(name);
    setQuery('');
    offset.current = 0;
  }
  function openSession(id: string, git?: GitState) {
    setDrawer(false);
    setProject(undefined);
    if (tab === 'Alerts') {
      updateSession(id, {
        panel: undefined,
        document: undefined,
        diffExpanded: false,
        ...(git ? { tab: 'Git', git } : { tab: 'Chat' }),
      });
    } else {
      setOpenId(id);
    }
  }
  const phoneControls = useDrawers ? { goHome: () => selectTab('Home'), sessionsOpen } : undefined;
  function detail(session: SampleSession) {
    const select = () => setOpenId(session.id);
    const edit = (text: string) => setDrafts((current) => ({ ...current, [session.id]: text }));
    const name = session.project;
    const decisions =
      activityTab && name
        ? (libraries.get(name) ?? sampleLibrary(name)).decisions.filter(
            (decision) =>
              decision.status === 'Pending' &&
              decision.revisions.at(-1)?.sessions.includes(session.exampleId ?? session.id),
          )
        : [];
    return (
      <ThemeArea place="session">
        <SessionDetail
          key={session.id}
          placement={placement}
          phoneDrawers={phoneControls}
          split={contentSplit}
          activityTab={
            activityTab
              ? {
                  decisions,
                  openDecision: (selection) => {
                    if (!name) return;
                    setOpenId(undefined);
                    setProject({ name, page: 'Decisions', selection, fromActivity: session.id });
                  },
                }
              : undefined
          }
          session={session}
          reviews={sessionReviews}
          width={detailWidth}
          backToProject={project ? () => setOpenId(undefined) : undefined}
          settings={settings}
          openSettings={() => setShowSettings(true)}
          view={views[session.id] ?? {}}
          update={(patch) => updateSession(session.id, patch)}
          draft={drafts[session.id] ?? ''}
          onDraft={edit}
          onActivate={select}
          onModelChange={(activeModel) => {
            select();
            setSessions((current) =>
              current.map((row) =>
                row.id === session.id && row.state !== 'ended' ? { ...row, activeModel } : row,
              ),
            );
          }}
          onChoose={(choice) => {
            select();
            choose(choice);
          }}
          onSend={(text) => {
            select();
            setSessions((current) =>
              current.map((row) => (row.id === session.id ? withReply(row, text) : row)),
            );
            edit('');
          }}
          navigation={navigation}
          onNavigate={() => {
            if (wide) {
              select();
              if (panelNeedsSpace)
                setViews((current) => ({
                  ...current,
                  [session.id]: { ...current[session.id], panel: undefined },
                }));
              setSidebarHidden(false);
            } else if (useDrawers) {
              setDrawer(!drawer);
            } else {
              setOpenId(undefined);
              setSidebarHidden(false);
            }
          }}
        />
      </ThemeArea>
    );
  }

  function createSession(data: Omit<SampleSession, 'id'>, origin?: ProjectView) {
    const id = 'local-' + nextId.current++;
    setSessions((current) => [{ ...data, id }, ...current]);
    setViews((current) => ({ ...current, [id]: { tab: 'Chat' } }));
    if (!origin) {
      offset.current = 0;
      setQuery('');
      setExpanded((current) => ({ ...current, '/Active': true }));
      setTab('Home');
    }
    setProject(origin);
    setOpenId(id);
    setDrawer(false);
    setShowNew(false);
  }

  const listProps = {
    selected: open?.id,
    clearDone,
    requestArchive: (rows: SampleSession[], project?: string) => setArchive({ rows, project }),
    compact: settings.compact,
    choose,
    searching: !!search,
    expanded,
    toggle: (key: string, show: boolean) => setExpanded((current) => ({ ...current, [key]: show })),
    openSession,
    openProject: (name: string) => {
      setDrawer(false);
      setOpenId(undefined);
      setProject({ name, page: 'Overview' });
    },
  };
  const empty =
    tab === 'Alerts'
      ? !needsReply.length && !reviewMatches.length
      : tab === 'Projects'
        ? !grouped.size
        : !matches.length;
  const emptyMessage = search
    ? 'No matching sessions'
    : tab === 'Alerts'
      ? 'You are all caught up.'
      : 'No sessions yet.';
  const list = (
    <ThemeArea place="sidebar" style={wide ? [styles.sidebar, { width: listWidth }] : undefined}>
      <View style={styles.top}>
        <View style={ui.row}>
          {showList && (open || project) ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Hide sidebar"
              aria-expanded
              style={ui.iconButton}
              onPress={() => {
                if (open) setOpenId(open.id);
                else setProject(project);
                setSidebarHidden(true);
              }}
            >
              <ControlIcon name="sidebar" active />
            </Pressable>
          ) : (
            <Image source={mark} style={styles.logo} />
          )}
          <Text numberOfLines={1} style={[ui.fill, styles.brand]}>
            {tab === 'Home' ? appName : tab}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="New session"
            style={styles.newButton}
            onPress={() => setShowNew(true)}
          >
            <View style={styles.newLabel}>
              <Plus size={16} color={colors.text} />
              <Text style={ui.label}>New</Text>
            </View>
          </Pressable>
          {sessionsOpen ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close sessions"
              style={ui.iconButton}
              onPress={() => setDrawer(false)}
            >
              <X size={18} color={colors.icon} />
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Settings"
              style={ui.iconButton}
              onPress={() => setShowSettings(true)}
            >
              <Settings size={19} color={colors.icon} />
            </Pressable>
          )}
        </View>
        <View style={styles.search}>
          <Search size={16} color={colors.muted} />
          <TextInput
            accessibilityLabel="Search sessions and projects"
            value={query}
            onChangeText={setQuery}
            placeholder="Search sessions and projects"
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            style={[ui.fill, styles.input]}
          />
          {query.length > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => setQuery('')}
              style={ui.iconButton}
            >
              <X color={colors.muted} size={18} />
            </Pressable>
          )}
        </View>
      </View>
      <ScrollView
        key={tab}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        onScroll={(event) => {
          offset.current = event.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={100}
        ref={restoreOffset}
      >
        {tab === 'Home' && (
          <View>
            {alerts > 0 && (
              <Pressable
                accessibilityRole="button"
                accessibilityHint="Open Alerts"
                onPress={() => selectTab('Alerts')}
                style={({ pressed }) => [ui.row, styles.alertSummary, pressed && ui.pressed]}
              >
                <Bell size={16} color={colors.attention} />
                <Text style={[ui.label, ui.fill, { color: colors.attention }]}>
                  {alerts === 1 ? '1 item needs you' : alerts + ' items need you'}
                </Text>
                <ChevronRight size={16} color={colors.muted} />
              </Pressable>
            )}
            <SessionList {...listProps} sessions={matches} />
          </View>
        )}
        {tab === 'Alerts' && needsReply.length > 0 && (
          <SessionList {...listProps} sessions={needsReply} attention />
        )}
        {tab === 'Alerts' && !!reviewMatches.length && (
          <ReviewAlerts
            alerts={reviewMatches}
            compact={false}
            open={({ session, number, thread }) =>
              openSession(session.id, openReview(number, thread.id))
            }
          />
        )}
        {Array.from(grouped).map(([name, rows]) => (
          <SessionList key={name} {...listProps} project={name} sessions={rows} />
        ))}
        {empty && (!wide || open || project) && <Text style={styles.empty}>{emptyMessage}</Text>}
      </ScrollView>
      <View style={[styles.tabs, ui.divider]}>
        {tabs.map(({ name, Icon }) => {
          const active = tab === name;
          const color = active ? colors.accent : colors.muted;
          return (
            <Pressable
              key={name}
              accessibilityRole="tab"
              aria-selected={active}
              accessibilityLabel={name === 'Alerts' ? name + ', ' + alerts : name}
              onPress={() => selectTab(name)}
              style={({ pressed }) => [styles.tab, pressed && ui.pressed]}
            >
              <View>
                <Icon size={20} color={color} strokeWidth={active ? 2.3 : 1.8} />
                {name === 'Alerts' && alerts > 0 && <Text style={styles.badge}>{alerts}</Text>}
              </View>
              <Text style={[styles.tabLabel, { color }]}>{name}</Text>
            </Pressable>
          );
        })}
      </View>
    </ThemeArea>
  );
  return (
    <>
      <View
        id="session-workspace"
        style={[
          styles.workspace,
          { gap: centerGap },
          (showSettings || showNew || (document && !centerGap)) && styles.hidden,
        ]}
      >
        {((!open && !project) || showList) && (
          <View style={!wide && ui.fill} aria-hidden={modal}>
            {list}
          </View>
        )}
        {(wide || open || project) && (
          <View aria-hidden={sessionsOpen} style={[ui.fill, wide && { minWidth: minPaneWidth }]}>
            {open ? (
              detail(open)
            ) : project ? (
              <ThemeArea place="projects">
                <ProjectDetail
                  project={project}
                  placement={placement}
                  activityTab={!!projectNavigation}
                  fontScale={scale}
                  rightIndex={rightIndex}
                  split={contentSplit}
                  backToActivity={
                    project.fromActivity
                      ? () => {
                          setOpenId(project.fromActivity);
                          setProject(undefined);
                        }
                      : undefined
                  }
                  library={libraries.get(project.name) ?? sampleLibrary(project.name)}
                  save={(value) => setLibraries((prev) => new Map(prev).set(project.name, value))}
                  update={setProject}
                  sessions={sessions.filter((s) => s.project === project.name)}
                  history={history.filter((step) => step.project === project.name)}
                  width={detailWidth}
                  navigation={navigation}
                  navigate={() => {
                    if (wide) {
                      if (panelNeedsSpace)
                        setProject({
                          ...project,
                          activity: undefined,
                          side: undefined,
                          navigationHidden: rightIndex,
                        });
                      setSidebarHidden(false);
                    } else {
                      setProject(undefined);
                      setSidebarHidden(false);
                    }
                  }}
                  startSession={(session) => createSession(session, project)}
                  openSession={(row, patch) => {
                    setProject(project);
                    if (patch)
                      setViews((current) => ({
                        ...current,
                        [row.id]: { ...current[row.id], ...patch },
                      }));
                    setOpenId(row.id);
                  }}
                />
              </ThemeArea>
            ) : (
              <View style={styles.placeholder}>
                <Image source={mark} style={styles.logo} />
                <Text style={ui.title}>{empty ? emptyMessage : 'Choose a session'}</Text>
              </View>
            )}
          </View>
        )}
        {sessionsOpen && (
          <Drawer edge="left" close={() => setDrawer(false)}>
            {list}
          </Drawer>
        )}
      </View>
      {modal && showList && !showSettings && !showNew && (
        <Pressable
          accessible={false}
          tabIndex={-1}
          style={[styles.shade, { width: listWidth }]}
          onPress={dismissActivity}
        />
      )}
      {document && open && (
        <View
          key={document.name}
          style={centerGap ? [styles.readerPane, { width: listWidth }] : ui.fill}
        >
          <DocumentReader
            modal={!centerGap}
            file={document}
            width={centerGap ? listWidth : width}
            close={() => updateSession(open.id, { document: undefined })}
          />
        </View>
      )}
      {archive && (
        <ClearSessions
          pane={centerGap ? { width: listWidth, gap: centerGap } : undefined}
          {...archive}
          cancel={() => setArchive(undefined)}
          confirm={confirmArchive}
        />
      )}
      {showNew && (
        <NewSession
          wide={wide}
          gap={centerGap}
          sessions={sessions}
          history={history}
          close={() => setShowNew(false)}
          create={createSession}
        />
      )}
      {showSettings && (
        <ThemeArea place="settings" style={centerGap > 0 && { width: listWidth }}>
          <SettingsView
            theme={theme}
            chooseLayout={hingeWidth === undefined && !!activityTab}
            settings={settings}
            onChange={setSettings}
            onClose={() => setShowSettings(false)}
          />
        </ThemeArea>
      )}
      {centerGap > 0 && (!spanningContent || showSettings || showNew || archive || modal) && (
        <View
          testID="simulated-hinge"
          pointerEvents="none"
          style={[styles.hinge, { left: listWidth, width: centerGap }]}
        />
      )}
    </>
  );
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    shade: { position: 'absolute', top: 0, bottom: 0, left: 0, backgroundColor: '#0009' },
    readerPane: { position: 'absolute', top: 0, bottom: 0, right: 0 },
    hinge: { position: 'absolute', top: 0, bottom: 0, backgroundColor: '#030304' },
    hidden: { display: 'none' },
    workspace: { flex: 1, flexDirection: 'row' },
    sidebar: { borderRightColor: colors.line, borderRightWidth: 1 },
    placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
    top: { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 6, gap: 6 },
    logo: { width: 28, height: 28 },
    brand: { fontSize: 20, fontWeight: '700', letterSpacing: -0.6, color: colors.text },
    newButton: { minHeight: 44, justifyContent: 'center' },
    newLabel: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      borderRadius: 10,
      backgroundColor: colors.raised,
      paddingVertical: 8,
      paddingHorizontal: 10,
    },
    search: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: 14,
      gap: 8,
      borderRadius: 13,
      backgroundColor: colors.raised,
    },
    input: { minWidth: 0, minHeight: 44, fontSize: 14, color: colors.text },
    content: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 16, gap: 16 },
    alertSummary: {
      minHeight: 44,
      paddingHorizontal: 5,
      gap: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    empty: { paddingTop: 40, fontSize: 16, color: colors.muted, textAlign: 'center' },
    tabs: { flexDirection: 'row' },
    tab: { flex: 1, paddingTop: 8, paddingBottom: 5, gap: 3, alignItems: 'center' },
    tabLabel: { fontSize: 11, fontWeight: '500' },
    badge: {
      position: 'absolute',
      right: -11,
      top: -4,
      color: colors.onAttention,
      backgroundColor: colors.attentionFill,
      minWidth: 17,
      lineHeight: 17,
      textAlign: 'center',
      borderRadius: 9,
      overflow: 'hidden',
      fontSize: 11,
      fontWeight: '700',
    },
  }),
);
