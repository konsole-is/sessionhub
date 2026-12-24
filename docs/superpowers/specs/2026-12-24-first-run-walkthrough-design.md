# First-run walkthrough: setup and three tours

## Intent

A person who opens sessionhub for the first time sees an almost empty window. The main area says "No session is open." Nothing explains what sessionhub does. The search for repositories reads only `~/Documents`, so a person who keeps code in another folder finds nothing to open.

The owner wants a walkthrough for these people. It uses demo data. It has three tours: sessions, reviews and projects. It also shows the settings that a new user must know about, because the app does not work well without them.

## Goals

- A new user leaves setup with a connected agent, the correct default agent, and at least one repository in the launcher.
- A new user knows what auto-fix does and decides whether to turn it on.
- Each tour shows one area of the real app, filled with demo data, in at most seven stops.
- A user can skip every step, leave at any time, and take each tour again later.
- The owner approves the look and the text of setup and of each tour in Storybook before it ships.

## Non-goals

- A tour of voice input, the floating panel, saved prompts or shortcuts.
- A tour of every setting. Setup shows only the ones in this document.
- Translations.
- Usage tracking.
- A change to how reviews work with Codex.

## Anti-goals

Each of these makes the feature a failure:

- A tour starts an agent, writes to a repository, calls GitHub, or changes the configuration of the user.
- Demo data shows up in the real app after a tour, for example as a session, a fold state or a notification.
- An existing user sees the welcome screen after an update.
- A tour traps the user. Leave must work on every stop, also when a stop cannot find its target.
- Setup turns on auto-fix without a choice by the user.

## Constraints

- The app supports more than one agent. Setup treats Claude Code and Codex the same way, and the demo shows sessions of both.
- The renderer runs under `frame-src 'none'` and may call only the methods in `renderer-methods.ts`.
- The configuration is saved only through `bridge().saveConfig`, as Settings does.
- The app runs on Linux, macOS and Windows. The smallest window is 960 by 600.
- The app can be newer than the running daemon. A new daemon method needs a name in `FEATURES`, and the page must work without it.

## Approaches

1. A tour of the real app with demo data in the window. The page answers its own requests from demo data and does not ask the daemon. Storybook already works this way. The demo follows each redesign. The cost is a set of demo data and a recorded terminal.
2. A demo session in the daemon. More of the app is real. It needs a fake repository and a fake pull request, and every feature that counts, polls, restarts or notifies needs an exception for them.
3. Slides with pictures. It is the least work. The user cannot try anything, and the pictures go out of date.

This design uses the first approach. I recommended it on 2026-12-24, and the owner then asked for three tours and this document without choosing another. The owner confirms it with this document.

The first approach has three ways to keep the demo apart from the live app:

- Swap the bridge inside the running page. Rejected: the cleanup of the live terminals would reach the demo, and stored state would mix.
- A second window. Rejected: a new user then has two windows, and the tour does not happen where they will work.
- A page load of its own in the main window. Chosen: the page starts fresh with the demo bridge, and never gives the live bridge to the app. The floating panel already selects its content from the address in the same way.

## Design

### First launch

The app shows the welcome screen in place of the empty main area when all of these are true:

- The user did not finish or skip setup before.
- No session was started by sessionhub. Sessions with `outside: true` do not count, because a user can run `sessionhub install` and use the agent in a terminal before the first launch.
- There is no project.

The app decides this once, when the sessions, the projects and the connection are first ready. A session that appears during setup does not close the screen. A finished or skipped setup is stored in `localStorage`, as the other choices of the window are. If the user closes the app during setup, the welcome screen shows again.

The welcome screen has one sentence about sessionhub, a button that starts setup, and "Skip setup".

### Setup

Setup has three steps in the main area. It works on the live app, not on demo data. Each change saves at once. Each step has Back, Continue and Skip setup.

Step 1 is "Connect your agents". It lists Claude Code and Codex, each with its state: connected, needs a repair, not connected, or not found. It uses the same requests as the cards in the sidebar.

- If the user has no agent, the step says that sessionhub needs one. It links to the install page of each, and has "Look again".
- If only one agent is found, setup makes it the default agent. Today the default is Claude Code, also for a user who has only Codex, and that session cannot start.
- If both are found, the user picks the default agent.
- If Codex is the default, the step says that reviews need Claude Code as the default agent. sessionhub refuses every review session that Codex would run.
- After Codex is connected, the step says that the user must approve the hooks with `/hooks` in Codex.

Step 2 is "Find your repositories". It lists the folders that sessionhub searches, each with the number of repositories in it, and the total.

- It suggests common folders of the home folder that hold repositories, each with an Add button. The common folders are `code`, `Code`, `src`, `dev`, `Developer`, `projects`, `Projects`, `repos`, `git`, `workspace`, `work` and `source/repos`.
- "Choose a folder" opens the folder dialog of the system.
- If the total is zero, the step says so and says why that matters. The user can still continue.
- It never searches Desktop, Downloads or the whole home folder on its own, because macOS then asks the user for access.

Step 3 is "Recommended settings".

- Auto-fix sends new review feedback on a pull request to the agent that made it. It is marked "Recommended" and stays off until the user turns it on. The text says that the agent then changes code and posts its answers to GitHub from the account of the user.
- Worktrees: a new session gets its own branch and folder beside the repository. It is on. Setup shows it because new folders beside a repository surprise people.
- GitHub: the step shows whether the GitHub CLI (`gh`) is ready. If it is missing or not signed in, the step gives the command to run and "Look again". Pull requests, reviews and auto-fix need it.

The last screen says that setup is done. It offers the sessions tour as the main action, the reviews and projects tours beside it, and "Open a repo", which opens the launcher.

### How a tour works

A tour is a list of stops. Each stop names a place in the app, the element that it explains, a title, and at most two short sentences. A card beside the element shows the text, the position ("2 of 6"), Back, Next and Leave tour. The rest of the window is dimmed, and the element stays bright.

- Next goes to the next stop and opens its place. The user never has to find a control to continue.
- Some stops invite an action, such as answering the agent. The action works on the demo data. Next works without it.
- While a tour runs, the shortcuts of the app are off. Right Arrow and Enter go on, Left Arrow goes back, and Escape leaves. In a text field, the keys belong to the field.
- If the element does not show within two seconds, the card shows in the middle of the window without a highlight.
- A line at the top says "Demo data. Nothing here is real." with Leave tour.
- With reduced motion, the highlight does not move with an animation.
- The card is announced to screen readers and takes the focus on each stop.

The last stop offers the next tour and "Back to sessionhub".

### The demo page

A tour runs at the address `#tour=sessions`, `#tour=reviews` or `#tour=projects` in the main window. The page starts with a demo bridge and an in-memory `localStorage`, before any code of the app runs. The demo bridge passes on only the window buttons and links that the tour itself shows. All other calls get demo data or an error.

- The sessions of the user keep running, because the daemon owns them.
- Real notifications still show. A click on one ends the tour and opens its entry.
- Leave loads the normal page again. A crash or a restart also ends at the normal page.
- If a page field holds text that is not saved, the app asks before it starts a tour from Settings.

The demo data tells one story about a made-up shop, `acme/storefront` and `acme/api`, so that the three tours share people, sessions and pull requests. An action changes the demo data in memory, and a scripted answer of the agent follows after about one second. The terminal shows recorded text and accepts no input.

Storybook and the tours use one fake bridge. A test goes through every stop of every tour and fails on a request that the demo data does not answer.

### The sessions tour

1. Open a repo: the launcher, with repositories in it.
2. The sidebar: several sessions, one of which needs you.
3. The terminal: the agent asks a question with answer buttons. The user can answer.
4. Overview: the summary and the phases of the work.
5. Changes: the files in groups, and a comment on a line. The user can send one, and the agent answers.
6. Git: the pull request, its checks, and a review comment.
7. Auto-fix: the same comment, sent to the agent and answered. A link says where the setting is.

### The reviews tour

1. Reviews in the sidebar, and what a review session is.
2. Pick a pull request.
3. The briefing: what the pull request does, before the code.
4. Changes: the grouped files. The user asks a private question about a line.
5. Proposed comments: accept, edit or reject one.
6. Submit: nothing reaches GitHub before this button.
7. New comments: the author answers, and sessionhub tells you.

If Claude Code is not the default agent, the last stop says that reviews need it and where to change it.

### The projects tour

1. Projects in the sidebar, and what a project is.
2. The plan: steps across two repositories, and the session that holds each step.
3. A plan change that waits for you. The user can confirm it.
4. Design: the requirements that the sessions share.
5. Decisions: a proposal with its edits. The user can accept or reject it.
6. Start a session in a project, or add one from its More menu.

### Later entry points

- Settings has a Walkthrough group in General: one button for each tour, and "Run setup again".
- The empty Reviews section of the sidebar shows "New to reviews? Take the tour", with a dismiss button. The Projects section does the same. The line goes away for good when the user takes the tour, dismisses it, or has a review or a project.
- The empty main area links to the sessions tour.

An existing user sees only these entry points.

## What the owner decided

- Demo data, and three tours: sessions, reviews and projects.
- Setup covers the critical settings: the folders to search, and a recommendation to turn on auto-fix.
- Storybook rounds for each tour are part of the plan.

## My calls

- Setup comes before the tours, at first launch.
- Only the sessions tour is the main action after setup.
- The default agent, worktrees and the GitHub CLI are part of setup.
- Auto-fix stays off until the user turns it on.
- Existing users do not see the welcome screen.
- The shortcuts of the app are off during a tour.

## Left to the builder

- The look of the card, the dimming and the welcome screen, within the Storybook rounds.
- The exact text of each stop, within the Storybook rounds.
- The names and content of the demo data.
