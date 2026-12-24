# First-run walkthrough implementation plan

> **For agentic workers:** Implement this plan with `feature-dev-workflow:developing-a-feature`. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Guide a new user through setup, and show sessions, reviews and projects in three tours with demo data.

**Architecture:** A tour is a page load of the main window at `#tour=<id>`. That page runs the real `App` on a fake bridge with demo data, under a layer that draws the cards. Setup is a page of the live app and needs two new daemon requests, a folder dialog and a refresh of `PATH`.

**Tech stack:** TypeScript, React, CSS modules, Electron, Vitest, Storybook, Playwright.

**Spec:** [2026-12-24-first-run-walkthrough-design.md](../specs/2026-12-24-first-run-walkthrough-design.md)

## Shape of the work

Each row is one step of the project plan. A "ship" step is one pull request to `main`, useful on its own. An "agree" step ends with the approval of the stories by the owner. Its code merges with the "ship" step.

The tours ship one at a time (owner, 2026-12-24). Sessions come first, because they are the most polished. Setup then offers only the tours that shipped. Projects come last, and step 10 waits until the owner finishes the evaluation of projects.

| Step                                 | Result                                                                               | Needs                        |
| ------------------------------------ | ------------------------------------------------------------------------------------ | ---------------------------- |
| 1. Tour foundation                   | PR: the tour page, the fake bridge and the card layer, with no tour a user can reach |                              |
| 2. Agree on the sessions tour        | Approved stories. They also settle the look of the card for all tours                | 1                            |
| 3. Ship the sessions tour            | PR: the tour, and the Walkthrough group in Settings                                  | 2                            |
| 4. Setup requests                    | PR: `setup.folders`, `setup.github`, the folder dialog, Look again                   |                              |
| 5. Agree on setup                    | Approved stories of welcome, the three steps and the last screen                     |                              |
| 6. Ship setup                        | PR: setup, and the welcome screen at first launch                                    | 3, 4, 5                      |
| 7. Test and document the walkthrough | PR: app test, README                                                                 | 6                            |
| 8. Agree on the reviews tour         | Approved stories                                                                     | 7                            |
| 9. Ship the reviews tour             | PR: the tour, and the line in the Reviews section                                    | 8                            |
| 10. Agree on the projects tour       | Approved stories                                                                     | 9, and the word of the owner |
| 11. Ship the projects tour           | PR: the tour, and the line in the Projects section                                   | 10                           |

The owner approved the sessions tour in Storybook on 2026-12-24. Steps 1 to 3 were built on one branch in that order: cards and demo data, approval, live app. So they ship in one PR. The code differs from the first version of this plan in two points:

- No code records that a tour was taken. Only the offer of step 9 reads that, so step 9 adds `features/tour/taken.ts`.
- The test that goes through every stop is `sessions-tour.test.tsx`. Step 9 moves it to a shared test when a second tour exists.

After step 7, a new user has the complete first version: setup and the sessions tour. Steps 4 and 5 can run at the same time as steps 1 to 3.

## Global constraints

- A tour never starts an agent, writes to a repository, calls GitHub or changes a setting of the user.
- Auto-fix stays off until the user turns it on.
- At most seven stops in a tour, and at most two short sentences in a stop. A stop can add a legend: one short line for each mark that the app shows there.
- The text of every screen names agents neutrally. The demo shows sessions of Claude Code and of Codex.
- Every screen works at 960 by 600, with the keyboard alone, and with reduced motion.
- Demo data uses `acme/storefront` and `acme/api`, and no name of a real person.
- Setup saves settings only through `bridge().saveConfig`.
- No real agent runs in a test.

## Review focus

Each line has its test in the step that owns the code.

- The user leaves a tour and finds demo folds, widths or a demo session in the real app. (Step 1)
- An existing user sees the welcome screen after an update, or after a failed read of the projects. (Step 6)
- A notification or a session in the floating panel is clicked during a tour, and nothing opens. (Step 1)
- The user types in a comment field during a "try it" action, and Enter or an arrow moves the tour. (Step 1)
- A configured folder does not exist, holds thousands of folders, or appears twice through a link. (Step 4)

## Contracts

| Name                                                       | Producer | Consumer      | Realization                                 |
| ---------------------------------------------------------- | -------- | ------------- | ------------------------------------------- |
| `Tour`, `TourStop`, `TourPlace`, `startDemo`               | 1        | 2, 3, 8 to 11 | built in step 1                             |
| `setup.folders`, `setup.github`, `pickFolder`, `lookAgain` | 4        | 5, 6          | step 5 uses the types below with story data |
| `PageAddress`                                              | 1        | 3, 6, 9, 11   | built in step 1                             |

## Conventions

- Tour code lives in `apps/desktop/src/renderer/features/tour/`, setup in `features/setup/`. A tour is one file: `sessions-tour.ts`, `reviews-tour.ts`, `projects-tour.ts`.
- An element that a stop explains carries `data-tour="<area>-<part>"`, such as `data-tour="sidebar-sessions"`. A tour never selects by class or text.
- Stored keys start with `walkthrough.`: `walkthrough.setup`, and `walkthrough.tour.<tour>` with the value `taken` or `dismissed`.
- Demo data is built with the protocol types and no casts, so a change of a type breaks the type check.
- In text for users: "setup", "tour", "demo data". Never "onboarding", "wizard" or "walkthrough mode". The Settings group is "Walkthrough".

---

## Step 1. Tour foundation

**Files**

- Create `apps/desktop/src/shared/page-address.ts` and its test
- Create `apps/desktop/src/renderer/demo/fake-bridge.ts` and its test. `stories/storyBridge.ts` becomes a thin caller of it
- Create `apps/desktop/src/renderer/start-app.tsx` (the current body of `main.tsx`)
- Create in `features/tour/`: `tour.ts`, `TourLayer.tsx`, `TourLayer.module.css`, `start-tour.ts`, `show-tour.tsx`, `tours.ts`, with tests
- Modify `renderer/main.tsx`, `renderer/api/bridge.ts`, `renderer/App.tsx`, `features/projects/ProjectView.tsx`
- Modify `shared/bridge.ts`, `preload/index.ts`, `main/index.ts`, `main/windows.ts`

**Interfaces**

```ts
// shared/page-address.ts
export type TourId = 'sessions'; // each tour adds its id when it ships
export type PageAddress =
  | { page: 'main'; session?: string; settings?: string } // step 6 adds `setup`
  | { page: 'panel' }
  | { page: 'tour'; tour: TourId }; // step 9 adds `defaultAgent`
export function readAddress(hash: string): PageAddress; // unknown text gives { page: 'main' }
export function addressHash(address: PageAddress): string;

// renderer/api/bridge.ts
export function setBridge(bridge: Bridge): void; // bridge() returns it from then on

// renderer/demo/fake-bridge.ts
export interface FakeBridge {
  bridge: Bridge;
  emit<N extends NotificationName>(name: N, params: Notifications[N]): void;
}
export function createFakeBridge(options?: FakeBridgeOptions): FakeBridge;

// features/tour/tour.ts
export type TourPlace =
  | { kind: 'launcher' }
  // `side` is the column beside the terminal. `git` names the item and the entry to open.
  | { kind: 'session'; sessionId: string; tab: Tab; side: Side; git?: Parameters<OpenGit>[0] };
// The reviews tour adds { kind: 'startReview' }. The projects tour adds { kind: 'project', ... }.
export interface TourStop {
  id: string;
  place: TourPlace;
  target: string; // the data-tour value of the element that stays bright
  live?: string; // the data-tour value of the one element that takes clicks and keys
  corner?: 'left' | 'right'; // where the card goes when the target leaves no room beside it
  title: string;
  text: string;
  legend?: { mark: ReactNode; label: string; text: string }[]; // the marks of the app, and what they mean
  tryIt?: string; // the invitation, such as "Try it: pick an answer."
  action?: { label: string; settings: SectionId };
}
export interface Tour {
  stops: TourStop[];
  /** Makes the demo data of one run. The handlers change it, and `emit` tells the app. */
  world(emit: FakeBridge['emit']): FakeHandlers;
}
// Step 9 adds the default agent as an argument, because only the reviews tour needs it.

// features/tour/start-demo.ts
export function startDemo(tour: Tour): FakeBridge;

// features/tour/TourPage.tsx: the app at the place of each stop, with the card over it
TourPage({ tour, startAt?, onLeave }: { onLeave: (action: TourAction | null) => void, ... });

// features/tour/tours.ts: `load` keeps the demo data out of the page of the app
export const tours: Record<TourId, { subject: string; summary: string; load(): Promise<Tour> }>;

// renderer/load-page.ts
export function loadPage(address: PageAddress): void; // sets location.hash, then location.reload()

// features/tour/start-tour.ts: replaces the storage, then loads show-tour.tsx
export function startTour(id: TourId, live: Bridge): Promise<void>;

// App gains two optional props
App({ tourPlace, openAt }: { tourPlace?: TourPlace; openAt?: { session?: string; settings?: SectionId } });

// Bridge gains
onLeaveTour(listener: () => void): () => void;
```

**Tasks**

- [x] Test `readAddress` and `addressHash`: a round trip of each address, `''` and `#nonsense` give the main page, and an unknown tour gives the main page. Implement them. Use them in `main/windows.ts` in place of `'main'` and `'panel'`.
- [x] Test `createFakeBridge`: a listener of `on('changed')` gets what `emit` sends, and stops after it unsubscribes. A method without a handler rejects with its name. Move the code of `installStoryBridge` there. All existing stories must pass unchanged.
- [x] Add `setBridge`. `platform.ts` keeps the live bridge, because the platform is the same. Move the body of `main.tsx` to `start-app.tsx`. `main.tsx` then reads the address and loads `start-app.tsx` or `features/tour/start-tour.ts` with a dynamic `import()`. No part of the app can run before the demo storage is set.
- [x] Test `start-tour.ts` with the sessions tour. Seed the real `localStorage` with one key, and go through the tour. Assert that the real storage holds only the seeded key. Assert that the live bridge got only `alerts.setShownSession(null)`, window calls and listeners. A notification sound still plays. Implement the in-memory storage with `Object.defineProperty(window, 'localStorage', …)`. Make sure in the running app that Electron accepts it. If it does not, stop and revise this step.
- [x] Test `App` with `tourPlace`: each kind shows its session tab, project tab or dialog, and a change of the prop moves there. While the prop is set, a shortcut such as the launcher key does nothing. Implement it with the setters that `App` has. `ProjectView` gets an optional `initialTab` that also follows changes.
- [x] Test `TourLayer`:
  - Next, Back, Right Arrow, Left Arrow and Enter change the stop. Escape and Leave tour call `onLeave`.
  - In a text field, Enter, the arrows and Escape do not reach the tour.
  - A click outside the card and outside the `live` element of the stop reaches nothing. Tab stays in the card and that element.
  - A target that does not show within 2,000 ms gives a card in the middle, and Leave tour still works.
  - At a `launcher` or `startReview` place, the dialog of the app also takes the focus and Escape. The tour still gets its keys, and the dialog stays open.
  - The card has the role `dialog`, a name, and the focus on each stop.
- [x] Implement `TourLayer({ stops, index, onIndex, onLeave })`. Do not use `Dialog.tsx`, because its `aria-modal` turns off keys that a `live` element needs. Measure the target again on resize and scroll.
- [x] In the main process, handle a click on a notification and on the inbox during a tour. If the page is at a tour address, send `channels.leaveTour` to it. The pending `AlertNavigation` then opens the entry on the normal page. On `onShowSession`, the tour page calls `loadPage({ page: 'main', session })`. `App` opens the session or Settings tab of its address once and then clears the address. Test the renderer part with a fake live bridge.
- [x] Add a story of `TourLayer` over the real `App` with a stub tour of two stops. Run the desktop tests, lint, type check and build. Open a PR.

## Step 2. Agree on the sessions tour

**Files:** `features/tour/sessions-tour.ts`, `features/tour/demo/world.ts`, `features/tour/demo/sessions.ts`, `features/tour/demo/terminal.ts`, `features/tour/SessionsTour.stories.tsx`

- [x] Build `demo/world.ts`: the shared story of `acme`, with people, sessions of both agents, one pull request with a review comment, and one project. Export `createWorld(parts)`, which merges handlers and refuses two handlers for one method.
- [x] Write the seven stops of the spec in `sessions-tour.tsx`. The answers of the agent follow an action after 1,000 ms.
- [x] Add one story for each stop, one that starts at the first stop, and one of the first stop at 960 by 600.
- [x] Give the owner the links with `add_artifact` and `show_artifacts`. Ask about the text, the order and the card. Change the stories until the owner approves. The approved look of the card applies to all tours.

## Step 3. Ship the sessions tour

- [x] Extend `sessions-tour.test.tsx`. It goes through every stop with Next, does every `tryIt` action, and asserts three things: the target of each stop is on the page, no request was without an answer, and no error was logged.
- [x] Register the sessions tour in `tours`.
- [x] Add the group `walkthrough` ("Walkthrough") to the General tab in `settings/tabs.ts`, and `settings/WalkthroughGroup.tsx`. It has one button for each registered tour. A click asks first: "Start the tour? Text that you did not send is lost. Your sessions keep running." Test the question, Cancel, and the address that Start loads.
- [x] Link the empty main area to the tour. This start does not ask.
- [x] Take the tour in the running app. Click a notification during it. Run all checks and open a PR.

## Step 4. Setup requests

**Files:** `packages/protocol/src/{methods,model,version}.ts`, `packages/daemon/src/launcher/setup-folders.ts`, `packages/daemon/src/hosts/github/github-ready.ts`, `packages/daemon/src/daemon.ts`, `apps/desktop/src/main/{index,renderer-methods}.ts`, `apps/desktop/src/main/look-again.ts`, `shared/bridge.ts`, `preload/index.ts`, each new file with a test

**Interfaces**

```ts
// daemon methods, named in FEATURES as 'setup-checks'
'setup.folders': { params: Record<string, never>; result: SetupFolder[] };
'setup.github': { params: Record<string, never>; result: GithubReady };

export interface SetupFolder {
  path: string; // as in `roots`, or with ~ for a suggestion
  configured: boolean;
  exists: boolean;
  repositories: number;
}
export interface GithubReady {
  state: 'ready' | 'missing' | 'signed_out' | 'unreachable';
  detail: string; // the login when ready, else why not
}

// Bridge gains
pickFolder(): Promise<string | null>;
/** Reads PATH again, and restarts the daemon when no session is live. Resolves whether it restarted. */
lookAgain(): Promise<boolean>;
```

**Tasks**

- [x] Test `setupFolders(config, home)`: configured folders come first in their order, missing and empty ones included. A suggestion without a repository does not show. A suggestion that is the same real folder as a configured one, or lies inside one, does not show. `~/code` and `~/Code` on one real folder show once. Counts equal what `launcher.search` finds, so use `findRepositories` with `scanDepth` and one shared limiter.
- [x] Implement it. The suggestions are `code`, `Code`, `src`, `dev`, `Developer`, `projects`, `Projects`, `repos`, `git`, `workspace`, `work` and `source/repos`, below the home folder.
- [x] Test `githubReady()` with the fake `gh` of `github-host.test.ts`: exit 0 is `ready`, and no `gh` is `missing`. "gh auth login" in the error is `signed_out`. Any other failure, or a timeout of 15 seconds, is `unreachable`. Implement it with `gh api user --jq .login` and `unavailableReason`.
- [x] Register both methods, add them to `RENDERER_METHODS`, and add the feature name.
- [x] Test `lookAgain`: it reads `PATH` before it restarts. Test `daemon.stopIfIdle`: the daemon does not stop while a session is live or starts. Implement both. On Windows it reads no `PATH`, so the step tells the user to close and open sessionhub first.
- [x] Add `pickFolder` with `showOpenDialog` and `openDirectory`. Run all checks and open a PR.

## Step 5. Agree on setup

**Files:** in `features/setup/`: `SetupPage.tsx`, `SetupPage.module.css`, `Welcome.tsx`, `AgentsStep.tsx`, `FoldersStep.tsx`, `RecommendedStep.tsx`, `SetupDone.tsx`, `SetupPage.stories.tsx`

- [x] Build the screens on story data with the types of step 4. `SetupPage({ onClose, onOpenLauncher, onStartTour })` owns the current step. Reuse `useInstallStatus`, `useIntegrationChanges` and `useSave`. Move `useSave` out of `SettingsView.tsx` to `settings/useSave.ts`.
- [x] Add stories of the welcome screen, and of the last screen with one tour and with two. For agents: none found, only Codex, both, and Codex as default. For folders: repositories found, none found, and a missing folder. For the settings: GitHub ready, GitHub signed out, and auto-fix on. Each text that the spec asks for shows in one of them, such as `/hooks` for Codex and the access question of macOS.
- [x] Give the owner the links and change the stories until the owner approves.

## Step 6. Ship setup

- [x] Test `isFirstLaunch({ sessions, projects, storage })` in `features/setup/first-launch.ts`. It is true for no sessions and for only `outside` sessions. It is false with a session of sessionhub (also an archived one), a project, `walkthrough.setup`, or `sessionhub.lastSession`.
- [x] Test in `App`: the decision waits for both reads, and a failed read of the projects does not show the welcome screen. A session that appears later does not close it. Opening a session, a repository or Settings leaves it, and the empty main area then offers "Continue setup". If the user closes the launcher without a choice, setup shows again at the same step. The cards that connect an agent hide while it shows. `useProjects` hides its errors, so read the query state. If a session that the user did not open is behind Settings, its Back button returns to setup.
- [x] Add `'setup'` to the views of `App`. No address opens it: Settings and the empty main area open it on the same page.
- [x] Test the behavior of the steps: one found agent becomes `defaultAgent` with one save. Codex as default shows the note about reviews. A new folder is saved to `roots`, and its count shows. Auto-fix sends no save until the user turns it on. A daemon without `setup-checks` shows the folders without counts and hides the GitHub row.
- [x] Add "Run setup again" to the Walkthrough group.
- [x] Start the app with an empty profile and an empty configuration, and complete setup. Run all checks and open a PR.

## Step 7. Test and document the walkthrough

- [x] Add `apps/desktop/e2e/walkthrough.spec.ts` on a test daemon with no session. The welcome screen shows. The test adds a folder with one repository and sees the count 1. It turns auto-fix on and reads it from the configuration. `sessions-tour.spec.ts` already takes the tour itself. A restart of the app shows no welcome screen. It came with step 6.
- [x] Rewrite the start of the README section on connecting agents: open the app and follow setup. Keep the commands for people who prefer a terminal. The README and `docs/development.md` already describe the tour. Steps 9 and 11 extend them.
- [x] Run `make check` and `make e2e-app`. Open a PR.

## Step 8. Agree on the reviews tour

**Files:** `features/tour/reviews-tour.ts`, `features/tour/demo/reviews.ts`, `features/tour/ReviewsTour.stories.tsx`

- [x] Write the seven stops of the spec. The actions are: ask a question about a line, and accept, edit or reject a proposed comment. Submit changes only the demo.
- [x] If `defaultAgent` is not `claude`, the last stop adds that reviews need Claude Code as the default agent, with an action that opens Settings at Agents.
- [x] Add one story for each stop, and one of the last stop with `codex`. Give the owner the links and change the stories until the owner approves.

## Step 9. Ship the reviews tour

- [x] Register the tour, and move the test that goes through every stop to `features/tour/tours.test.tsx` for both tours. Add `features/tour/taken.ts` with `isNewTour(tour)` and `markTour(tour, state)`. A start of a tour marks it as taken in the real storage, before the storage in memory replaces it.
- [x] Add `features/tour/TourOffer.tsx`: "New to reviews? Take the tour", with a dismiss button. Show it in the empty Reviews section while `isNewTour('reviews')` is true. Test that a start asks first, that dismiss hides it for good, and that a review hides it.
- [x] Take the tour in the running app. Run all checks and open a PR.

## Step 10. Agree on the projects tour

**Files:** `features/tour/projects-tour.ts`, `features/tour/demo/projects.ts`, `features/tour/ProjectsTour.stories.tsx`

- [ ] Write the six stops of the spec. The actions are: confirm the plan change that waits, and accept or reject the decision.
- [ ] Add one story for each stop. Give the owner the links and change the stories until the owner approves.

## Step 11. Ship the projects tour

- [ ] Register the tour, and show `TourOffer` in the empty Projects section.
- [ ] Take the tour in the running app. Run all checks and open a PR.
- [ ] Delete this plan in the last commit, after every step is done.
