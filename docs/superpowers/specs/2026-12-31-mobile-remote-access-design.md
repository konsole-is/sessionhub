# SessionHub on iPhone, iPad and Android

SessionHub Mobile App & Remote Access · 2 January 2027 · Includes decisions 001 through 015

## Try the prototype

After `make deps`, run `pnpm --filter @sessionhub/mobile storybook` from the repository root and open [Storybook](http://127.0.0.1:6007). Choose a mobile story and switch between Folded, Unfolded, Duo and iPad to try the same task at different widths.

To try the app on a phone, run `pnpm --filter @sessionhub/mobile start` and scan the QR code with Expo Go on the same network. The preview uses sample sessions. Replies, model choices, shell commands and review actions stay local and reset on reload. Pairing, remote control and push notifications are planned.

## A day away from the desk

You leave two computers running. Your phone shows every session, including work outside a project. A notification tells you that the dashboard session needs a decision. You unlock the phone and see the question, three screenshots and a live preview. You compare the screenshots, try the preview and dictate a reply. The same agent continues on the same computer.

Later you create a project, choose a repository on the other computer and start a session. At your desk, you archive the dashboard session. Its downloads disappear from the phone, even if you last opened them from Activity.

This is the goal for both platforms. A person can direct the work, inspect the evidence and start new work throughout the day. The computers keep running the agents.

## Scope and choices

The owner asked for every session and project tab in layouts for phones, foldables and tablets and one overview across computers. From that overview the owner can start sessions and projects, respond to notifications, type, dictate and open live terminals. Files and previews must open from the place the agent shared them. Phone storage must have limits. Archiving on any device must clear the corresponding mobile copies.

The owner confirmed that the iPhone, iPad and Android app comes first. A phone can connect to several computers. Using another desktop as a remote client can follow later. Heavy work on those computers must never keep the phone awake.

The design covers [the remote service](#a-remote-service-on-each-computer), [battery use](#what-reaches-the-phone), [access rights](#personal-access-and-project-membership), [files and previews](#reviewing-the-work), [storage and archive](#phone-storage-and-archive) and [delivery stages](#delivery-stages). The first device trials will guide the choice of framework, transport and operating limits.

### Approaches

| Approach                                          | What it offers                                                          | Trade-off                                                                                              |
| ------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Send alerts and a few reply buttons               | A short path to answering a question                                    | The owner still needs the desktop to inspect work and start sessions.                                  |
| Stream a desktop window                           | Immediate access to desktop controls                                    | A phone inherits the desktop layout. It is hard to compare screenshots or read a diff while dictating. |
| Give paired devices access to Session Hub actions | One mobile interface across computers, with a live terminal when needed | Requires a remote interface, phone layouts and explicit rules for reconnecting and storage.            |

The owner chose the third experience. The first release includes the changes the host computers need to serve the phone app.

A cloud service that runs agents, a general file browser and remote control of the entire desktop are outside this design. Keep the existing desktop usable without pairing or any network service.

### What exists today

The [daemon](../../architecture.md#the-daemon) is the background process that owns sessions, terminals and data. Its [local interface](../../../packages/protocol/src/methods.ts) already separates sending a prompt from typing terminal keys. It can start sessions and projects. The desktop receives session, Git and project alerts.

The [Projects design](2026-12-29-projects-design.md#sharing-between-machines) plans device identities, pairing and direct connections. Its [second device rule](2026-12-17-shared-projects-design.md#membership-and-the-connection) makes even your own sessions view-only on another machine. This design adds a separate grant from the computer that runs your sessions. Joining a project never grants that access.

## Using the phone

### Home and navigation

Home combines the owner's sessions across paired computers. Show the computer, project, agent, state and last update. Keep a project together, preserve parent and child relationships and include standalone and review sessions. A shared project appears once. Label its sessions with their actual computer and owner.

When work needs attention, show one short row above the session groups on Home. Use the same count of pending items as the Alerts badge. Hide the row at zero. Tap the row to open the existing Alerts tab. Keep each session in its usual group on Home, with its status. Put the questions, answer choices and review threads in Alerts. Tapping an alert opens the exact request in its session. Opening a request never clears it.

```text
All computers                      + New
Search sessions and projects

5 items need you                      ›

Active
  Dashboard · Workstation       Needs you
  Checkout review · Laptop       Working
  Release notes · Laptop           Idle
Done
Ended

Home       Projects       Alerts       More
```

Tap a session to resume its last view. Filter by computer, project or state. Include Working, Waiting, Idle, Done and Stopped. Follow the desktop rules for what counts as done and what needs attention. Show offline computers with their last update. A disconnected computer never looks like an empty one.

For example, two questions and three review threads give “5 items need you”. Answer one and Home shows “4 items need you”. Show “1 item needs you” for the last one. Use the same capitalization for group names on Home and in Projects. Inside a project, Ended is called Stopped. Idle work stays in Active until the agent reports completion. An uncleared completion report keeps a session in Done even after it ends. Search reveals matches in folded groups and clearing the search restores the previous view.

Use Clear on the Done heading to move the listed sessions to Ended or Stopped. Clear on Ended or Stopped lists the sessions for confirmation before archiving them. A project group affects only that project. A search limits either action to matching sessions, even when the group is folded. Keep the project's finished steps and Git history.

In Midnight, the desktop sidebar uses a pulsing blue dot for Working, a blue ring for Waiting, an amber dot for Needs you and a green dot for Idle. Done adds a ring around the green dot. An ended session has a hollow circle, green while a completion report awaits clearing and gray otherwise. Other themes keep the shapes and use their own state colors.

In Settings, let mobile follow the desktop theme by default or choose any built-in, saved or kept desktop theme for this device. Use the same theme colors across sessions and projects. If the chosen theme disappears, follow the desktop again. Switching themes keeps the current view and drafts in place. Mobile never edits desktop themes or changes which one the computer uses.

Show one main view at a time on narrow windows. On iPad, unfolded phones and other wide windows, show the session list beside the selected session by default when both fit. Size the layout to the space available after safe areas and text scaling. Allow each side to scroll independently. Keep controls clear of any physical gap between displays.

Put Hide sidebar in the header of the session list. Hiding the list gives the current conversation, terminal or file the full window, including both screens on Duo. Hiding it never opens Activity. Put Show sidebar in the session or project header when the list is hidden. Bring back its search and scroll position. Keep the active session, open file and draft in place. Remember the choice when the window narrows and widens again. On a narrow window, Back still returns to the list.

When the session list is hidden on Duo, use one continuous chat across both screens. Place a shared image preview directly below the message it belongs to, before the answer options and later messages. Let text, images and the reply field use the full available width. Fit the image without cropping or stretching it. Tapping the preview opens the image viewer. With the session list visible or Activity pinned, keep that same order within the chat pane.

In the preview, the simulated hinge separates distinct panes. Hide it when the conversation spans both screens. A physical hinge can still interrupt the view. Show the session list or pin Activity to fit chat on one screen again.

Folding, unfolding, rotating or resizing preserves the selected session, search, list position, open file and unsent draft. When space shrinks, keep the current conversation or file in front. Keep the list in front if no session is selected. Changing size alone never sends an answer or starts another stream. Keep a visible tab picker, the session name and the computer in reach. Back restores the list position, filters, selected file and draft. Support larger text, screen readers and portrait use. Make every gesture available as a labeled control.

| Destination                            | What the owner can do                                                                                                                        |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent and Terminal                     | Read the conversation, type or dictate a message and switch to the live agent terminal or a shell.                                           |
| Overview                               | Read the summary, phases and diagrams. Follow a step to its files, discussion or pull request.                                               |
| Changes                                | Start with the grouped file list. Read a single-column diff, expand context, comment on lines and mark files reviewed.                       |
| Git                                    | Inspect repositories, pull requests, issues, checks and questions. Open the relevant change or thread.                                       |
| Reviews                                | In a review session, inspect proposals, edit replies and confirm the exact review before submitting it.                                      |
| Activity, Artifacts and Repositories   | Follow a message, review request, file or link without losing the place in the session.                                                      |
| Project Overview, Design and Decisions | Follow the plan, inspect dependencies, start ready work, discuss proposals and accept or reject a specific revision with the owner's rights. |

Give new desktop project tabs the same mobile treatment as they ship. This includes project Git, Story and Sessions. Use the desktop's availability rules for features in progress. Never show a successful action that the connected computer cannot perform.

### Session tabs, Git and extra tools

On phones, keep Activity third on every session and project page. Sessions show Chat, Overview and Activity. Projects show Overview, Decisions and Activity. The three dots open More. Put Git, Changes and Terminal there in sessions, and Design in projects. Mark the current view inside More and keep the dots alone in the tab row.

Open Activity on Feed. Include Artifacts, Phases and Repositories in a session. In a project, show Artifacts, Plan and Repositories. Offer References on Design and Impact on Decisions. Put extra tools under the panel’s three dots when space runs out. On a phone, slide the drawer in from the right. Close the drawer with its own close button, a tap outside or Back.

On iPad, unfolded phones and Duo, open Activity over the right edge without resizing the current view. Put Pin next to Close. Pin keeps the panel beside the page and lets the owner use both. On Duo, the popover fits the right screen. Pin puts the current page on the left screen and Activity on the right, temporarily hiding the session list or navigation. Keep controls clear of the hinge. Unpin returns to the popover. Closing Activity restores the previous layout, including a hidden sidebar, and keeps any search, selection, scroll position and draft.

Start session Overview with a summary of the outcome, outstanding decisions and next steps. When a question needs an answer, put one tappable Needs you row above Summary. Use the theme’s attention color for the label and show the question underneath. Open Activity from that row. Omit the duplicate status beside Summary. When the question clears, remove the row and show the current session status beside Summary.

Show the session’s phases in Overview and in the Phases panel. Show where the session fits in its project. Start the panel with phase rows, each with a state mark and step count. Show progress on the active phase. Expand a row to see indented steps and substeps with links to files and pull requests.

Git lists pull requests and issues. Start with pull requests when there are any. Keep the branch and View changes here. Open an item to read its summary, conversation, commits and checks. On a phone, Back returns to the filtered list. When there is room, put the list beside the item. Preserve the selection and filter across size changes.

In the Repositories panel, group pull requests and issues under collapsible repository names. Use compact rows with the desktop state icons and item numbers. Show open work first and let the owner expand the count of merged or closed items. In a project, show which session contributed each open item. For example, tapping a pull request from the shopping cart session opens that pull request in Git. Back returns to the same group and filter.

In the Activity panel, use the Artifacts tab to browse shared files and links. Keep file previews and buttons for individual artifacts out of Feed, including questions that need an answer. Keep inline image previews in chat.

Offer All, Files and Links in Artifacts at every width. Only items the agent shared appear here. Other edited files stay in Changes.

Identify the repository or folder on every session row, separately from its optional project. Project Overview summarizes the project and groups its steps by phase across sessions. Project activity and artifacts cover only that project. On wide screens, show Overview, Design and Decisions directly. Keep navigation docked for Design, Decisions, Git and Changes when space permits. Design and Decisions also offer References or Impact and the project plan. Retain the selected panel tab whenever the next page offers it.

### Reading large changes on a phone

Keep Git repositories, worktrees, file contents and the full change index on the computer. Opening Changes shows counts and a page of file names, change types and line counts for the selected comparison. Send no file or patch contents for the list. Let the owner narrow it by repository, worktree or pull request. Search and filter on the computer and page the results. Keep only a limited window of rows on the phone.

When the owner picks a file, fetch only the visible part of its diff. Bound each response by bytes as well as lines. Fetch more when the owner scrolls or asks for context. For binary files and very large lines, show the type and size and offer a limited preview where possible. Never fall back to downloading a whole file, patch or worktree. Only an explicit file request can open a separate file viewer.

Tie each page, comment and review mark to the exact comparison and version. If the code changes, offer to refresh. Never combine versions. Cancel obsolete requests and ignore late results when switching files, comparisons or tabs, locking the phone or losing access. Keep the current view small in memory. Apply the shared phone cache limits and archive cleanup to any saved rows or diff fragments. Offline, label any retained excerpts with their age and explain which parts need a connection.

### Pull request conversations on mobile

Open the exact review thread from Needs you, the pull request summary or Conversation. Show the repository, pull request number, author, file, line and replies. Offer All, Needs you and Auto-fixed filters. Keep the owner’s place when the thread leaves a filter. Show the relevant change and a way back to the same thread.

Start a thread on the agent’s Private tab. Keep the GitHub Public tab and its draft separate. Offer dictation for both drafts. A private message includes the thread context and stays with the session. Let the owner use one agent answer as an editable public draft. Never copy the whole discussion or overwrite an existing draft. For a public reply, show the target thread and exact text before posting. Posting alone leaves the thread open.

Show separate controls for resolving a private discussion and resolving or reopening the GitHub thread. Send to fix explains that the agent can push changes and post a fix report. Let the owner inspect an automatic fix, accept it or return the thread to Needs you. Require explicit confirmation for a public action or a fix. Update waiting counts for the affected thread only. Keep other questions, conversations and drafts intact.

Before a live action, check permissions, the session, repository, pull request, thread and latest revision on the computer. If a thread changed, show the update and keep the draft. After a lost connection, check the outcome before offering a retry. Never post a draft automatically.

### Starting and managing work

New offers Session and Project. Show the destination computer before creation, even when the current project suggests one. A new project can start empty or from an existing session on that computer.

For a session, choose a repository or allowed folder on the computer. Optionally select a project or step. Choose the agent, model and worktree settings. Type or dictate the first prompt. Show only installed choices. If a folder is gone or a prerequisite changed, explain what changed and keep the draft. Never pick another computer or folder silently.

The same session appears on both devices. A second tap or a lost confirmation cannot start a second copy. Support stop, reopen and archive with the same consequences as desktop. Show which children will stop, which will stay active and which copies will leave the phone before confirmation.

### Conversation, voice and terminal

Conversation opens by default. Show the owner's messages, agent replies, work in progress, questions, permission requests and shared items in order. Separate a draft, a message awaiting confirmation and a delivered message. Keep the composer available while reading a file. Show which file version a reply refers to.

Show the current model next to the agent reply field in Chat and the agent terminal. Offer only models the session’s original provider can use with that session on its computer. A choice applies to subsequent turns of this session. Keep the provider, conversation, draft and other sessions unchanged. Never send a message or interrupt work when the owner picks a model. Keep the control out of shells and ended sessions.

For a connected session, use the computer’s supported in-session model control. Recheck availability and wait for confirmation before displaying a change as active. If switching is unavailable, show the known model as read-only. Keep the previous model and the draft if a change fails. Never type a command into the terminal to simulate a switch.

Use each agent's supported conversation data. Activity can contain only the start of a message. Never present that as a full transcript. Where a provider lacks reliable conversation data, label the gap and offer the live terminal at the same session. Explain when an outside session has no terminal under Session Hub's control.

Tap the microphone to dictate into the selected field. Show recording state, stop and cancel. Let the owner edit the words before Send. Keep speech processing local to the phone or its paired computer. Discard audio after transcription or cancellation. If recording is unavailable, preserve typed text. Offer read-aloud on request. Leave continuous hands-free conversation for later.

For example, the owner can dictate a first prompt, a reply in Chat or the agent terminal, a comment on a decision or a review note. Cancel restores the draft from before dictation. Finishing dictation leaves the words in the field for review. It never submits a comment or confirms a decision.

Terminal shows the actual running program, including interactive menus. Offer scrollback, zoom and a row for Escape, Tab, arrows, Control and interrupt. Keep shell tabs distinct from the agent. Opening a view never types, resizes the desktop terminal or creates a shell.

Open Terminal on the agent. Its message field shares the Chat draft and sends to the same agent. Only Add shell creates a shell. Let the owner open several shells and switch or close them independently. Each shell keeps its own commands and output.

Only one device at a time can type into a terminal. Show who controls it. Require an explicit transfer and let the local owner take control back. Release control on lock, disconnect, process replacement or revocation. Discard unsent keys. Reattach to a fresh screen before enabling input. Never inject a phone message into a desktop draft or an unrelated prompt.

## Connecting from anywhere

### Personal access and project membership

The computer that runs a session remains its only writer. A paired phone asks that computer to act. The project host still decides project changes. A phone paired to a project member can exercise only that member's rights. Hosting a project never grants control of another person's computer.

1. On the computer, the owner enables Remote Access and selects Add device. The computer displays a short-lived, single-use code and a QR code.
2. The phone creates its own device identity. Scan or enter the code, compare the devices and confirm the pairing on the computer. Reject a reused or expired code.
3. Show the rights before confirmation. Offer viewing, directing agents and managing work, live terminal control, and opening local previews. Explain that an agent prompt can change files or run commands. Grant high-impact rights explicitly.
4. Repeat for each computer. List paired devices, rights and last connection on the computer. Revoking a phone closes its streams, invalidates its rights and stops alerts for that pairing.

Use the platform's protected key store. Require phone unlock for private content. Ask for fresh device authentication before granting terminal control, approving a permission in the app or confirming a destructive action. Show the target and effect before confirmation. Follow [OWASP guidance on sensitive operations](https://mas.owasp.org/MASVS/controls/MASVS-AUTH-3/).

The computer checks the pairing, rights, target and current state on every action. Expose a limited set of remote operations. Keep local sockets, agent tools, credentials and arbitrary path access private. Treat file contents, project text and links as data. Opening them never sends an instruction to an agent.

### A remote service on each computer

The [existing daemon](../../../packages/daemon/src/daemon.ts) already [combines repeated change notices](../../../packages/daemon/src/notifier.ts). It sends terminal output only to [clients watching that terminal](../../../packages/daemon/src/server/socket-server.ts). Many notices just identify a changed topic. Forwarding them all to the phone would make the phone ask for updates it cannot see.

Run one optional remote service per computer when Remote Access is enabled. Bundle it with Session Hub and let the existing daemon start and supervise it. Closing the desktop window leaves both running. Turning off Remote Access disconnects phones and stops the service. Local agents keep working.

```mermaid
flowchart LR
    P[Paired phone] <-->|Direct when possible| S[Remote service on your computer]
    P <-->|Encrypted traffic| R[Fallback relay]
    R <-->|Encrypted traffic| S
    S <-->|Allowed requests and updates| D[Session Hub daemon]
    D --> A[Agents and terminals]
    D --> F[Private files and project snapshots]
    S -->|Opaque alert reference| N[Notification service]
    N -->|Apple or Google push| P
```

The daemon owns the database, pairing grants, pending requests and action results. It authorizes each operation for the paired device. It supplies small summaries and the requested detail through a restricted local interface. Never forward the full desktop interface to a phone.

The remote service manages encrypted connections, tracks the views open on each phone and combines updates before transmission. It keeps no second database. If it restarts, the agents continue. Phones reconnect, recover current state and explicitly request terminal control again.

An in-process version takes less work to package. A separate process adds startup, upgrades and recovery on every desktop platform. The benefit is that a failure in remote networking need not stop an agent. The filtering rules below save phone power in either design.

### What reaches the phone

Each phone tells the service what it is viewing. Leaving a screen ends its subscription. The computer expires abandoned subscriptions if a connection disappears without notice.

- When the phone locks or the app enters the background, close the app connection. Stop transfers, polling and reconnect attempts. Use visible push alerts only for work that needs the owner. Never send silent pushes for progress, terminal output, file changes or build logs.
- On Home, send a compact list once. Then send only rows and counts that visibly changed. Start with at most one routine batch every two seconds per computer. Send nothing for an unchanged list. Let new requests for attention through immediately.
- Inside a session or project, send updates for the visible tab and a count of other requests. Fetch older messages, file contents and diffs on demand. A conversation gets readable messages even when its terminal redraws repeatedly.
- Stream only the selected terminal or live preview while it is visible. Stop on tab change, lock or loss of access. Limit the queue for a slow phone. If it falls behind, resume from a fresh screen.

For example, a test run writes 10,000 terminal lines while the owner reads another session. None of those lines cross the phone connection. If the agent then asks a question, the service sends one alert. Group simultaneous requests into one notification and suppress duplicates while the owner views the request. The inbox retains every distinct unanswered request.

When the owner returns to the app, refresh current state without replaying intermediate activity. Apply missed archives and access changes before reopening a cached view. If the owner archives work on the computer while the phone is asleep, cleanup runs at the next sync.

This follows [Apple's advice to batch network activity](https://developer.apple.com/library/archive/documentation/Performance/Conceptual/EnergyGuide-iOS/DeferNetworking.html) and [Android's guidance for idle devices](https://developer.android.com/training/monitoring-device-state/doze-standby).

### Connection and recovery

Prefer a direct connection without a public port on the computer. Use a relay when a direct connection fails. Keep the content encrypted between the paired devices on either route. The relay forwards traffic only while connected. It holds no files, commands or conversation history. The service can observe connection timing, network addresses and traffic volume.

Use the same identity and connection work as Shared Projects where it fits. The earlier [connection trial](2026-12-17-shared-projects-design.md#constraints) used a laptop on a phone hotspot. It did not establish that the proposed transport runs on either phone platform. Validate direct access, a restrictive network and switching between cellular and Wi-Fi on both phones before choosing the transport.

Start each connection by negotiating supported actions and fetching current state. Identify a session by its computer and session ID. Resume updates from the last confirmed position. On a gap or restart, fetch fresh state. Reconcile revocations, archives and deletions before displaying synced content or resuming downloads.

When a computer sleeps, the owner can read previously cached material, marked with its age, and compose a draft. Live previews, terminal control and changes require a connection. After reconnecting, the owner chooses whether to send a draft. Never replay a permission, prompt or terminal input automatically.

Give each submitted action a stable request ID. The computer records its outcome and returns it on a retry. If delivery to an agent is uncertain, show “Delivery unconfirmed” and offer to inspect the conversation. Never repeat an uncertain action to make the warning disappear.

If a project host is offline but the session computer is online, the owner can still talk to the agent. Show the last project update. Require the project host to confirm a decision or a new assignment before reporting success.

### Alerts that lead to the work

Send push notifications for questions, permissions, requested artifacts, reviews and project decisions that need the owner. Group repeated alerts for the same request. The Alerts page also works when the owner denies notification permission.

Use a notification service to contact [Apple Push Notification service](https://developer.apple.com/documentation/usernotifications/setting-up-a-remote-notification-server) and [Firebase Cloud Messaging](https://firebase.google.com/docs/cloud-messaging/customize-messages/set-message-type). Keep provider credentials on that service. Give it only the device routing information, an opaque reference and a generic message such as “Session Hub needs you”. Exclude private text, filenames, screenshots and action credentials. Remove obsolete routes on unpairing.

After unlock, fetch the request from the computer. Open the right tab with the question, choices and supporting items. A notification alone can never approve work. An answer must match the pending request and revision. If another device answered first, show the result and clear the alert.

Offer Allow and Deny only if the agent integration can identify and revalidate the exact permission. Otherwise, offer Open terminal. Show the current screen and require fresh authentication to take control from the alert. Send only the keys the owner types while connected. Never translate an old alert into keystrokes. Without terminal rights, direct the owner to the computer.

Terminal control gives the holder the power to run commands and answer prompts directly. The app cannot interpret every interactive program or require a second confirmation for each command typed there. Explain this before granting access. Keep the right to answer identified prompts separate from terminal control.

Refresh outstanding requests on launch, resume and reconnect. [Apple can delay or discard a background update](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app). A missed notification must never hide an unanswered question or prevent cleanup.

## Reviewing the work

### Private copies and shared project files

Today [session artifacts](../../../packages/daemon/src/agents/mcp-tools.ts) usually record a path or URL. The [project file store](../../../packages/daemon/src/projects/project-files.ts) already saves verified, versioned copies outside the repository. Extend that pattern to private session files. A separate copy for each audience keeps private sessions independent of project membership.

| What the agent shares                             | What happens                                                                                                                       |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| File in a session, including a standalone session | Save a private snapshot on its computer. Only the owner and authorized personal devices can read it.                               |
| File explicitly shared with a project             | Keep a project version and apply membership rules. This copy survives removal of the source session.                               |
| A review request                                  | Pin the exact versions in the requested order. Open the first item beside the agent's note.                                        |
| A web link, issue or pull request                 | Open the appropriate app view or browser. Preserve the address. The phone uses its own browser sign-in.                            |
| A running preview                                 | Show a separate live action and its availability. A live page can change. Attach a screenshot when the precise appearance matters. |

Save eligible files when the agent registers them. When it requests review, capture changes since registration before alerting the phone. Each version has a stable identity, display name, size, type and content digest. Validate the copy before offering it. A changed file at the same path creates a new version. Existing review links keep opening the original bytes, even after the working folder disappears.

Resolve links from conversation, Activity, Overview, Artifacts and notifications through the same reference. A registered file needs no extra upload by the agent. For an older path, offer to fetch a current copy if the computer can still authorize and read it. Label this copy as current. Never present it as a lost historical version.

Allow regular files from session folders, declared workspaces and a private folder for agent output such as screenshots. Accept a specific outside file when the owner selects it on the computer. Refuse unsafe links, devices and unrelated paths. A temporary file outside those folders needs an explicit copy into an allowed location. Tell the agent which item failed before it asks the owner to review it.

Keep the existing 16 MiB limit for project snapshots. Propose a separate 50 MB limit for private snapshots and a configurable disk budget per computer. If space runs out, keep existing review versions and explain how to free space or share a smaller file.

On the computer, retain private snapshots through archive until the owner deletes them. Let the owner inspect storage by session, including archived sessions, and remove selected versions. Explain which review links will stop working. A deleted version shows “Removed” and never falls back to another version. Deleting a snapshot leaves the source file and independent project copies intact.

### Viewers and live previews

Open web links and approved live previews with a Mobile or Desktop layout. Keep the address visible and preserve the route when switching. Desktop requests the site's desktop layout and uses a laptop-width viewport scaled to fit. Support pinch to zoom, drag to pan and a control to fit the page again. Give a clear way back to the review. Some sites override the requested layout. Use the phone's own sign-in. Never copy a computer's browser credentials or expose its entire desktop.

Use a native-style viewer for files. Fit text and Markdown to the available width, allow font resizing and make wrapping optional for highlighted code. Show page controls for PDFs. For PDFs and images support pinch to zoom, drag to pan and reset to fit. Keep the current page or image on rotation or unfolding. Let the owner swipe between screenshots. Stream video with bounded buffers. Offer explicit export for other supported file sizes. Show the file size and any limit before transfer. Offer a smaller preview or the original on the computer when the phone cannot open it.

For example, open a Storybook link from Activity on a phone. Choose Desktop to check the sidebar and the page side by side. Zoom in to inspect the controls, then fit the whole page again. Return to Activity and open the attached screenshot to compare it with the live page. Both views keep the session and draft in place.

For static HTML, offer an isolated preview with scripts and external loads disabled. Treat interactive pages separately. A link such as `http://localhost:6006` refers to a server on the computer. Register that specific preview with the session. Ask the owner to authorize its destination before opening it remotely.

Forward only the approved local service while the preview is open, including its assets and required live updates. Isolate it from app credentials, device APIs and other previews. Block access to other local services, including through redirects. A pasted address alone grants no access. Close the route on exit, disconnect, archive or revocation. If the server stops, show that it is offline and keep the agent's note and screenshots available.

## Phone storage and archive

The phone holds replaceable copies. Seeing a session in Home never downloads its entire history or all its artifacts. Show names and sizes first. Fetch the requested item on demand. Keep cached items readable offline until cleanup, eviction or loss of access.

### Proposed defaults

These settings share one budget across all computers and projects on the phone. The owner can lower them, disable automatic downloads or clear the cache at any time.

| Setting            | Initial value | Behavior                                                                                                       |
| ------------------ | ------------- | -------------------------------------------------------------------------------------------------------------- |
| Total cached data  | 256 MB        | Count file contents, previews, thumbnails, temporary data, local history and partial downloads.                |
| File count         | 200           | Count every stored file version, preview and partial copy. Stop at either the byte or count limit.             |
| Automatic download | 5 MB per file | On Wi-Fi, fetch only small items in an opened review. On cellular, fetch thumbnails only until the owner taps. |
| Individual file    | 50 MB         | Refuse a larger full copy. Offer a bounded preview or a smaller version.                                       |
| Unused copies      | 7 days        | Remove expired items at the next opportunity, including on launch.                                             |

Show usage by computer and content type. Before writing, reserve space for all concurrent transfers. Remove the least recently used closed items first. Stop if the size is unknown, the incoming bytes exceed the declared size or the phone lacks space. Limit decoded image dimensions, document pages in memory and playback buffers independently of file size.

Keep temporary content in private, disposable storage. Use the platform rules for [Apple cache storage](https://developer.apple.com/documentation/foundation/optimizing-your-app-s-data-for-icloud-backup) and [Android app storage](https://developer.android.com/training/data-storage/app-specific). If the system removes a copy, offer to fetch it again. Keep pairing credentials and unsent drafts separate from disposable files.

### What archive removes

| Event                                 | Required result on the phone                                                                                                       |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Archive on this phone                 | Clear local copies immediately on confirmation. If the computer has not acknowledged the change, show that the archive is pending. |
| Archive from another phone or desktop | Clear the copies on receipt. An offline phone clears them at its next successful sync.                                             |
| Archive a parent or clear a group     | Apply cleanup to every session the computer actually archived. Keep children that still run.                                       |
| Archive a project                     | Clear project copies and preview routes. Sessions that continue independently keep their own private files.                        |
| Delete a file or lose access          | Remove affected versions and previews. An independent project copy remains available under its own rights.                         |
| Unpair a computer or reset the app    | Remove the affected pairings, drafts, content and notification routes. A reset covers every computer.                              |

Apply the [desktop archive rules](2026-12-31-done-and-clear-in-project-groups-design.md#archive-keeps-the-history). Marking a session Done or stopping it does not archive it. Support project archive when the host offers it. Keep the project's record of finished steps, issues and pull requests.

Close viewers, cancel transfers and clear related notifications. Remove all app-managed copies, including previews, thumbnails, temporary files, stale drafts and cached history. Invalidate outstanding requests before cleanup. A delayed response must never recreate an archived file. Retry unfinished cleanup after a crash. A stale notification must never download an archived item.

If offline, offer Clear local files. Starting an archive requires a connection so the owner can see its current impact. If the connection drops after confirmation, reconcile the pending request before showing a final state. If the computer refuses it, report the reason and allow the owner to fetch files again on demand.

Never delete a copy the owner deliberately exported to Photos, Files or another app. State that exception at export. An unreachable phone cannot receive a remote deletion order. Revocation blocks new access immediately at the computer and clears local data when the phone learns of it.

## Delivery stages

Each stage ends with an action the owner can try. The first connection trial measures idle battery use on both phones. The next stage adds a real screenshot and a reply from outside the home network.

| Stage                          | Needs                   | Result                                                                                                                                                                                      |
| ------------------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Paired connection           | Existing desktop daemon | Pair, reconnect over cellular, use the relay on a restricted network and revoke access. Demonstrate on an iPhone and an Android phone.                                                      |
| B. Needs you                   | A                       | From a locked phone, open an alert, inspect a versioned screenshot, type or dictate a reply and see the agent continue. Include storage limits and archive cleanup from the first transfer. |
| C. Daily work                  | B                       | Follow sessions across computers, use full conversation and live terminals, and start, manage and archive work from the phone.                                                              |
| D. Project and code review     | B                       | Navigate all session and project tabs. Inspect changes, discuss code, submit reviews and decide project proposals.                                                                          |
| E. Rich artifacts and previews | B                       | Compare versions, read documents, play video and use an authorized live preview. Apply the same cleanup rules to every viewer.                                                              |
| F. Use away from the desk      | C, D and E              | Complete the opening scenario on both platforms with the desktop window closed and the background process running.                                                                          |

### Conditions for release

- Start a reply on a folded phone. Unfold it, inspect an attachment, fold the phone and finish the same draft. Repeat in portrait, landscape and a narrow iPad window. Check large text and confirm the list, open item and draft survive. Verify a switch between sessions keeps each draft separate.
- On iPad, open Activity over a decision discussion. Pin it, type beside it, unpin it and close it. Confirm the same decision, draft and navigation filter remain. On Duo, repeat with a chat and a diff. Confirm that Activity opens over the right screen and pinning it puts the chat or diff on the left. Close it and check that the previous layout returns.
- On a wide screen, filter the session list, scroll down and hide the sidebar. Fold and unfold the phone. Check that the sidebar stays hidden and the draft stays open. Show the sidebar and verify the filter and scroll position.

- During the first phone trial, compare a locked phone paired to an idle computer with the same phone paired to 20 busy sessions. Repeat on iPhone and Android over Wi-Fi and cellular. Keep the duration, signal and alert count equal. Record app wakeups, network bytes and battery use. With no alerts, require zero routine app traffic after disconnect. Investigate any repeatable rise in idle drain before release.
- Repeat with Home open and one busy terminal hidden. Confirm the batch limit and zero terminal bytes. Open the terminal, switch away and confirm that the stream ends. Restart the remote service and verify that the local agent continues.
- Pair two computers with sessions of the same name. Start work and answer an agent on the intended computer. A project invitation alone cannot send a prompt or open a shell.
- Answer a question from the desktop while the phone shows it. The phone must reject the old answer even if the next question has identical choices.
- Switch from Wi-Fi to cellular during a send. Look up the outcome after reconnecting. Observe one message and one session for each confirmed action.
- Lock the phone during terminal control. The desktop can resume control. Old keys never reach a new process. Verify permission prompts separately for each supported agent.
- Replace a screenshot after requesting review and remove its working folder. The notification and Activity must open the original version. A separate project member cannot fetch the private copy.
- On both platforms, use 30 worktrees and 30 pull requests with hundreds of files. Open Changes on a phone and tablet. Verify that only the first page of metadata arrives. Inspect one section of one file. Confirm zero content bytes for every other file. Change pull requests during a slow response, disconnect and archive. Check that the old response cannot fill the new view or restore deleted data. Repeat with ten times as many files and verify that memory and cache use stay within the same limits.
- Try two review threads on one pull request. Dictate a private question, switch to a public draft, fold the phone and return. Confirm that each draft stays with its destination. Cancel a public reply, edit it and post it once. Resolve and reopen the GitHub thread. Confirm the other review still waits for the owner. The prototype simulates these actions locally.
- Open the same link in Mobile and Desktop on a phone, tablet and foldable. Check that the address and page stay in sync. Zoom, pan and fit the page again. Return to the original review with its draft intact.
- Increase the text size in a document and toggle wrapping in code. Zoom in on a PDF and a screenshot. Rotate the phone or unfold it and confirm the same page or image stays open. Check that zooming does not download the file again.
- Fill the cache with many tiny files, then with a few large files. Try simultaneous transfers and a low-storage phone. Stay within both limits and keep the app usable.
- Archive from either device during a download, miss the notification, then restart and reconnect. Confirm that no file, thumbnail, temporary copy or stale link can restore it. Keep an unrelated active session and an explicit export intact.
- Try a stopped preview server and a redirect to another local service. Show the failure without granting wider access. Disable push and recover all outstanding work from Home.

### Technical choices to validate

Start with one mobile app for both platforms. Evaluate React Native and TypeScript against the existing protocol types. Compare the result with separate native screens where terminal input, accessibility or file handling requires them. Leave the final framework and transport choice to the first device trial.

Before a public rollout, identify who operates the relay and push service. Decide what routing data they retain and how to limit abuse and bandwidth. Direct connections and the inbox must still work when those services are unavailable. Measure reconnection time, battery use, data transfer and peak memory during the opening scenario before settling the proposed limits.
