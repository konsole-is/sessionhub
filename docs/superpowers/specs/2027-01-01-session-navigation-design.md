# Navigation in the session panel

The session list already occupies the left side. Changes and Git put a second list beside it. Move view navigation to the right, where people already look for Activity. This extends the Terminal and Overview panel design from December to the other session views.

## Where to look

Keep the session tabs above the main content and align the panel tabs with them. Open Changes or Git on Navigation, with the file or pull request in the main view. Reviews uses Navigation for Your concerns, Reviews you sent and Everyone else. Keep Repositories for its existing grouped view.

Review Changes has two full-height lists. Put Files first and Your review second. A stack of two short lists makes each difficult to scan. Show file groups and review progress under Files. Keep the overall comment, drafts, suggestions and outstanding concerns in Your review. Count decisions that need the owner. Selecting a comment opens its location while the list stays open. Next to decide and writing a review should reveal Your review.

## Session controls

Navigation tabs always come first, even with other tabs open. Activity and available Phases follow. Start with 400 pixels to fit all five Git filters. Allow the panel to shrink on small windows. Keep the divider, reset, keyboard controls and collapse button consistent. Preserve the existing choice in Terminal and Overview when visiting the other views. Keep draft text, selection and scroll state safe when switching panel tabs.

## Scope and verification

Use the real renderer components in Storybook. Remove the comparison controls and layout overrides. Cover ordinary sessions, drafts and sent reviews, including the guided tours and their keyboard paths. Leave project navigation and the underlying Git and review operations alone. Check narrow widths, keyboard focus, inactive panes and direct links to files and comments.
