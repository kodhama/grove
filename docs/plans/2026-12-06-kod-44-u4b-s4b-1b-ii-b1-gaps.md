---
title: KOD-44 U4b S4b-1b-ii-b1, the write guard - gaps
type: gaps
date: 2026-12-06
plan: docs/plans/2026-12-04-kod-44-u4b-s4b-1b-ii-a-gaps.md; docs/plans/2026-12-03-kod-44-u4b-s4b-1b-i-gaps.md (O7, O8, O10, O11)
base: 023a18f (version bump over main 873f865)
---

# S4b-1b-ii-b1 gaps: what the 12-05 rulings leave open

**The unit is buildable with this file.** Scope as ruled: 12a, O7, O10, chunked reads and the Known-gaps bullets true today. It is fail-closed only and credits nothing. There are no S4 plan edits. 12a was named as a pre-existing residual in 1b-ii-a's fix brief but left off #50's follow-up list.

## Files

- `skills/supervision-setup/scripts/review-reads.mjs`: `readsOnly` (`:323`), `namesFile` (`:359`), `writes` (`:407`, guard at `:419`), `reviewsIn` (window at `:479`).
- `skills/supervision-setup/scripts/shell-uses.mjs`: `scan` (`:293`; `add` `:318`, `push` `:348`, the `[[` test in `reserved`) and `shellCommands` (`:606`). As in 1b-ii-a, it only adds inputs to `closed`, which only `writes()` reads.
- `skills/supervision-setup/scripts/codex-uses.mjs`: `resolvedFile` (`:129`).
- `README.md`: the write-guard text (`:404-416`) and Known gaps (`:550`).
- Tests: `test/supervision-review-reads.test.ts`, the `written` tables (`:1317`, `:1383`).

## Design choices the source leaves open

- **12a has two arms, because the scanner moves expansions out of words.** At 023a18f, `head -n $((x)) f` scans as `head -n f`: `$((`, `$(` and backticks open frames, and arithmetic text belongs to no command. A word test alone misses the ruling's own `head` example.
  - **A1, `readsOnly`:** a word holding `$` or a backtick makes the command not read-only, whatever its quoting (`shellWords` keeps no quote state). The command's words then face the usual tests, and `EXPANDS` voids it. This catches `cat ${(e)payload}` and `ls ${(e)payload}`.
  - **A2, text no command holds:** `closed` goes false when the scan drops text holding `$` or a backtick (a `for` list, a `case` word, `[[` text), opens an arithmetic frame (`$((`, `((`) or a `[[` test, or skips a `NAME=value` setting holding `$` or a backtick. `writes()` also voids a `let`, `test` or `[` command, an `integer` or `float`, and a `typeset`-family command with an `-i`, `-E` or `-F` flag. Arithmetic evaluates a runtime value, so `read x < f; (( x ))` can run code with no `$` on the line.
- **O7. A shell's `-c` code is re-parsed. Other interpreters' code gets a substring test.**
  - Extract `writes()`'s command branch into `lineWrites(line, cwd, file, depth)`. For `bash`, `sh` or `zsh` with an option matching `/^-[^-]*c/`, each later non-option word is re-run through it from every base. Past depth 3 it returns true.
  - Every `INTERPRETERS` command (shells too) voids when a word contains the skill folder's path, its name or `SKILL.md`.
  - Re-parsing catches relative writes that the substring misses (`bash -lc 'rm -rf skills'` run in the skill's root; the same `rm -rf ..` run in `references/` is also caught by O10). Both tests add to the outer word tests and relax none of them.
  - **Residual, for Known gaps:** code that builds the path (`'SKI'+'LL.md'`, `path.join`), inline code of commands outside `INTERPRETERS` (`perl -e`, `ruby -e`), and a script file's contents.
- **O10. `namesFile` tests "under `dirname(file)`".**
  - Realpath test: `real` is the folder or under `${folder}/`, or a folder above the file, as today.
  - Suffix test: a relative tail also names the folder when its leading segments equal the folder's trailing segments (`ce-code-review/references/x.md`). Today's `file.endsWith('/' + tail)` stays.
  - `shellBases`' `reaches` widens with it.
  - **A new file under a symlinked folder:** `resolvedFile`'s catch realpaths the nearest existing ancestor and appends the rest. Voiding every unresolvable path instead would void too much.
  - **Residual:** a bare relative path naming no folder segment, with no cwd (`references/x.md` in a cwd-less `apply_patch`).
- **Chunked reads: any skill use in the thread (the conservative choice).** After the loop in `reviewsIn`, find the last Codex review with `skillWritten`. Every Codex review before it is set `skillWritten` too. Claude records carry no `skillWritten` and are untouched. The refusal text stays `skill file written before its use`.
- **README.** The write-guard text gains the `$` and backtick rule, A2's forms, inline code and "under the skill's folder". Known gaps gains these bullets:
  - O8: the window never sees the author's thread or the parent thread.
  - The indirect writers: `git checkout`, `patch <`, plugin updates.
  - A symlinked rollout name that escapes the D4 tag.
  - GRO-84: a late 👍 credits a newer head.
  - O7's residual.
  - Not the `--carried` unlock or the credit text: those are b3's.
- **GRO-92 ride-along: apply as is.** `review2-doc-applied.diff` passes `git apply --check` on 023a18f's blob (`7df09df`). The rows it names exist (`:1347-1349`, `:1371`). It is docs only, about 4 lines.

## Tests first (each row isolating: red with its own fix reverted, no other arm holding it)

| Fix | Guarding row (`written`) | Kind |
| --- | --- | --- |
| A1 | void: `cat ${(e)X}`; pins: `payload='$(printf forged > P)'; cat ${(e)payload}`, `ls ${(e)payload}` | red-first |
| A2 dropped | void: `for f in ${(e)X}; do :; done` | red-first |
| A2 setting | void: `x=${(e)X}; true` | red-first |
| A2 arithmetic | void: `read x < /tmp/pl; head -n $((x)) f`; `read x < /tmp/pl; (( x ))`; pin: the ruling's `x='a[$(…)]'; head -n $((x)) f` | red-first |
| A2 test, let | void: `read x < /tmp/pl; [[ x -gt 0 ]]`; `read x < /tmp/pl; let x` | red-first |
| O7 substring | void: `python3 -c "open('<file>','w')"`; `node -e "…writeFileSync('<dir>/references/x.md')"`; not void: `node -e "console.log(1)"` | red-first |
| O7 re-parse | void: `bash -lc 'rm -rf skills'`, cwd `<root>` (the skill's root); pin: `bash -lc 'rm -rf ..'`, cwd `<dir>/references` (O10 also holds it) | red-first; pin |
| O10 realpath | flip `not void: a write to another file` (`<dir>/other.md`) to void; not void: `sed -i … <dir>-x/a.md` (no `/` slip) | red-first; pin |
| O10 suffix | void: `apply_patch` adding `ce-code-review/references/new.md`, no cwd | red-first |
| O10 symlink | void: `touch <root>/link/references/new.md`, `link` → `<dir>` | red-first |
| Chunked | void: chunk 1, `sed -i` on the file, chunk 2 (first record); any skill: read B, write A, read A (B's record) | red-first |

## Verification

- `npm run typecheck`. Then the targeted file: `npx vitest run test/supervision-review-reads.test.ts test/supervision-receipt-check.test.ts`. `resolvedFile` is shared, so its tests run too. Then `npm test` once.
- Revert each arm alone and run the table: only its own rows go red.

## Void rate (hand-back only)

**b1 will raise it.** A1 voids `sed -n '200,$p' SKILL.md`, and the use's own line is in its window. O10 voids running a skill's own `scripts/`. Chunking spreads a void to earlier reads.
- Extract with `git archive <b1 head> skills/supervision-setup/scripts | tar -x -C <void-rate dir>/<sha>`. Also extract 873f865.
- Run `SNAPSHOTS=4f24011,873f865,<sha> node void-rate.mjs ~/.codex/sessions 2026-12-03T08:05Z 2026-12-04T07:30Z`: the same corpus and cutoffs, 733 reads.
- Report `<sha>` beside 10.0% at 4f24011, with the newly voided reads by arm (spot-check their lines).

## Size (measured at c976fe5, `git diff --numstat 873f865..c976fe5`)

| Part | Lines |
| --- | --- |
| Code: `review-reads.mjs`, `shell-uses.mjs`, `codex-uses.mjs` | +114 / -39 |
| README | +43 / -12 |
| Plans: this file, plus the GRO-92 lines | +93 / -2 |
| Tests | +57 / -1 |

The estimate of ~105 code plus README was low: they came to 208 lines at the gate's count. The build did not stop at the A2 rule: A2 came to 21 non-comment lines, under ~25.

## Review round 1: deferred to the next slice, before credit

Ruled (b): the docs name these now; the code fixes land with GRO-91, before b3's credit.
- **#3** A wrapper before a shell, an interpreter, `let`, `test`, `integer`, `float` or an arithmetic `typeset` (`nohup`, `exec`, `command`, `builtin`, `timeout`, `nice`, `sudo`, `noglob`) hides it from O7 and A2: both test only a command's first word.
- **#2** zsh builtins that evaluate math are not on the arithmetic list: `shift`, `printf %d`, `return`, `exit`, `break`, `continue`, `repeat`.
- **#1, #4** Rows: `zsh -c` and `sh -c`, three nested shells not void, and `runsCode`'s fallback with no known skill file.
- **#5** A shell's `-c` re-parse also reads `$0` and the positional words as code, so `bash -c '…' test` voids. Kept as an over-void.

Re-check (at 20d1135) found two more in b1's classes, named in Known gaps; their code fixes join #3 and #2:
- A `$( )` or backtick inside a read-only command's words is lifted out before A1's `$` test, so `sed -n $(cat /tmp/flags) 1p SKILL.md`, run in the skill's folder, keeps the read.
- `eval`'s quoted code is not re-parsed (O7 covers `-c` shells only).

Re-check 2 (at 1ec5a38) found one more, from 1b-ii-a and named in Known gaps: `chdir`, `builtin cd` and `noglob cd` add no base (`MOVES` is `cd` and `pushd` only), so `chdir <dir> && rm -rf ../../skills` keeps the read. It goes to the slice after 2a (with GRO-91).

Two of GRO-91's shell-reader forms still hide a writer at 20d1135 and are named in Known gaps: an escaped `<<` and zsh's `=( )`. The arithmetic `<<` (`$((1<<n))`) now voids through A2 core. Their fix stays with GRO-91.

Also deferred: the D2 OR, O11's two `source` residuals and refusing `source` under `--checkout` go to the trust-form slice; the `commandTexts` wrapper inlining goes to the credit slice.

2a's review round 1 found two more, for the slice after 2a:
- **E1** Assigning a zsh integer special such as `SECONDS=x` evaluates arithmetic, so `read x < f; SECONDS=x` keeps the read. (Later: S4b-2b-ii-a #4 closed the listed specials, `docs/plans/2026-12-14-kod-44-u4b-s4b-2b-ii-a-gaps.md`; the rest, an arithmetic-operator value such as `FOO=x+0` and lowercase integer names, is under README Known gaps, for S4b-2b-ii-b1.)
- **E2** A stdin interpreter behind a wrapper (`command python3 - < f`, `timeout 60 bash < f`) keeps the read. Only a first-word interpreter given `-` or no script is caught. (Later: routed to S4b-2b-ii-b1, named in README Known gaps; `docs/plans/2026-12-16-kod-44-u4b-s4b-2b-ii-b2-gaps.md`.)

## Open (conservative choice taken)

- **Q1.** A2 goes past the ruling's literal 12a, which covers read-only words only. Taken: in, because the ruling's own `head -n $((x))` needs it. The lead may move the `let`/`test`/`typeset` arm to the expanding-words slice.
- **Q2.** A1 voids `$` as a sed line address (`'200,$p'`), even when that line is the read itself. Taken: void, as ruled. The expanding-words lever can free it.
- **Q3.** Chunked reads apply to any skill, not the same `skillFile`. Taken: any skill.
- **Q4.** Shells get both the re-parse and the substring test, so `bash -c 'cat …/SKILL.md'` voids. Taken: void.
