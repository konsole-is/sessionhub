import { useEffect, useState } from 'react';
import {
  BackHandler,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { ThemeArea } from './theme-area';
import { KeyboardScreen } from './keyboard-screen';
import { MoreButton, ViewMenu } from './view-menu';
import type { ActivityPlacement, PaneSplit } from './pane-layout';
import { GitView } from './git-view';
import { backFromGit } from './git-items';
import type { ReviewAlert } from './review-conversation';
import Activity from 'lucide-react-native/icons/activity';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import House from 'lucide-react-native/icons/house';
import Settings from 'lucide-react-native/icons/settings';
import X from 'lucide-react-native/icons/x';
import { Drawer } from './phone-drawer';
import { Changes } from './changes';
import { ControlIcon } from './control-icon';
import { Conversation, type ChatProps } from './conversation';
import { ActivityPanel, Overview, type ActivityTab } from './session-panels';
import {
  sessionTabs,
  sessionWork,
  type Panel,
  type SessionTab,
  type SessionView,
  type UpdateView,
} from './session-work';
import { TerminalPreview } from './terminal-preview';
import { createStyles } from './theme';
import { TabBar, type Preferences } from './view-controls';

const pageTheme = {
  Chat: 'session',
  Overview: 'overview',
  Terminal: 'terminals',
  Changes: 'changes',
  Git: 'git',
} as const;

const navigationLabels = {
  back: 'Back to sessions',
  hideSidebar: 'Hide sidebar',
  showSidebar: 'Show sidebar',
};

type Props = ChatProps & {
  split?: PaneSplit;
  placement?: ActivityPlacement;
  activityTab?: ActivityTab;
  phoneDrawers?: { goHome: () => void; sessionsOpen: boolean };
  reviews: ReviewAlert[];
  backToProject?: () => void;
  navigation: keyof typeof navigationLabels;
  onNavigate: () => void;
  view: SessionView;
  update: UpdateView;
  settings: Preferences;
  openSettings: () => void;
  width: number;
};

export function SessionDetail({
  split,
  placement,
  activityTab,
  phoneDrawers,
  navigation,
  backToProject,
  onNavigate,
  view,
  update,
  settings,
  openSettings,
  reviews,
  width,
  ...chat
}: Props) {
  const { colors, ui, styles } = useStyles();
  const { session, onActivate } = chat;
  const { attachment } = session;
  const [expanded, setExpanded] = useState(false);
  const [voice, setVoice] = useState(false);
  const [menu, setMenu] = useState<'session' | 'panel'>();
  const more = menu === 'session';
  const panel = view.diffExpanded ? undefined : view.panel;
  const { fontScale } = useWindowDimensions();
  const compactPanel =
    !!panel &&
    !!placement &&
    (placement.width - (placement.togglePin ? 88 : 44)) / Math.max(1, fontScale) < 268;
  if (menu === 'panel' && !compactPanel) setMenu(undefined);
  const tab = view.tab ?? 'Chat';
  const secondary = tab === 'Terminal' || tab === 'Changes' || (!!activityTab && tab === 'Git');
  const attention =
    session.state === 'needs_you' || reviews.length > 0 || !!activityTab?.decisions.length;
  const work = sessionWork(session);
  const { goHome, sessionsOpen } = phoneDrawers ?? {};
  const wide = navigation !== 'back';
  const sidebarVisible = navigation === 'hideSidebar';
  const docked = !placement && !!panel && (!!split || width >= 640);
  const drawerPanel = !!panel && (!!phoneDrawers || !!placement);
  const modal = drawerPanel && (!placement || placement.mode === 'drawer');
  const alongside = docked || (drawerPanel && !modal);
  const inlinePanel = !!activityTab && panel && !docked && !drawerPanel;
  const panelWidth = split?.width ?? Math.min(320, Math.floor(width * 0.46));
  const contentWidth = docked ? (split ? width / 2 : width - panelWidth) : width;
  const indexSplit = docked ? undefined : split;
  const splitFiles = !!indexSplit || contentWidth >= 640;
  const showActivity = (next: Panel = 'Activity') => {
    onActivate();
    setVoice(false);
    setMenu(undefined);
    update({ panel: next });
  };
  const openImage = () => {
    onActivate();
    setVoice(false);
    setExpanded(true);
  };
  function go(next: SessionTab, file?: string) {
    setVoice(false);
    setMenu(undefined);
    update({
      tab: next,
      reviewLine: undefined,
      panel: undefined,
      document: undefined,
      ...(file ? { file } : {}),
      ...(next === 'Terminal' ? { activeShell: undefined } : {}),
    });
  }

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (sessionsOpen) onNavigate();
      else if (view.document) update({ document: undefined });
      else if (menu) setMenu(undefined);
      else if (voice) setVoice(false);
      else if (expanded) setExpanded(false);
      else if (view.diffExpanded) update({ diffExpanded: false });
      else if (panel) update({ panel: undefined });
      else if (tab === 'Git' && (view.git?.thread || (view.git?.selected && !splitFiles)))
        update(backFromGit({ git: view.git }));
      else if (tab === 'Changes' && view.reviewLine) update({ tab: 'Git', reviewLine: undefined });
      else if (tab === 'Changes' && view.file && !splitFiles) update({ file: undefined });
      else if (tab !== 'Chat') update({ tab: 'Chat' });
      else if (backToProject) backToProject();
      else if (goHome) goHome();
      else if (!sidebarVisible) onNavigate();
      else return false;
      return true;
    });
    return () => subscription.remove();
  }, [
    sessionsOpen,
    menu,
    view.document,
    view.diffExpanded,
    view.git,
    expanded,
    voice,
    panel,
    sidebarVisible,
    tab,
    view.file,
    view.reviewLine,
    splitFiles,
    update,
    backToProject,
    goHome,
    onNavigate,
  ]);

  const navigationButton = !sidebarVisible && (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        phoneDrawers
          ? 'Open sessions'
          : backToProject && !wide
            ? 'Back to project'
            : navigationLabels[navigation]
      }
      aria-expanded={phoneDrawers ? sessionsOpen : wide ? sidebarVisible : undefined}
      onPress={() => {
        setVoice(false);
        setMenu(undefined);
        onNavigate();
      }}
      style={({ pressed }) => [ui.iconButton, pressed && ui.pressed]}
    >
      {wide || phoneDrawers ? (
        <ControlIcon name="sidebar" active={sidebarVisible} />
      ) : (
        <ChevronLeft size={27} color={colors.accent} />
      )}
    </Pressable>
  );

  const imageBesidePage = placement?.mode === 'pinned';
  const image = expanded && attachment && (
    <View style={[ui.fill, !!split?.gap && { width: split.width }]}>
      <View style={styles.header}>
        {wide && !imageBesidePage && navigationButton}
        <Text style={[ui.fill, ui.title]}>{attachment.name}</Text>
        <Pressable
          accessibilityLabel="Close image"
          accessibilityRole="button"
          onPress={() => setExpanded(false)}
          style={ui.iconButton}
        >
          <X color={colors.text} />
        </Pressable>
      </View>
      <Image
        source={attachment.source}
        resizeMode="contain"
        accessible
        accessibilityLabel={attachment.label}
        style={styles.image}
      />
    </View>
  );

  const fullImage = !imageBesidePage && image;
  const common = { work, session, go, view };
  const phaseProps = {
    ...common,
    update,
    openPull: (selected: number) =>
      update({ panel: undefined, tab: 'Git', git: { filter: 'Pull requests', selected } }),
    openFile: (file: string) => go('Changes', file),
  };
  const activePanel = panel && (
    <ActivityPanel
      {...phaseProps}
      compact={compactPanel}
      more={menu === 'panel'}
      setMore={(show) => setMenu(show ? 'panel' : undefined)}
      activityTab={activityTab}
      docked={alongside}
      placement={placement}
      inDrawer={drawerPanel}
      panel={panel}
      reviews={reviews}
      openImage={openImage}
      choose={chat.onChoose}
    />
  );
  function page() {
    switch (tab) {
      case 'Chat':
        return (
          <Conversation
            {...chat}
            compact={settings.compact}
            wide={wide && contentWidth >= 360}
            fullWidth={navigation === 'showSidebar'}
            openImage={openImage}
            voice={voice}
            setVoice={setVoice}
            showOptions={drawerPanel || panel !== 'Activity'}
          />
        );
      case 'Terminal':
        return (
          <TerminalPreview
            {...common}
            update={update}
            codeSize={settings.codeSize}
            composer={{
              ...chat,
              compact: settings.compact,
              fullWidth: navigation === 'showSidebar',
              voice,
              setVoice,
            }}
          />
        );
      case 'Overview':
        return (
          <Overview hinge={indexSplit?.gap} {...phaseProps} showActivity={() => showActivity()} />
        );
      case 'Changes':
        return (
          <Changes
            work={work}
            view={view}
            update={update}
            settings={settings}
            split={splitFiles}
            panes={indexSplit}
          />
        );
      case 'Git':
        return (
          <GitView
            {...common}
            update={update}
            showActivity={() => showActivity()}
            split={splitFiles}
            panes={indexSplit}
          />
        );
    }
  }
  return (
    <KeyboardScreen style={ui.fill}>
      <View style={[ui.fill, placement?.contentStyle]}>
        {!fullImage && (
          <View
            aria-hidden={modal}
            style={[
              styles.header,
              sidebarVisible && { paddingLeft: 14 },
              view.diffExpanded && styles.hidden,
            ]}
          >
            {navigationButton}
            {(wide || phoneDrawers) && backToProject && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Back to project"
                style={ui.iconButton}
                onPress={backToProject}
              >
                <ChevronLeft size={22} color={colors.icon} />
              </Pressable>
            )}
            <View
              style={[
                ui.fill,
                !!split?.gap && { maxWidth: split.width - 100, marginRight: 'auto' },
              ]}
            >
              <Text style={ui.title} numberOfLines={2}>
                {session.title}
              </Text>
              <Text style={ui.detail} numberOfLines={2}>
                {session.project ?? session.destination.name} · {session.computer}
                {tab !== 'Chat' || panel ? ' · Preview' : ''}
              </Text>
            </View>
            {!activityTab &&
              !panel &&
              width >= 640 &&
              (['Phases', 'Artifacts'] as const).map((item) => (
                <Pressable
                  key={item}
                  accessibilityRole="button"
                  onPress={() => showActivity(item)}
                  style={styles.activity}
                >
                  <Text style={ui.detail}>{item}</Text>
                </Pressable>
              ))}
            {!activityTab && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={panel ? 'Close activity panel' : 'Open activity panel'}
                aria-expanded={!!panel}
                onPress={() =>
                  panel ? update({ panel: undefined, document: undefined }) : showActivity()
                }
                style={({ pressed }) => [styles.activity, pressed && ui.pressed]}
              >
                {panel ? (
                  <X size={19} color={colors.text} />
                ) : (
                  <>
                    <Activity size={17} color={colors.muted} />
                    {width >= 300 && <Text style={ui.detail}>Activity</Text>}
                    {attention && <View style={styles.dot} />}
                  </>
                )}
              </Pressable>
            )}
            {goHome && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Back to Home"
                onPress={goHome}
                style={({ pressed }) => [ui.iconButton, pressed && ui.pressed]}
              >
                <House size={19} color={colors.icon} />
              </Pressable>
            )}
            {!sidebarVisible && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Settings"
                style={ui.iconButton}
                onPress={() => {
                  setVoice(false);
                  setMenu(undefined);
                  openSettings();
                }}
              >
                <Settings size={19} color={colors.icon} />
              </Pressable>
            )}
          </View>
        )}
        <View
          aria-hidden={modal || !!fullImage}
          style={[styles.workspace, docked && { gap: split?.gap }, !!fullImage && styles.hidden]}
        >
          {(!panel || docked || activityTab) && (
            <View style={ui.fill}>
              <View
                style={[
                  styles.tabs,
                  !!indexSplit?.gap && { width: indexSplit.width },
                  view.diffExpanded && styles.hidden,
                ]}
              >
                <View style={ui.fill}>
                  <TabBar<'Chat' | 'Overview' | 'Activity' | 'Git'>
                    items={activityTab ? ['Chat', 'Overview', 'Activity'] : sessionTabs}
                    value={inlinePanel ? 'Activity' : secondary ? undefined : tab}
                    indicator={
                      activityTab && attention && !alongside
                        ? { item: 'Activity', content: <View style={styles.dot} /> }
                        : undefined
                    }
                    onSelect={(next) => {
                      setVoice(false);
                      setMenu(undefined);
                      if (next === 'Activity') {
                        if (!alongside) showActivity();
                        return;
                      }
                      update({
                        tab: next,
                        reviewLine: undefined,
                        panel: alongside ? panel : undefined,
                      });
                    }}
                  />
                </View>
                <MoreButton
                  label="More session views"
                  expanded={more}
                  active={secondary && !inlinePanel}
                  onPress={() => {
                    setVoice(false);
                    setMenu(more ? undefined : 'session');
                  }}
                />
              </View>
              <View style={ui.fill}>
                <ThemeArea place={pageTheme[tab]}>{inlinePanel ? activePanel : page()}</ThemeArea>
                {more && (
                  <ViewMenu
                    items={
                      activityTab
                        ? (['Git', 'Changes', 'Terminal'] as const)
                        : (['Terminal', 'Changes'] as const)
                    }
                    selected={inlinePanel ? undefined : tab}
                    onSelect={(name) => go(name)}
                    dismiss={() => setMenu(undefined)}
                    rightInset={indexSplit?.gap ? indexSplit.width + indexSplit.gap : 0}
                  />
                )}
              </View>
            </View>
          )}
          {panel && !inlinePanel && !drawerPanel && (
            <View style={docked ? [styles.dock, { width: panelWidth }] : ui.fill}>
              {!view.document && activePanel}
            </View>
          )}
        </View>
        {fullImage}
      </View>
      {drawerPanel && !view.document && !fullImage && (
        <Drawer
          edge="right"
          placement={placement}
          close={() => (image ? setExpanded(false) : update({ panel: undefined }))}
        >
          {image || activePanel}
        </Drawer>
      )}
    </KeyboardScreen>
  );
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    hidden: { display: 'none' },
    tabs: { flexDirection: 'row' },
    workspace: { flex: 1, flexDirection: 'row' },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 4,
      paddingVertical: 4,
      minHeight: 54,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.line,
    },
    activity: {
      minWidth: 44,
      minHeight: 44,
      flexDirection: 'row',
      gap: 5,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 7,
    },
    dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.attention },
    dock: { borderLeftColor: colors.line, borderLeftWidth: 1 },
    image: { flex: 1, width: '100%' },
  }),
);
