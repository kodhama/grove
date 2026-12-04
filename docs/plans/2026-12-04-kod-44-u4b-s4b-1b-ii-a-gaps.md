---
title: KOD-44 U4b S4b-1b-ii-a, fail-closed hardening - gaps
type: gaps
date: 2026-12-04
plan: docs/plans/2026-12-03-kod-44-u4b-s4b-1b-i-gaps.md (D3, D3a, D3b; O6, O9)
base: ab437b9 (version bump over main 4f24011)
---

# S4b-1b-ii-a gaps: what the 12-03 and 12-04 rulings leave open

**The unit is buildable with this file.** The rulings fix the scope: the four P2s from 1b-i's final re-check, and O6/O9 (allowlist `cd`, `pushd`, `popd`, plus `2>/dev/null` and `2>&1` on allowlisted commands), with the void rate measured before and after. It is fail-closed only and credits nothing. O7, chunked reads, the D2 OR, the `commandTexts` wrapper and the Size-section text are 1b-ii-b's. There are no S4 plan edits.

## Files

- `skills/supervision-setup/scripts/shell-uses.mjs`: `readHeredocs` (`:248-272`), `scan` (`:399`, `:411`, `:487`, `:499`, `:535`) and `shellCommands` (`:600`). This file only adds inputs to `closed`. `closed` is read only by `writes()`, so the CLI uses and the receipt-check tests are unchanged.
- `skills/supervision-setup/scripts/review-reads.mjs`: `READ_ONLY` (`:281`), `readsOnly` (`:310`), `namesFile` (`:344`) and `writes` (`:359`).
- `README.md:406-409`: add the new read-only forms to the list.
- Tests: `test/supervision-review-reads.test.ts`, in the `written` tables (`:1317`, `:1347`).

## Design choices the source leaves open

- **E1. Dot segments (P2 #1).** In `namesFile`, normalize a relative path (`posix.normalize`) and strip its leading `./` and `../` segments before the suffix test. A tail that is empty, `.` or `..` takes no suffix test; it is only resolved, as in E2. This catches an `apply_patch` or `FileChange` path like `./skills/x/SKILL.md` given with no cwd, and `../SKILL.md` after a `cd`.
- **E2. `cd` is tracked, as a union, not in order.** Tracking in order is not cheap: `||`, subshells, `$(…)` and loops would all need modelling. The union is cheap, and it is a superset of every order.
  - **Bases:** the item's cwd, plus each literal `cd` or `pushd` operand on the line, resolved against every base found so far.
  - **Resolving words:** a relative word of a non-read-only command is resolved against each base, so `cd <dir>/references && rm -rf ..` voids the read.
  - **`popd`** adds no base: a fresh `zsh -lc` stack holds only bases already in the union.
- **E3. A `cd` must not open a hole that its own word used to close.** Today `cd <skill dir>` voids the whole line, so a write that follows it is caught either way. After this unit, any non-read-only command on the line voids the read when either of these holds:
  - a `cd`/`pushd` operand resolves to the skill folder or a folder above it;
  - or the operand is unknown: it expands (`$`, glob, `~`), it is `-`, it is missing (HOME), or there are two operands (zsh's `cd old new`).
  - This catches indirect writers run in that folder (`cd <skill dir> && git stash`). It also closes a hole that exists today: a bare `cd` followed by a relative write, since HOME is above the skill. **Residual:** a literal descending `cd` repeated in a loop is not modelled. Today's code misses it too.
- **E4. The stderr forms.** `readsOnly` drops a word only when it equals `2>/dev/null` or `2>&1` exactly. It then applies today's `>` test to what is left. The scan keeps `2>/dev/null` and `2>&1` as single words (the `&` after `>` splits nothing). So `2>/dev/nullX`, `2>&1>P`, `2>&1 >P`, `>/dev/null`, `&>/dev/null` and the spaced `2> /dev/null` all still void. `rg` still needs `--no-config`. A loop's `done 2>/dev/null` still voids through `lost`, since a loop is no allowlisted command.
- **E5. Heredoc doubt (P2 #2).** `readHeredocs` returns `unsure`, and `heredocCommands` passes on its body's `unsure`. It is true in either case below, and `closed` is then false:
  - an operator taken through the trim fallback (`:260`, a near-miss terminator);
  - or an operator whose line holds a `#`, a quote or a backtick before it, so that it may sit inside a comment or a quote.
  - Quoted `<<` is the same failure as the commented one, so it is included. The lead can strip it. `cat <<'EOF'` is unaffected, since its quote comes after the operator.
- **E6. `()` anywhere (P2 #3).** `scan` sets a flag on an unquoted `(` that `EMPTY_PARENS` matches, in the branches at `:487` and `:499`, and on a `FUNCTION` match that holds `(` (`:399`). The flag makes `closed` false. A quoted `()` (`grep 'f()' P`) is text and is not flagged. A named `f() { … }` definition and `local a=()` now void as well; both are rare in review reads.
- **E7. Attached redirects (P2 #4).** Tests only. They pin the `word.split(/[<>|&]+/)` part split at `review-reads.mjs:369`.

## Tests first (each red alone when its fix is reverted)

| Fix | Guarding test (`written` table) | Kind |
| --- | --- | --- |
| E1 | void: `apply_patch` `*** Update File: ./skills/ce-code-review/SKILL.md`, with no cwd | red now |
| E2 | void: `cd <dir>/references && rm -rf ..` (E1 cannot catch it: its tail is empty) | red once `cd` is listed |
| E3 ancestor | void: `cd <dir> && git stash` | red once `cd` is listed |
| E3 unknown | void: `cd $SKILL_DIR && git stash`; void: `cd && rm -rf <relative path to the skill from HOME>` | red once `cd` is listed (first); red now (second) |
| cd list | not void: `cd <dir> && sed -n '1,200p' SKILL.md`; `pushd <dir> && cat SKILL.md && popd` | red now |
| E4 allow | not void: `ls <dir> 2>/dev/null`; `cat <file> 2>&1 \| head` | red now |
| E4 boundary | void: `ls <dir> 2>/dev/nullX`, `cat x 2>&1>P`, `cat x 2>/dev/null >P`, `rg x P 2>/dev/null` | pins; green before and after |
| E5 comment | void: `cat /dev/null # <<true\nprintf forged > P\ntrue` | red now |
| E5 trim | void: `cat <<EOF\n$(echo x > P)\nEOF ` (trailing blank) | red now |
| E6 | void: `cat /dev/null; () { tee P </dev/null; }`; not void: `grep 'f()' P` | red now (first) |
| E7 | void: `echo x >P`, `echo x 2>P`, `cat x >>P` | red when `:369`'s split is removed |

- The E2 and E3 rows are written first and committed with the allowlist change, which turns them red. Each then goes green with its own fix.
- The hand-back names one guarding row per fix, for hq-resume-lead's re-open at 1b-ii's acceptance.

## Verification

- `npm run typecheck` and `npm test` pass.
- For each fix, revert it alone and run the table: its own rows go red.
- The gate's `nonTestLines` count is reported before review.

## Void-rate measurement (hand-back only, not shipped)

**How the 8% was measured.** 1b-i's first doc review (`ce-doc-review` run `20261203-075709-d26f79ba`, feasibility persona) reported it. The persona ran the landed `writes()` from **5e34852**, the 1b-i head before its first fix pass, over the local Codex rollouts that read ce-code-review or ce-doc-review: **62 of 744 reads voided**.
- 50 of the 62 came from an expanding word (`$`, glob, brace) in an unrelated earlier command.
- Most of the other 12 came from `find`, `nl` or `2>/dev/null` naming the skill folder.
- The persona's script was not saved. What counted as one read, and how it was de-duplicated, is not recorded. The second doc review (`20261203-084851-aba1b18b`) did not re-measure.

**Method.** A throwaway `void-rate.mjs`, kept in a scratch folder outside the repo.
1. Extract each code snapshot with `git archive <sha> skills/supervision-setup/scripts | tar -x -C <scratch>/<sha>`. The snapshots are 5e34852 (the baseline, to reproduce 62/744), 4f24011 (before) and the final head (after).
2. For each `~/.codex/sessions/**/rollout-*.jsonl` whose mtime is at or before a pinned cutoff, call that snapshot's exported `readReviewReads([], { rollouts: [file] })`.
3. A read is a review with a `skillFile`, whose `skill` ends with `ce-code-review` or `ce-doc-review`. De-duplicate reads across roots by `reviewKey`, and count those with `skillWritten`.
4. Run two cutoffs: `2026-12-03T08:05Z`, the baseline corpus, and the run's own time. Record both.
5. Print the count per snapshot, and the voided reads by rollout for a spot check.

If 5e34852 does not reproduce 62/744, the hand-back says so and reports the method's own baseline.

## Size

| Part | Base lines (est.) |
| --- | --- |
| `shell-uses.mjs` (E5, E6, with comments) | ~22 |
| `review-reads.mjs` (E1-E4, with comments) | ~40 |
| README | ~3 |
| This file | ~90 |

**Code and README come to ~65 base, ~130 at 2x. With this file, the total is ~155 base. Neither passes 300.**

## Open

- **Q1. E3 voids on an indirect writer only when a `cd` reaches the skill.** An item whose own cwd is at or under the skill stays an O11 residual, as today.
- **Q2. `>/dev/null` and a loop's `done 2>/dev/null` still void.** The ruling names only `2>/dev/null` and `2>&1` on an allowlisted command. If the measurement shows these dominate, the lead rules at 1b-ii-b.
- **Q3. No coupling to 1b-ii-b found.** O7 (code inside a word) is untouched. E2's bases resolve whole words only.
