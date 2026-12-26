# Tray icon, and a notice that agents keep working

## Intent

You can close sessionhub, and the agents keep working, because a background program (the daemon) owns the sessions. Nothing in the app says so. A closed app also sends no notification, so an agent can wait for an answer that nobody sees.

The owner wants people to know this, and wants a tray icon. They chose the look in Storybook on 2026-12-26: the octopus takes its sunglasses off when an agent needs them.

## Goals

- At the first close, a notice says that the agents keep working and where to find sessionhub again.
- With a tray icon, closing the window hides it, and notifications go on.
- The icon shows at a glance if an agent needs the user. Its menu opens each session.
- Setup, the sessions tour and the README say that agents keep working.

## Non-goals

- Stopping agents from the tray.
- Starting sessionhub when the user signs in to the computer.
- A tray that sessionhub draws itself. The menu is a menu of the system.

## Anti-goals

- A close that leaves sessionhub running with no way to see or reach it.
- A window that does not close, because the page does not answer.

## Behavior

Close, with the setting on and a tray on the desktop: the window hides, and the app keeps running. Close in any other case: the app ends, as before. If the floating panel is open, it stays, and the app ends when the user closes it too.

The notice shows once for each user, at the first close that needs it. That is each close to the tray, and a close without a tray while an agent works. It counts as shown when the app sends it, so a page that does not answer blocks one close at most. A tour shows no notice, and the first close after it does.

The icon wears sunglasses while no session needs the user. Otherwise it has open eyes and an amber dot. On macOS the icon has one color, and the number of sessions that need the user is next to it.

The menu shows a summary, then up to eight live sessions with those that need the user first, then "Open sessionhub", "Show floating panel" and "Quit (agents keep working)". Its sessions are those of the floating panel. On Windows, a click on the icon opens the window. On macOS, a click opens the menu. On Linux, the desktop decides if a click opens the window or the menu.

A setting in Settings > Windows turns the tray off. Then there is no icon, and a window that is hidden at that moment shows again. It is on by default.

If the user installs a new version while sessionhub is in the tray, the next start of sessionhub must show the new version. The hidden app then starts again as the new version.

## Constraints

- Electron does not say if a Linux desktop shows tray icons. The app asks the desktop service `org.kde.StatusNotifierWatcher` at each close. No answer means no tray.
- Electron cannot draw an SVG in a tray, so the icons are PNG files. A script draws them from the logo.
- The main process owns the tray, because the page can be closed.

## Approaches

1. Hide to the tray at close, and end without a tray. Chosen: notifications go on, and a desktop without a tray loses nothing.
2. A tray icon that lives only while the window is open. The app still ends at close, so notifications stop, which is the problem to solve.
3. A separate tray program next to the daemon. It works without the app, but it is one more program to install, update and stop on three systems.
