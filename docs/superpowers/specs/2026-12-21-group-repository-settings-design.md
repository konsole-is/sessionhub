# Repositories by folder in Settings

The flat list repeats the same directory under every repository. A recursive tree would add a click or an indent for every level. The approved Storybook layout uses one level of grouping so that names stay aligned and visible.

## Each repository

Group visible repositories by their immediate parent folder. Give two or more siblings a shared folder heading and a short vertical guide. Leave space between groups. Show `~/work` and `~/work/client` as separate groups at the same depth. A folder with one visible repository needs no heading. Its repository keeps its full path.

Keep the provider, warnings and overrides visible in compact rows. Expanding a grouped repository reveals its full path and existing controls. The folder heading has no controls. The full checkout path still identifies the repository when two names match.

## Compatibility

The launcher can shorten the home folder to `~` for display. Older daemons can supply only the checkout path, so the desktop can use the full parent path as a heading. Discovery, saved settings and the handling of missing repositories stay the same.
