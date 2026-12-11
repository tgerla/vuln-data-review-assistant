# Vuln Data Review Assistant

A small VS Code extension that helps with manual curation of Anchore
vulnerability records. It finds every `ANCHORE-*.toml` record under `data/`
that is flagged with `needs_review = true`, groups them by vendor/product, and
lets you clear the flag with one click once you've looked at a record.

## Features

- **Needs Review view** in the activity bar, listing flagged records grouped by
  `vendor - product` (taken from
  `[[vuln.providers.nvd.products.override.*]]` sections).
- **Simple vs. second look.** A record is marked *simple* when it has exactly
  one `affected.version` section containing `less_than` and no
  `less_than_or_equal` / `equal(s)`. Anything else is shown with a warning icon
  and the reason it needs a closer look.
- **Approve** a record (removes the `needs_review = true` line and saves the
  file) from the tree, from the editor title bar, or for all simple records in a
  group at once (with confirmation). Approving from the tree opens the next
  pending record and collapses the finished group when moving to another group.
- The group-level bulk approval action appears only when a group has pending
  simple records.
- **Simple-only filter** to focus on the quick wins.
- **Progress in the status bar**: records reviewed this session vs. remaining.
- Watches the workspace and updates as records change on disk (e.g. after a
  `git pull` or checkout).

Clicking a record opens it with the cursor on the `needs_review` line. The tree
also selects and reveals the active record when you switch editor tabs or
approve a record and move to the next one.

## Requirements

Open a workspace folder that contains records at `data/**/ANCHORE-*.toml`. The
extension activates automatically when such files are present.

## Commands

| Command | Where |
| --- | --- |
| Vuln Review: Refresh | View title bar, Command Palette |
| Vuln Review: Toggle simple-only filter | View title bar, Command Palette |
| Vuln Review: Remove needs_review from current file | Editor title bar on `ANCHORE-*.toml`, Command Palette |
| Remove needs_review | Inline on a record in the tree |
| Remove needs_review from all simple records here | Inline on a group in the tree |

## Installing

There is no Marketplace release. Build a `.vsix` and install it locally:

```sh
npm run package
code --install-extension vuln-data-review-assistant-*.vsix
```

## Development

There are no runtime dependencies. Open this folder in VS Code and press
<kbd>F5</kbd> to launch an Extension Development Host, then open a checkout that
contains `data/**/ANCHORE-*.toml` records in that window.

Run the parser tests with:

```sh
npm test
```

## License

[MIT](LICENSE)
