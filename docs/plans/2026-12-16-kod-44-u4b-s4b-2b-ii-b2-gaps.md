---
title: KOD-44 U4b S4b-2b-ii-b2, the write guard's rows and docs - gaps
type: gaps
date: 2026-12-16
plan: docs/plans/2026-12-14-kod-44-u4b-s4b-2b-ii-a-gaps.md ("Routed (review round 1)"); docs/plans/2026-12-11-kod-44-u4b-s4b-2b-i-gaps.md ("Routed, as ruled"); grove#53 and grove#54 ("Known, not fixed here")
base: cc43648 (version bump over main 7df45d3)
---

# S4b-2b-ii-b2 gaps: rows and docs, as ruled

**Buildable with this file; the scope is the lead's, settled.** Rows and docs only: no production code changes, only comments under `skills/`. Every existing row keeps its verdict. Each code fail-open found goes to S4b-2b-ii-b1, named, not fixed. Out: every code close, #4's residue among them (ruled: named, closed in ii-b1); any dedupe of the `=(` copies.

## Rows (`test/supervision-review-reads.test.ts`; `test/supervision-receipt-check.test.ts` for `shellUses`)

Each row is shown to guard its branch: mutate that branch, run the row red, restore, and match `shasum`. A row that pins behaviour need not be red at base.

| Item | Row (cwd `<root>` unless named) | Branch, and its mutation |
| --- | --- | --- |
| 2b-i: `eval` in `eval` | void, cwd `<root>/a/b/c`: `eval 'eval "cd .."'` three times, then `rm -rf skills` | `movesIn`'s `isEval` half: drop it |
| 2b-i: env's lone `-` | void: `env - -S 'rm -rf skills'` | `runnerOptions`' lone `-` skip (`dash`): drop it |
| 2b-i: leading setting, uncounted move | void, cwd `<root>/a/b/c`: `for i in 1 2 3; do cd ..; done; F=x true` | the uncounted test's spread: `[...settings[at], ...words.slice(1)]` to `words.slice(1)` |
| 2b-i: `=(` at line start | void: `=(rm -rf skills)` alone | the word-starting `=(` branch at index 0 |
| 2b-i: `/tmp` rows, cwd | not void, cwd the skill root's parent (as `/tmp` is on Linux CI): a writer of relative and `/tmp/…` words | a control, no mutation: a cwd above the skill voids nothing alone |
| 2b-i: `/tmp` rows, words | void, cwd `/tmp`: twins of the over-void rows whose operand is `/tmp` (`env -C`, `env --chdir=`, `tmux new-session -c`), operand `/Users/maintainer/x` | each branch (`env -C`, tmux's `-c` with `new-session`): drop it. On Linux the word `/tmp` names the skill root's parent and voids alone, so the originals are vacuous there; they stay, unchanged |
| `continues()` open quote | void: `cat <<EOF 'x` + `'; rm -rf <root>/skills` + `EOF` + `# '`, an operator line that leaves a quote open, whose kept text still closes it | `return quote !== ""` to `return false` |
| foreach mask | void, cwd `/tmp`: `echo foreach SECONDS` | `assignedNames`' foreach branch to `[]`. Its `(`-list half is unreachable: `foreachList` voids on the same test |
| row 1581 | void: `cat <<\\\` + `rm -rf <root>/skills` + `\\`, a line-end backslash the older reading cannot take (so `continues` does not void it first) | `delimiterAt`'s line-end backslash: drop `sure = false` |
| short loop body | `shellUses` names `git` in `for i (1) git status` and `gh` in `select x (a b) gh pr view` | the list close's `next()`: drop it. The void verdict cannot isolate the body: the list voids the line (d2a47b8) |

Where a planned line does not isolate its branch, probe in node for one that does; if none exists, say so with the probe.

## Comments (`docs(supervision-setup):`)

- `relativeWord`'s header names a short option's attached value (#9).
- `oldDelimiterAt`'s header: main's reading is kept for the delimiter, but main's `<<-` backtrack (`-` read as the delimiter) is not.

## Docs (one `docs:` commit)

- **The three saved diffs** (review Apply edits the lead kept outside the repo), applied where they still fit:
  - the 2a plan: :17 gains "(Widened in Review round 1 #1: any command whose words held a substitution voids, and so does a line that is only a substitution.)"; :36 names eight builtins (adding `bye` and `logout`) and says a substitution in any command's words voids it, as does a line that is only one; :47's "A1 voids substituted reads" becomes "A1 voids any command a substitution feeds";
  - README's code-runner bullet adds tmux's own `-c` to the runners read as running code;
  - the 2b-ii-a plan :84's "listed below" becomes "listed in the Review round 1 table above".
- **Forward pointers, no rewrites:** the b1 gaps file's E1 (closed by 2b-ii-a #4, residue to S4b-2b-ii-b1) and E2 (to S4b-2b-ii-b1); the same on the 2a plan's :61; the 2b-i plan's #4 `tmux -c` points at its round 1 row (d1ba697).
- **2b-ii-a plan:** the void-rate section names the corrected pairs (#2 4e64d43 then d020bda, #10 979218f then d2a47b8) and the per-read check; Fixes points at Review round 1; a Size line notes the real diff; a correction line on :55/:59 for `<<-`.
- **README write-guard text:** `=( )` is read where it starts a word, not right after a `<` or `>`; the integer-special test reads read-only commands too (`grep "status="`, `COLUMNS=200 git log`), an accepted over-void; the older delimiter reading is kept except main's `<<-` backtrack.
- **Known gaps:** E2 (`command python3 - < f`, `timeout 60 bash < f`); #4's residue with its shape and an example (with `typeset -i FOO` from a startup file, `read x < f; FOO=x+0`; a lowercase integer, `foo=x`), closed in code by S4b-2b-ii-b1 (a `typeset -i` on the line itself already voids); `<<-` (S4b-2b-ii-b1); tmux `new-session` with no command; `heredocCommands` dropping `loops` (a bullet only if a node probe finds a line it lets keep the read: a `$` in an unquoted body voids first); `<=(`/`>=(` (a node probe at `cc43648`: `cat <=(rm -rf skills)` keeps the read even with no redirect before it, while `cat < =(…)` voids); CDPATH, `auto_cd`, `cdable_vars`, `trap` (with a node probe) and `alias`; the "So does" wording; the glob-qualifier headline against the short-list void. Each only where not already there; "absolute paths" (README:491, :729) is checked, ii-a fixed it.

## Routed (not built here)

- **Maintainability, for ii-b1/b3:** `shell-uses.mjs` (869 lines) and `review-reads.mjs` (1271) are large, and the `=(` handling has three copies in `scan` (array word, word start, the redirect forms). No dedupe here.
- Any code fail-open a probe finds goes to S4b-2b-ii-b1, with its node probe. Found by this slice's probes and named in Known gaps before the review pair, as the lead ruled: `cat <=(…)`/`>=(…)` with no earlier redirect (broader than grove#53's "after a redirect" note), `trap`, `alias`, `auto_cd`, and `tmux new-session -d`.
- **Outside the lead's scope quote, so not built here and left for the lead to route:** 2b-ii-a round 1's 20000-word `RangeError` (fails closed), whitespace delimiters (`\f`, U+00A0), `for i do cmd; done`, zsh's brace-form `case` body, and the `\UFFFFFFFF` guard row.

## Verification

`npm run typecheck`, then `npx vitest run test/supervision-*.test.ts` (foreground). Never the whole suite; no timeout changes. A red that also fails at `cc43648` is pre-existing: reported, not fixed.

## Rows shown red (hand-back)

From review round 1's testing pass, at `fb9e0e1`: each mutation was applied in a scratch clone and reverted, and each failed only the rows named.

- `eval` in `eval`: `movesIn`'s `isMove(word) || isEval(word)` to `isMove(word)`; its row red.
- env's lone `-`: `runnerOptions`' `if (word === "-" && dash) continue;` deleted; its row red.
- Leading setting: `[...settings[at], ...words.slice(1)]` to `[...words.slice(1)]`; its row red.
- `=(` at line start: `i === 1 ||` dropped from `scan`'s word-starting `=(` branch; its row red.
- `continues()` open quote: `return quote !== ""` to `return false`; its row red.
- Row 1581: `delimiterAt`'s `sure = false` dropped in the line-end branch; its row red.
- foreach mask: `assignedNames`' foreach branch to `return []`; its row red.
- `env -C`/`--chdir` twins: `codeOf`'s `C` option check deleted; both env rows red, the tmux row green.
- tmux `-c` twin: `codeOf`'s tmux `-c` test dropped; the tmux row red, both env rows green.
- Short loop body: `scan`'s list close `next()` made a no-op; both `shellUses` rows red.
- The `/tmp` cwd control: a pin with no branch, so no mutation.

## Void rate (hand-back)

**Rows/docs only: expect 82/733 unchanged.** No code path changes, so no read changes verdict; the lead measures at the head beside `cc43648`.

**Size (estimate):** code comments ~6 lines, tests ~30, README ~30 net, plans ~70.
