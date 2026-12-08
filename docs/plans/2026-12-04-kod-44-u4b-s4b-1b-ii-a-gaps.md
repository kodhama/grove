---
title: KOD-44 U4b S4b-1b-ii-a, fail-closed hardening - gaps
type: gaps
date: 2026-12-04
plan: docs/plans/2026-12-03-kod-44-u4b-s4b-1b-i-gaps.md (D3, D3a, D3b; O6, O9)
base: ab437b9 (version bump over main 4f24011)
---

# S4b-1b-ii-a gaps: what the 12-03 and 12-04 rulings leave open

**The unit is buildable with this file.** The rulings fix the scope: the four P2s from 1b-i's final re-check, and O6/O9 (allowlist `cd`, `pushd`, `popd`, plus `2>/dev/null` and `2>&1` on allowlisted commands), with the void rate measured before and after. Review round 1 took `cd`, `pushd` and `popd` back off the list (see the ruling below). It is fail-closed only and credits nothing. O7, chunked reads, the D2 OR, the `commandTexts` wrapper and the Size-section text are 1b-ii-b's. There are no S4 plan edits.

## Files

- `skills/supervision-setup/scripts/shell-uses.mjs`: `readHeredocs` (`:248-272`), `scan` (`:399`, `:411`, `:487`, `:499`, `:535`) and `shellCommands` (`:600`). This file only adds inputs to `closed`. `closed` is read only by `writes()`, so the CLI uses and the receipt-check tests are unchanged.
- `skills/supervision-setup/scripts/review-reads.mjs`: `READ_ONLY` (`:281`), `readsOnly` (`:310`), `namesFile` (`:344`) and `writes` (`:359`).
- `README.md`, the write guard's list: the stderr forms, `cd` not read-only, the 64-base cap.
- Tests: `test/supervision-review-reads.test.ts`, in the `written` tables (`:1317`, `:1347`).

## Design choices the source leaves open

- **E1. Dot segments (P2 #1).** In `namesFile`, normalize a relative path (`posix.normalize`) and strip its leading `./` and `../` segments before the suffix test. A tail that is empty, `.` or `..` takes no suffix test; it is only resolved, as in E2. This catches an `apply_patch` or `FileChange` path like `./skills/x/SKILL.md` given with no cwd, and `../SKILL.md` after a `cd`.
- **E2. `cd` is tracked, as a union, not in order.** Tracking in order is not cheap: `||`, subshells, `$(…)` and loops would all need modelling. The union is a superset of every order, but it is not cheap either: each relative operand resolves against every base so far, so the bases can double per move. E8 caps them.
  - **Bases:** the item's cwd, plus each literal `cd` or `pushd` operand on the line, resolved against every base found so far.
  - **Resolving words:** a relative word of a non-read-only command is resolved against each base, so `cd <dir>/references && rm -rf ..` voids the read.
  - **`popd`** adds no base: a fresh `zsh -lc` stack holds only bases already in the union.
- **E3. A `cd` must not open a hole that its own word used to close.** Today `cd <skill dir>` voids the whole line, so a write that follows it is caught either way. After this unit, any non-read-only command on the line voids the read when either of these holds:
  - a `cd`/`pushd` operand resolves to the skill folder or a folder above it;
  - or the operand is unknown: it expands (`$`, glob, `~`), it starts with `-` or `+`, it is missing (HOME), or there are two operands (zsh's `cd old new`).
  - This catches indirect writers run in that folder (`cd <skill dir> && git stash`). It also closes a hole that exists today: a bare `cd` followed by a relative write, since HOME is above the skill. **Residual:** a literal descending `cd` repeated in a loop is not modelled. Today's code misses it too.
- **E4. The stderr forms.** `readsOnly` drops a word only when it equals `2>/dev/null` or `2>&1` exactly. It then applies today's `>` test to what is left. The scan keeps `2>/dev/null` and `2>&1` as single words (the `&` after `>` splits nothing). So `2>/dev/nullX`, `2>&1>P`, `2>&1 >P`, `>/dev/null`, `&>/dev/null` and the spaced `2> /dev/null` all still void. `rg` still needs `--no-config`. A loop's `done 2>/dev/null` still voids through `lost`, since a loop is no allowlisted command.
- **E5. Heredoc doubt (P2 #2).** `readHeredocs` returns `unsure`, and `heredocCommands` passes on its body's `unsure`. It is true in either case below, and `closed` is then false:
  - an operator taken through the trim fallback (a near-miss terminator);
  - or an operator with a `#`, a quote or a backtick anywhere before it, on its line or an earlier one, so that it may sit inside a comment or a quote. Round 1's F1 (#2): checking only the operator's own line let `cat '\n<<EOF'` hide a writer as heredoc text.
  - Quoted `<<` is the same failure as the commented one, so it is included. `cat <<'EOF'` is unaffected, since its quote comes after the operator.
- **E6. `()` anywhere, and every function definition (P2 #3).** `scan` sets a flag on an unquoted `(` that `EMPTY_PARENS` matches, in its two `(` branches, and on any `FUNCTION` match. The flag makes `closed` false. Round 1's #3: flagging only a definition holding `(` let `function a cat { tee P </dev/null; }; cat` hide `tee` as `cat`'s words. A quoted `()` (`grep 'f()' P`) is text and is not flagged. A named `f() { … }` definition and `local a=()` void as well; both are rare in review reads.
- **E7. Attached redirects (P2 #4).** Tests only. They pin the `word.split(/[<>|&]+/)` part split in `writes()`.
- **E8. A cap on the bases.** `shellBases` stops at 64 distinct bases and returns `reaches`, so the line voids. A chain of relative moves would otherwise grow the union exponentially. Row: void, 12 alternating `cd a`/`cd b` then `touch x`, with a cwd.

## Ruling after review round 1: `cd`, `pushd` and `popd` stay off `READ_ONLY`

Round 1 found 3 fail-opens that listing them opened (#1 `cd ${(e)payload}`, #2 and #3 behind a `cd`), and the void-rate run showed listing them freed 0 of 73 voided reads. So a move's own words void as any command's do, as at base. `MOVES`, `shellBases`, E2, E3, E8 and E4 stay. The two "cd list" rows flip to void, relabelled as base behaviour.
- E3's expanding-operand arm no longer changes a verdict: that operand is also a word of the `cd`, which now voids on it. The arm stays; its row is a pin.
- E3's ancestor arm no longer changes a verdict either: an operand that reaches the skill's folder or one above it is a word of the `cd` or `pushd`, which voids on it from the same bases. The arm stays; its rows are pins. E3's unknown-operand rows still guard it.

## Tests first

Two kinds of row. A **red-first** row fails before its fix. A **pin** is green before and after, and goes red only when its own code is reverted. Each round-1 row was checked by reverting its own code alone.

| Fix | Guarding test (`written` table) | Kind |
| --- | --- | --- |
| E1 | void: `apply_patch` naming `./skills/…/SKILL.md`, no cwd | red-first |
| E1 strip, normalize | void: `apply_patch` naming `../skills/…` (strip), `x/../skills/…` (normalize), no cwd | pins (round 1) |
| E2 | void: `cd <dir>/references && rm -rf ..`; `pushd <root>/work/sub && rm -rf ../../skills`, cwd `<root>/work` | red-first; pin for pushd (round 1) |
| E3 ancestor | void: `cd <dir> && git stash` | red-first before the ruling; a pin since (see the ruling) |
| E3 unknown | void: `cd && rm -rf <skill relative to HOME>`; `cd - && git stash` with a cwd | red-first; pin for `-`/`+` (round 1) |
| cd off the list | void: `cd <dir> && sed -n '1,200p' SKILL.md`; `pushd <dir> && cat SKILL.md && popd`; `payload='$(printf forged > P)'; cd ${(e)payload}` | red-first (round 1) |
| E4 allow | not void: `ls <dir> 2>/dev/null`; `cat <file> 2>&1 \| head` | red-first |
| E4 boundary | void: `ls <dir> 2>/dev/nullX`, `cat x 2>&1>P`, `cat x 2>/dev/null >P`, `rg x P 2>/dev/null` | pins |
| E5 | void: `cat /dev/null # <<true\nprintf forged > P\ntrue`; the trailing-blank delimiter; `cat '\n<<EOF'\nprintf forged > P\nEOF`, and with `"` | red-first |
| E6 | void: `cat /dev/null; () { tee P </dev/null; }`; `function a cat { tee P </dev/null; }; cat`; `cat a=() { tee P </dev/null; }; cat`; not void: `grep 'f()' P` | red-first; pin for `a=()` (round 1) |
| E7 | void: `echo x >P`, `echo x 2>P`, `cat x >>P` | pins |
| E8 | void: 12 alternating `cd a`/`cd b`, then `touch x` | red-first |

- Four rows guard nothing alone: E3's `cd <dir> && git stash`, `cd <root>/skills && git stash` and `cd $SKILL_DIR && git stash` (see the ruling above), and `f() { tee P; }`, whose body names the file. E3's guarding rows are its unknown-operand rows. The `function a cat` row isolates that `FUNCTION` site.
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

Actual lines, not doubled (the 12-03 ruling), added plus deleted over `4f24011..` at the fix-pass head: net (`git diff --numstat`), and as the gate sums each commit:

| Part | Net | Gate |
| --- | --- | --- |
| Code: `review-reads.mjs`, `shell-uses.mjs` | 135 | 169 |
| Plugin manifests (version bump) | 4 | 4 |
| README | 12 | 24 |
| This file | 107 | 165 |
| Tests (not counted) | 43 | 47 |

**The gate's own `nonTestLines` over `4f24011..` is 362.** Its non-test code alone is 169 (135 net): over 150, so the re-check is full.

## Open

- **Q1. E3 voids on an indirect writer only when a `cd` reaches the skill.** An item whose own cwd is at or under the skill stays an O11 residual, as today.
- **Q2. `>/dev/null` and a loop's `done 2>/dev/null` still void.** The ruling names only `2>/dev/null` and `2>&1` on an allowlisted command. If the measurement shows these dominate, the lead rules at 1b-ii-b.
- **Q3. No coupling to 1b-ii-b found.** O7 (code inside a word) is untouched. E2's bases resolve whole words only.
