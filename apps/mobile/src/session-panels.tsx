import { useState } from 'react';
import {
  Linking,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import FileText from 'lucide-react-native/icons/file-text';
import ExternalLink from 'lucide-react-native/icons/external-link';
import type { GitState } from './git-items';
import type { ActivityPlacement } from './pane-layout';
import { RepositoryPanel } from './repository-panel';
import { ReviewAlerts, type ReviewAlert } from './review-conversation';
import { openReview } from './review-threads';
import { completedStepTitles, Phases, type PhaseProps } from './phases';
import { QuestionOptions } from './question-options';
import type { Decision } from './project-library';
import { DecisionLink } from './project-reader';
import { SessionState } from './session-row';
import type { Choice, SampleSession } from './sessions';
import {
  panels,
  type Panel,
  type SessionTab,
  type SessionView,
  type Work,
  type UpdateView,
} from './session-work';
import { ActivityToolbar, LinkRow, OverviewPage, TabBar } from './view-controls';
import { MoreButton, panelTabs, ViewMenu } from './view-menu';
import { createStyles } from './theme';

type Props = {
  work: Work;
  session: SampleSession;
  view: SessionView;
  go: (tab: SessionTab, file?: string) => void;
};

export type ActivityTab = { decisions: Decision[]; openDecision: (id: string) => void };
const feedTabs = ['Activity', 'Artifacts', 'Phases', 'Repositories'] as const;

export function ActivityPanel({
  activityTab,
  session,
  work,
  go,
  panel,
  docked,
  placement,
  inDrawer,
  view,
  update,
  openPull,
  openImage,
  reviews,
  choose,
}: Props & {
  activityTab?: ActivityTab;
  panel: Panel;
  docked: boolean;
  placement?: ActivityPlacement;
  inDrawer: boolean;
  update: UpdateView;
  openPull: (id: number) => void;
  openImage: () => void;
  reviews: ReviewAlert[];
  choose: (choice: Choice) => void;
}) {
  const { colors, ui, styles } = useStyles();
  const { attachment, links = [], documents = [], requestedPull } = session;
  const filter = view.artifactFilter ?? 'All';
  const [failedUrl, setFailedUrl] = useState<string>();
  const [more, setMore] = useState(false);
  const { fontScale } = useWindowDimensions();
  const compact =
    placement && (placement.width - (placement.togglePin ? 88 : 44)) / Math.max(1, fontScale) < 268;
  const { visible, overflow } = panelTabs(feedTabs, compact ? 3 : 4, panel);
  if (more && !compact) setMore(false);
  function openGit(git: GitState = {}) {
    update({
      tab: 'Git',
      panel: docked ? panel : undefined,
      git: {
        ...git,
        origin:
          !docked && (panel === 'Activity' || panel === 'Repositories')
            ? { panel, thread: git.thread }
            : undefined,
      },
    });
  }
  const image = attachment && (
    <LinkRow
      title={attachment.name}
      onPress={openImage}
      icon={<Image source={attachment.source} style={styles.thumb} />}
    />
  );
  return (
    <View style={ui.fill}>
      {activityTab ? (
        <ActivityToolbar
          placement={placement}
          close={docked || inDrawer ? () => update({ panel: undefined }) : undefined}
        >
          <View style={ui.fill}>
            <TabBar
              compact
              items={visible.map((item) => (item === 'Activity' ? ('Feed' as const) : item))}
              value={panel === 'Activity' ? 'Feed' : panel}
              onSelect={(next) => {
                setMore(false);
                update({ panel: next === 'Feed' ? 'Activity' : next });
              }}
            />
          </View>
          {compact && (
            <MoreButton label="More panel views" expanded={more} onPress={() => setMore(!more)} />
          )}
        </ActivityToolbar>
      ) : (
        <TabBar compact items={panels} value={panel} onSelect={(next) => update({ panel: next })} />
      )}
      <View style={ui.fill}>
        <View style={ui.fill} aria-hidden={more}>
          {panel === 'Repositories' ? (
            <RepositoryPanel
              sessions={[session]}
              selection={view.repositories}
              update={(repositories) => update({ repositories })}
              go={go}
              open={(_, git) => openGit(git)}
              selected={view.tab === 'Git' ? view.git?.selected : undefined}
            />
          ) : (
            <ScrollView key={panel} contentContainerStyle={ui.page}>
              {panel === 'Activity' && (
                <>
                  {session.state === 'needs_you' && (
                    <View style={styles.question}>
                      <View style={[ui.row, styles.questionHeader]}>
                        <SessionState session={session} />
                        {requestedPull !== undefined && (
                          <Pressable
                            accessibilityRole="button"
                            style={({ pressed }) => [styles.pullLink, pressed && ui.pressed]}
                            onPress={() =>
                              openGit({ filter: 'Pull requests', selected: requestedPull })
                            }
                          >
                            <Text style={[ui.label, { color: colors.accent }]}>
                              View PR #{requestedPull}
                            </Text>
                          </Pressable>
                        )}
                      </View>
                      <Text style={ui.body}>{session.message}</Text>
                      <QuestionOptions session={session} onChoose={choose} />
                      {!session.attentionOptions?.length && (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.reply}
                          onPress={() => go('Chat')}
                        >
                          <Text style={ui.label}>Reply in chat</Text>
                        </Pressable>
                      )}
                    </View>
                  )}
                  {activityTab && activityTab.decisions.length > 0 && (
                    <View>
                      <Text style={[ui.label, { color: colors.attention }]}>Project decisions</Text>
                      {activityTab.decisions.map((decision) => (
                        <DecisionLink
                          key={decision.id}
                          review
                          decision={decision}
                          onPress={() => activityTab.openDecision(decision.id)}
                        />
                      ))}
                    </View>
                  )}
                  {reviews.length > 0 && (
                    <ReviewAlerts
                      compact={reviews.length > 1}
                      alerts={reviews}
                      open={({ number, thread }) => openGit(openReview(number, thread.id))}
                    />
                  )}
                  {session.replies
                    ?.slice()
                    .reverse()
                    .map((reply, i) => (
                      <Event key={i} title="You replied" detail={reply} />
                    ))}
                  {session.state !== 'needs_you' && (
                    <Event title={session.agent} detail={session.message} />
                  )}
                  {session.updates
                    ?.slice()
                    .reverse()
                    .map((message) => (
                      <Event key={message} title={session.agent} detail={message} />
                    ))}
                  {work.events.length
                    ? work.events
                        .slice()
                        .reverse()
                        .map((event) => (
                          <Event
                            key={event.time}
                            title={event.title}
                            detail={event.time + ' · ' + event.result}
                          />
                        ))
                    : completedStepTitles(work, session)
                        .reverse()
                        .map((step) => (
                          <Event
                            key={step}
                            title={step}
                            detail={session.agent + ' · ' + session.updated}
                          />
                        ))}
                  <Event
                    title="Session started"
                    detail={session.agent + ' on ' + session.computer}
                  />
                </>
              )}
              {panel === 'Phases' && (
                <Phases
                  {...{ work, session, view, update, openPull }}
                  openFile={(file) => go('Changes', file)}
                />
              )}
              {panel === 'Artifacts' && (
                <>
                  <View style={ui.row}>
                    {(['All', 'Files', 'Links'] as const).map((item) => (
                      <Pressable
                        key={item}
                        accessibilityRole="button"
                        aria-pressed={filter === item}
                        onPress={() => update({ artifactFilter: item })}
                        style={[ui.fill, styles.filter]}
                      >
                        <View style={[styles.chip, filter === item && styles.selected]}>
                          <Text style={[ui.label, filter !== item && { color: colors.muted }]}>
                            {item}
                          </Text>
                        </View>
                      </Pressable>
                    ))}
                  </View>
                  {filter !== 'Links' && image}
                  {filter !== 'Links' &&
                    documents.map(({ name }) => (
                      <LinkRow
                        key={name}
                        title={name}
                        icon={<FileText size={17} color={colors.icon} />}
                        onPress={() => update({ document: name })}
                      />
                    ))}
                  {filter !== 'Files' &&
                    links.map(({ title, url }) => (
                      <View key={url}>
                        <LinkRow
                          title={title}
                          subtitle={url.split('/')[2]}
                          icon={<ExternalLink color={colors.icon} size={16} />}
                          onPress={() => {
                            setFailedUrl(undefined);
                            void Linking.openURL(url).catch(() => setFailedUrl(url));
                          }}
                        />
                        {failedUrl === url && (
                          <Text selectable style={ui.detail}>
                            Could not open {url}
                          </Text>
                        )}
                      </View>
                    ))}
                  {((!image && !documents.length) || filter === 'Links') &&
                    (!links.length || filter === 'Files') && (
                      <Text style={ui.detail}>
                        {filter === 'Links'
                          ? 'No links yet.'
                          : filter === 'Files'
                            ? 'No files yet.'
                            : 'No artifacts yet.'}
                      </Text>
                    )}
                </>
              )}
            </ScrollView>
          )}
        </View>
        {more && (
          <ViewMenu
            items={overflow}
            onSelect={(next) => {
              setMore(false);
              update({ panel: next });
            }}
            dismiss={() => setMore(false)}
          />
        )}
      </View>
    </View>
  );
}

function Event({ title, detail }: { title: string; detail: string }) {
  const { ui, styles } = useStyles();
  return (
    <View style={styles.event}>
      <View style={styles.dot} />
      <View style={ui.fill}>
        <Text style={ui.label}>{title}</Text>
        <Text selectable style={ui.detail}>
          {detail}
        </Text>
      </View>
    </View>
  );
}

export function Overview({
  session,
  work,
  showActivity,
  hinge,
  ...phases
}: PhaseProps & { hinge?: number; showActivity: () => void }) {
  const { ui } = useStyles();
  const last = session.replies?.at(-1);
  const needsAnswer = session.state === 'needs_you';
  return (
    <OverviewPage
      hinge={hinge}
      summary={
        <>
          {needsAnswer && (
            <LinkRow
              attention
              title="Needs you"
              subtitle={session.message}
              onPress={showActivity}
            />
          )}
          <View style={ui.row}>
            <Text accessibilityRole="header" style={[ui.fill, ui.section]}>
              Summary
            </Text>
            {!needsAnswer && <SessionState session={session} />}
          </View>
          <Text selectable style={ui.body}>
            {work.report}
          </Text>
          {last && (
            <Text selectable style={ui.body}>
              Your last reply · {last}
            </Text>
          )}
        </>
      }
    >
      {!!work.steps.length && (
        <View>
          <Text style={ui.section}>Phases</Text>
          <Phases {...phases} session={session} work={work} />
        </View>
      )}
      <LinkRow
        title="Latest activity"
        subtitle={last ?? session.updates?.at(-1) ?? session.message}
        onPress={showActivity}
      />
    </OverviewPage>
  );
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    filter: { minHeight: 44, justifyContent: 'center' },
    chip: {
      backgroundColor: colors.raised,
      borderRadius: 16,
      alignItems: 'center',
      paddingVertical: 8,
    },
    selected: { backgroundColor: colors.sent },
    question: {
      gap: 8,
      paddingBottom: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    questionHeader: { justifyContent: 'space-between', flexWrap: 'wrap' },
    pullLink: { minHeight: 44, justifyContent: 'center' },
    event: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 12,
      paddingVertical: 5,
      paddingHorizontal: 6,
    },
    dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.icon, marginTop: 5 },
    thumb: { width: 36, height: 36, borderRadius: 9 },
    reply: {
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.raised,
      borderRadius: 9,
      minHeight: 44,
    },
  }),
);
