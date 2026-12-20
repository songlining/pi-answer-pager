# pi-answer-pager

A [pi](https://pi.dev) extension that opens assistant output in a `less`-like pager, so long
answers can be read, searched and scrolled without the terminal's scrollback, and browsed
back through the session's history with the arrow keys.

It also lets you ask a follow-up question from inside the pager, without quitting the page
you are reading.

```
┌────────────────────────────────────────────────────────────────┐
│ 03. Why does the Terraform plan show a diff on the tags? [3/7] │
│ ← prev • -> next • a ask • e question • q quit                 │
├────────────────────────────────────────────────────────────────┤
│ The plan shows a diff because ...                              │
└────────────────────────────────────────────────────────────────┘
```

## Install

```bash
pi install npm:pi-answer-pager
```

Or install straight from git:

```bash
pi install git:github.com/songlining/pi-answer-pager
```

Pin a release with `@v0.6.0` on the end, or install into a single project with `-l`.
On npm the package is tagged `pi-package`, so it is listed in the [Pi package gallery](https://pi.dev/packages).

## Commands

| Command | What it does |
| --- | --- |
| `/latest-output [--leaf]` | Open the latest assistant output in the pager, with the rest of this session's questions and answers as pages (`--leaf` opens at the `/utree` leaf you are on instead of the latest reply) |
| `/latest-output-auto [on\|off]` | Toggle auto-opening the pager after a long reply (default: on) |
| `/history-current-session` | Pick one of this session's questions, read its answer in the pager |
| `/history-all-sessions [--all] [--sessions]` | Cross-session: pick a question from any session in this project (`--all` = every project, `--sessions` = pick a conversation instead of a question) |
| `/ans` | Alias for `/history-all-sessions` |

`/history-all-sessions` is deliberately project-wide, not session-wide; the session-scoped
variant is `/history-current-session`. The current-session pagers follow `/utree` reading
order and open where you are; the cross-session pager is still newest-first, because those
pages come from many session files.

## Shortcuts

| Key | Action |
| --- | --- |
| `ctrl+alt+up` | Open this session's answers in the pager, starting at the leaf you are on (runs `/latest-output --leaf`) |

The shortcut is registered as `ctrl+alt+up` on purpose. Through Ghostty
(`macos-option-as-alt`) plus tmux there is no kitty keyboard protocol, so Option+Cmd+Up
arrives as the legacy `CSI 1;7A`, whose modifier bits decode as alt+ctrl — that is the
sequence pi-tui actually matches. With a kitty-protocol terminal and no tmux in the way,
rebind it to `alt+super+up` if you prefer.

## Keys inside the pager

| Key | Action |
| --- | --- |
| `←` / `→` | Previous / next answer, in `/utree` reading order (`←` goes back through the history before the page you opened on) |
| `Space`, `PgDn`, `ctrl+f` | Page down · `b`, `PgUp`, `ctrl+b` page up |
| `ctrl+d` / `ctrl+u` | Half page down / up |
| `j` / `k` / `↓` / `↑` | One line down / up (`Enter` also scrolls down one line) |
| `g`, `gg`, `1G` | Top · `G` bottom · `40G` line 40 |
| `3j`, `2ctrl+d`, `3Space` | Count prefixes work on `j k Space b ctrl+d ctrl+u` |
| `/` `?` `n` `N` | Search forward / backward, next / previous match |
| `a` | Ask a follow-up question without leaving the pager (quotes the active selection — the `V` keyboard selection, or a mouse selection in fullscreen mode — otherwise quotes nothing) |
| `A` | Ask a follow-up quoting the clipboard only (copy the text first — dragging in the pager copies it) |
| `V` | Start/stop a line selection; `j`/`k`, paging and `G` move its end · `y` copies it as a blockquote |
| `e` | Expand the question header to the full question · `Esc` collapses it again |
| `c` | Copy the current page to the clipboard |
| `q`, `Esc`, `ctrl+c` | Quit (`Esc` cancels a `V` selection or collapses an expanded question first; `ctrl+c` still quits) |

Shift and ctrl variants of `PgUp`/`PgDn` are accepted too, because Mac keyboards send
`Fn+arrow` for them.

## Expanding the question

The header shows the question that produced the answer, truncated to 160 characters so the
answer keeps most of the screen. Press `e` to toggle it between that label and the full
question — expanded, it wraps across as many header lines as fit — and `Esc` to collapse it
back. `e` does nothing on a page with no question attached (a session-label page from
`/history-all-sessions --sessions`, or a reply whose question is unknown).

The expanded header is capped so it can never push the answer off screen: if a pasted
question wraps past the terminal, the last header line is cut with `…`. `Esc` keeps its
usual meaning — collapse when expanded, quit otherwise — and while a follow-up prompt or a
search is open, `Esc` still cancels that first.

Switching to another page with `←`/`→` collapses the header again.

## Follow-up questions from inside the pager

Press `a` while reading:

```
│ Ask a follow-up — Enter sends it without leaving the pager · Esc cancel  │
│ > why does that only happen on the second apply?_                       │
```

`Enter` sends it as an ordinary user message and the pager stays exactly where it is.
The question is queued as a follow-up if a turn is still running. When the answer
finishes it is appended as the last page: the page you were reading keeps its content and
its number, and `→` shows the new answer — the status line says "New answer added — press
-> to read it".

If you asked while reading an older page, the question is attached to that page's answer:
the pager moves the session leaf there first (no branch summary), so the message becomes a
child of that entry and `/utree` shows it nested under the answer it is about, instead of at
the bottom of the branch.

The question falls back to the end of the branch, and the status line says so, when the pager
cannot move the leaf: a turn was still running, or the pager was auto-opened after a turn
without going through a command. Pages that come from another session file have no entry in
this tree, so they always append at the tip.

The `Option+Cmd+Up` shortcut opens the pager through `/latest-output --leaf` rather than
directly, so a follow-up asked from it can move the leaf too — a shortcut context has no
`navigateTree`, a command context does.

### Quoting a selection with `a`

`a` quotes whatever is selected in the pager, whether by the keyboard (`V`, then `j`/`k`)
or with the mouse (drag-select in fullscreen mode, where the fullscreen TUI renderer owns
the selection). The `V` selection wins when both exist. With nothing selected, `a` opens
the input unquoted. A mouse selection is consumed by `a` and dropped on page switch and
terminal resize, so its screen rows cannot go stale; a whitespace-only selection reports
"Selection is empty" instead of opening the input. Dragging a whole line also picks up the
pager's box border characters.

### Quoting the clipboard with `A`

Copy (or drag-select) the text you want to ask about, then press `A` instead of `a`. `A`
reads the clipboard only and ignores any selection. The
clipboard is turned into a Markdown blockquote, shown in the help line (`Quoting: ...`) so
you can see what will be quoted, and sent above whatever you type:

```
> The plan shows a diff because ...

Why does that only happen on the second apply?
```

The input line only holds your question; the quote is attached on send. `Enter` with an
empty question sends the quote on its own. `Esc` cancels both. `A` is a separate key from
`a` because the clipboard may hold something older than what you meant to quote — an empty
clipboard reports that instead of opening the input.

### Selecting lines with `V`

Press `V` to start a keyboard selection at the top visible line. `j`/`k`, `Space`/`b`,
`ctrl+d`/`ctrl+u`, `g`/`G` and count prefixes move the selection's end (the viewport follows
it, and the bottom line of the page is reachable). Then `a` asks with the selected lines
quoted above your question, `y` copies the blockquote, and `Esc` cancels the selection
without closing the pager. Resizing the terminal or switching pages drops the selection.
The quote is the rendered text, not the raw Markdown source.

Notes:

- The input is a single-line row inside the pager (paste is supported and flattened to one
  line). It is not a second floating overlay, so there is no focus fight with the pager.
- Streaming output is not shown inside the pager; the answer appears when the turn ends.
- `pi.sendUserMessage` is fire-and-forget, so a rejected send cannot be observed by an
  extension. The one case that can be checked up front (no model selected) is reported in
  the help line as "Send failed: ...", and any other failure surfaces in pi's own
  extension error channel behind the pager.

## Auto-open

After a reply that is taller than the terminal, the pager opens by itself. It never replaces
an overlay you already have on screen: if a **pager** is open when a turn finishes, the new
answer is appended to it as the last page instead (press `→`). If a history **picker** is
the open overlay, the answer is only recorded for the next `/latest-output` — the picker
stays as it was. Turn it off with `/latest-output-auto off`; the status line shows
`latest output pager: auto` while it is on.

If [pi-codex-goal](https://www.npmjs.com/package/pi-codex-goal) has an active goal, the
auto-open is skipped so a goal continuation is never left waiting on a modal.

The auto-opened pager is not awaited by the `agent_end` handler. An awaited overlay keeps
the agent run active, which would make a follow-up question asked inside the pager queue as
a `followUp` and only start once you quit it; detached, the run settles and the question
runs in the background, its answer arriving as the last page.

## Publishing

Releases go to npm, which is what makes the package show up in the Pi package gallery.
Publishing uses npm trusted publishing (OIDC) from GitHub Actions, so there is no token or
OTP prompt: bump the version, commit, then tag and push.

```bash
git tag v0.6.0 && git push origin v0.6.0
```

The `publish` workflow runs typecheck + tests, checks the tag matches the `package.json`
version, and publishes from the tag. The npm trust relationship is bound to this repo and
the `publish.yml` workflow file; the workflow's own trigger restricts releases to `v*`
tags.

## Development

```bash
bun install
bun test          # component + end-to-end wiring tests
bun run typecheck
```

The tests live in `extensions/tests/` on purpose: pi auto-loads every top-level `*.ts` in
an `extensions/` directory, so a top-level `latest-output-pager.test.ts` would be loaded as
an extension and break startup on the `bun:test` import. Subdirectories are only loaded
when they contain an `index.ts` or a package manifest.

Debug aid: `touch /tmp/latest-output-pager.log` and the extension appends auto-open and
live-insert decisions to it; delete the file to go quiet again.

## License

MIT
