# Changelog

## 0.7.1 - 2026-12-21

- `a` also quotes a mouse text selection in fullscreen mode (the renderer's active
  selection), not only the `V` keyboard selection. `A` still reads the clipboard only.
- The mouse selection is dropped after `a` consumes it and on page switch or resize, so
  stale screen rows cannot be quoted, and a whitespace-only selection reports it instead
  of opening the input unquoted.

## 0.7.0 - 2026-12-21

- `a` asks quoting the `V` line selection when one is active, and quotes nothing
  otherwise (it no longer falls back to the clipboard).
- `A` asks quoting the clipboard only: a `V` selection is ignored, and an empty
  clipboard still reports it instead of opening the input.

## 0.6.0 - 2026-12-19

- Renamed from `pi-latest-output-pager` to `pi-answer-pager`: the package pages
  through assistant answers and asks follow-ups about them, not just the latest output.
  Commands and shortcuts are unchanged.

## 0.5.0 - 2026-12-19

- `V` starts a keyboard line selection in the pager; `j`/`k`, paging and `G` move
  its end, `y` copies the blockquote, `a` asks quoting the selection.
- `A` asks quoting the selection, or the clipboard when there is no selection;
  the clipboard is copied into a Markdown blockquote above the question.
- Clipboard reads only try the platform's own helper, so a missing or wedged
  helper cannot stall the TUI.

## 0.4.1 - 2026-12-17

- Publish to npm via trusted publishing (OIDC) from GitHub Actions on `v*` tags.

## 0.4.0 - 2026-12-17

- `/latest-output --leaf` opens the pager at the `/utree` leaf you are on; the
  `Option+Cmd+Up` shortcut now runs it.
- Removed `/latest-output-answers` (folded into `/latest-output --leaf`) and the `/answers`
  alias (use `/history-all-sessions`, or `/ans`).

## 0.3.0 - 2026-12-17

- Pages follow `/utree` reading order; `←`/`→` walk through the session's history.
- A new answer is appended as the last page while you read, and the page in front of you
  keeps its content and number.
- `e` expands the question header to the full question; `Esc` collapses it again.
- The auto-opened pager no longer holds the turn boundary, so a follow-up asked inside it
  starts without quitting the pager.

## 0.2.0 - 2026-11-19

- Follow-up questions asked from an older page land under the answer they were asked from.

## 0.1.1 - 2026-11-13

- Clipboard copy hardening, prune an unused cache field, tighten docs and CI.

## 0.1.0 - 2026-11-13

- First release: less-like pager for assistant output with follow-up questions.
