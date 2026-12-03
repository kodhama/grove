---
title: GRO-85 a re-hand-back's earlier check - Plan
type: fix
date: 2026-12-03
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# GRO-85 a re-hand-back's earlier check - Plan

## Goal Capsule

- **Objective:** a sent-back worker cannot get an operation that failed at its earlier hand-back past the lead without running it or showing it did not apply to the story. The lead's rerun of the receipt check fails on it, whatever the receipt's Not run list or Exception field says.
- **Means:** a new `--earlier-check <path>` flag and a post-pass in `checkReceipts`, after `judge()` (KTD1, KTD2).
- **Authority:** GRO-85, GRO-87's P2 and P3, and the lead's brief win over this plan.
- **Stop conditions:** a test written first that passes before its fix stops the unit. So does evidence that the earlier check's grammar cannot be read from a pasted receipt.
- **Execution profile:** test-first. Each red test must fail alone when its own fix is reverted.
- **Who ships:** the story worker opens a draft PR citing GRO-85, GRO-87 and GRO-83. The version is already bumped to 0.3.24 (`c999fbc`).

---

## Product Contract

### Problem Frame

On `900d3cd`, GRO-83's real check failed only on `story-worker/plan: bound-but-unused`. Rerun with the same arguments plus `--not-run …,story-worker/plan`, it reads `not reached (declared by caller)` and exits 0. The check never reads the earlier hand-back, so project-lead step 7 item 1 depends on the lead comparing two Not run lists by eye. That comparison misses two routes. A `--not-run X` left off the Not run list passes with `Exception: none` (GRO-87 P2). A failing operation rebound to its fallback reads `by fallback`, which is not failing (GRO-87 P3).

### Requirements

- R1. Given the earlier hand-back's check, the check fails on each operation whose line was failing there and that now reads `not reached`, `by fallback` or `unavailable`, or is no longer in the bindings.
- R2. That operation's line names it and both states, earlier and now. It replaces the operation's usual line, so one operation gives one failing line and item 2's one-Exception rule still counts lines correctly.
- R3. An operation still failing keeps its usual line and gets no second one. An operation that now reads `used`, plain or shared, passes.
- R4. An earlier-check file that is missing, that has no `## Receipt check` section, or whose section holds no operation line, exits 2 before any transcript is read. So does the flag given twice, or a path holding a line break.
- R5. project-lead item 1 reruns the check with the earlier check on every re-hand-back, `Exception: none` included. story-worker's re-hand-back passes the earlier check too.

### Scope Boundaries

- `--handoff` is unchanged. A restart's handoff legitimately shows operations not yet run, so it must never trigger R1.
- No new state in `judge()`; its order stays as it is.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **A new flag, `--earlier-check <path>`, and not `--handoff`.** `readHandoff` reads only `used` lines (`handoff-receipt.mjs:68-70`). A restart handoff's failing lines are expected mid-story. The file takes the handoff's shape, the check's output under `## Receipt check`, each line from the start of its line. A new worker already saves that file for `--handoff` (story-worker, "A hand-back that comes back"), so it passes the same file to both flags.
- KTD2. **A post-pass in `checkReceipts`, after `judge()`.** For each failing key in the earlier check, the pass finds its row. A row whose state is `used` or in `FAILING` is left alone. Any other row gets `moved: <earlier state>`. A key with no row gets a row with state `not in the bindings` and `moved` set. This covers the fallback rebind (P3) by the same code path, since it compares states after `judge()` has returned `by fallback`.
- KTD3. **`unavailable` is in.** It exits 0 today, so a re-run setup that marks a failing operation unavailable is the same laundering route as a fallback. Where the tool truly is gone, the operation still did not run, and the Exception route is how the lead judges it.
- KTD4. **The line grammar.** `<table/op>: moved off failing: was <earlier state>, now <the usual line's tail>`. For example, `story-worker/plan: moved off failing: was bound-but-unused, now not reached (declared by caller) compound-engineering:ce-plan`, or `…, now by fallback (no performer to find)`, or `…, now not in the bindings`. The earlier-check reader takes `bound-but-unused`, `attempted-failed`, `no evidence` and `moved off failing: was <state>` as failing, so a third hand-back chains. It is never a `used` line, so a handoff never carries it.
- KTD5. **The report.** It adds a header line, `earlier-check: <path> (<n> failing lines read)`. When the flag is given, the summary ends with `, <n> moved off failing`, so existing summary pins hold. Exit 1 when any row has `moved`.
- KTD6. **The earlier check's `--since` is not compared.** Applying another story's failing lines can only add failures, which the lead sees. Refusing on a mismatch would block a rerun whose earlier check lacked `--since`.

### Edge cases (settled)

- An earlier check with zero failing lines has no effect, and its header says 0.
- An earlier `post-work-note` or `hand-back` declared before first use reads `not reached`, so it is not failing and has no effect.
- Earlier `used (shared)` lines and per-review `used` lines are not failing and are ignored.
- Lines outside `## Receipt check` never count, as for `--handoff`.

---

## Implementation Units

### U1. Read the earlier check

- **Files:** `skills/supervision-setup/scripts/handoff-receipt.mjs` and `test/supervision-receipt-check.test.ts`.
- **Approach:** factor the section slicing out of `readHandoff` (`:104-107`). Add `readEarlierCheck(text)`, which returns `{ failing: Map<key, earlierState>, operations: n }`, using one regex anchored on `^(\S+\/\S+): `.
- **Tests first:** the reader returns failing keys for each of the three failing states and for a `moved off failing: was …` line (the chained case). It ignores `used`, `used (shared)`, review and `not reached` lines, `table`, `override`, `pr-body` and summary lines, and lines outside the section.

### U2. The flag and the post-pass

- **Files:** `skills/supervision-setup/scripts/receipt-check.mjs` and `test/supervision-receipt-check.test.ts`, in a new `describe("GRO-85 · a re-hand-back's earlier check")` that reuses `run`, `bindingsReading`, `AFTER`, `BEFORE`, `BY_HAND` and the GRO-80 `failingLines` helper.
- **Approach:** in `readOptions`, give `earlier-check` `multiple: true`, so a second use is refused rather than silently last-wins. Refuse `LINE_BREAK` in the path. `main` reads and validates the file beside the `--handoff` check (`:625`) and passes the parsed result to `checkReceipts({ earlier })`, where KTD2 runs. Update `operationLine`, `formatReport`, the exit at `:648-651`, the module header (`:139-154`) and the usage line at `:621`.
- **Red tests, each its own `it`:**
  1. **Route reproduction:** the earlier check of `AFTER` (build and plan) fails on plan. The rerun with `--not-run story-worker/plan --earlier-check` exits 1, and `failingLines` equals exactly the moved line. On base it exits 2 on the unknown flag.
  2. **P3 fallback:** plan rebound `how_bound: "fallback"` gives `now by fallback (no performer to find)` and exits 1.
  3. **Unavailable:** plan `how_bound: "unavailable"` is flagged.
  4. **Absent:** current bindings without plan give `now not in the bindings` and exit 1.
  5. **Still failing:** an earlier failing plan still bound-but-unused keeps the usual line. There is no moved line and `failingLines` has length 1, which keeps the Exception rule intact.
  6. **Now used:** an earlier failing plan rerun on `BEFORE`, where plan is used, adds no moved line.
  7. **No-op inputs:** zero earlier failing lines, and an earlier `hand-back: not reached`, leave the exit and lines as without the flag. The header shows 0.
  8. **Refusals:** a missing file, a file with no section, a section with no operation line, the flag twice, and a path with a line break each exit 2, with an empty stdout.
  9. **`--handoff` unaffected:** the same failing file passed only as `--handoff` with `--not-run story-worker/plan` still exits 0, and a moved line in a handoff carries no use.

### U3. Skill text

- **Files:** `skills/project-lead/SKILL.md` (step 7 item 1, `:323-326`), `skills/story-worker/SKILL.md` (step 8's flag list and its failing-line definition, `:410-455`; "A hand-back that comes back", item 3 and the new-worker paragraph), `skills/story-worker/references/receipt.md` (the `Receipt check:` field) and `test/project-lead-skill.test.ts`.
- **Approach:** item 1's Not run comparison becomes the following rule. On a hand-back that comes back, whatever its Exception, rerun the check as item 2 builds it. Add `--earlier-check` with the earlier receipt's pasted check saved under a `## Receipt check` heading. A `moved off failing` line goes back unless it is the one line the Exception pastes and item 2 accepts it. Item 2's missing-declaration rule holds for this rerun too. Where the lead cannot rerun the check (a worker on another machine), it reads the worker's pasted check instead: that check must show the `earlier-check:` header with as many failing lines read as the earlier receipt's pasted check has failing lines, and no `moved off failing` line other than an accepted Exception's; otherwise the hand-back goes back. The story-worker re-hand-back passes `--earlier-check` in its own run, and step 8's failing-line list adds `moved off failing`. Keep the wording portable: no paths, trackers, versions or harness calls.
- **Pins that change** in the GRO-83 describe: F4 `compare` (`:214-227`), now the new item-1 sentence, still in item 1, not in item 2 and before the Exception gate; F4 re-hand-back (`:201-205`); and fix pass 1, the new worker (`:207-212`). New pins: story-worker step 8 names `moved off failing` among failing lines, and receipt.md names `--earlier-check`. `test/supervision-routing-tables.test.ts` portability patterns apply unchanged.

### U4. README

- **Files:** `README.md`, a bullet beside "The receipt check lists every review" (`:271`), saying what `--earlier-check` reads and fails on.

---

## Verification Contract

- `npm run typecheck` and `npm test` are green. Each U2 red test is seen failing before U2's code, and fails alone when its own branch of the post-pass is reverted. Tests 5 and 6 guard against over-flagging.
- Replay the GRO-83 route by hand. Run the check with `--not-run …,story-worker/plan --earlier-check <saved earlier output>` and it exits 1 on the moved line.

## Definition of Done

U1 to U4 land in one draft PR, no dead code is left from abandoned attempts, and the module header, the usage string, the README and both skills agree on the flag.

## Open Questions

- Q1 (conservative pick, no one asked): `unavailable` and "not in the bindings" fail (KTD3). If the lead finds this too strict, narrowing it to `not reached` and `by fallback` is a one-line change.
- Q2: only one operation per hand-back can be excepted. A story with two operations that legitimately stopped applying between hand-backs must hand back blocked or raise a `DECISION`, as for any two failing lines today.
- Q3 (settled by the worker, 12-03): a re-hand-back the lead cannot rerun is not sent back wholesale. The worker's own check carries `--earlier-check`, and the lead reads its header count and moved lines from the pasted check (U3). That reading trusts the pasted text, as item 1 did before; the rerun stays the stronger check where it can run.
