/**
 * MQ-353 — check from a session's transcripts that each bound performer was
 * actually used, rather than taking the worker's word for it.
 *
 * In plain words: setup writes a bindings file saying which skill, tool,
 * agent or command performs each step of a story. This script reads every
 * transcript that file lists, and each one's subagent transcripts, and
 * prints one line per operation:
 *
 *   story-worker/build: used compound-engineering:ce-work in <session id>
 *   story-worker/review: bound-but-unused code-review
 *
 * What counts as a use of each kind of performer (skill, CLI, agent, tool),
 * and where subagent transcripts are found, is in `transcript-uses.mjs`, and
 * for a Codex rollout in `codex-uses.mjs`.
 *
 * Review: an operation the level skill's routing table marks
 * `fresh_context = true` (story-worker's `review` and `doc-review`,
 * project-lead's `review-before-merge`) counts only a call that ran inside a
 * fresh-context subagent: never one in the author's own session, and never
 * one in a fork of the author's context (`transcript-uses.mjs` says which
 * transcripts are fresh). When its performer was called only outside one,
 * its line says where: the main session, a fork, or a subagent with no
 * sidecar; when a call of it in one is still pending, the line says how many
 * instead. A use carried from a handoff counts for it only when the carried
 * line's place names a subagent, since the check writes a marked use only
 * from a fresh one. The marks come from the table itself
 * (`routing-table.mjs`), not the bindings file; the report's header lists
 * them, and says when the table's sha256, or the repo override's, differs
 * from the one setup recorded.
 *
 * Each call is a use that `ran`, `failed` (refused, or the shell could not
 * run it) or is `pending` (no result yet). An allowed call is one in any
 * transcript, or for a marked operation, one in a fresh-context subagent.
 * The first state that applies decides an operation:
 * - `by fallback` / `unavailable`: no performer to find;
 * - `used`: an allowed call of its performer ran, in a transcript or one of
 *   its subagent transcripts;
 * - `used` carried: a handoff's receipt-check section, from before a restart
 *   onto another machine, reports it used (`handoff-receipt.mjs`), in a check
 *   run with this run's `--since`, or with none when this run has none;
 * - `not reached`: declared with `--not-run`, noting how many allowed calls
 *   of its performer failed, since a performer several operations share may
 *   have failed at another one's step;
 * - `attempted-failed`: its allowed calls all failed, noting any still
 *   pending, and no listed transcript is missing;
 * - `no evidence`: a listed transcript, or the rollout of a Codex child
 *   thread one started, is missing, so unused cannot be told from unread;
 * - `bound-but-unused`: otherwise.
 * The last two carry the marked operation's note above. `operation-state.mjs`
 * applies these rules.
 *
 * Every review (KOD-44): a marked operation that reads `used` prints one used
 * line per use that could credit it, rather than one for the operation: the
 * uses a handoff carries for it first, in the handoff's order, since they
 * come from before the restart and carry no time, then each call that ran in
 * a fresh-context subagent, in time order, a call with no recorded time
 * last. Each line ends in what that reviewer read before the call, from
 * `review-reads.mjs`, and the call's arguments:
 *
 *   story-worker/review: used code-review in <session id> subagent agent-a1; read <head> from <base>; args "base:<sha>"
 *
 * (`handoff-receipt.mjs` gives the forms). A run of the bound skill's own
 * script is no review call, so it gets a line, with no read, only where no
 * review call credits the operation. The operation's state, and so the exit
 * code, is still the one `judge` gives, from a call that ran ahead of a
 * carried use, so the operation's `where` need not be its first line. An
 * operation the table does not mark keeps its one line.
 * It also lists skills whose call ran, among the calls counted (below), that
 * no binding names (used-but-unbound), except the level skill and
 * `supervision-setup`, which produced the bindings.
 *
 * Which calls count (`call-scope.mjs`): a session's calls count from the
 * first call in its main transcript that loaded the level skill, its
 * subagents' included, and its transcript line names that time; a session
 * where no such call is found keeps every call, and its line says so. A
 * level skill a person started with a slash command leaves no such call. A
 * session that resumed from a handoff, any listed after the first, counts
 * from its last load of the restart skill before that, so its resume steps
 * count.
 * With `--since <zoned time>`, calls before that time do not count either, in
 * any session, and the report's header says so: a worker passes its story's
 * start, so a session that worked an earlier story credits none of its
 * calls. A call or a load with no recorded time is never cut.
 *
 * Shared performers: where the call that credits an operation also matches
 * another operation's binding, as one pane-tool call matches the four
 * session-restart operations bound to that tool, or one fresh review run
 * matches both `review` and `doc-review` where they bind one skill,
 * as on a catalog with only one review skill, the line reads
 * `used (shared)` and names the others, since the check cannot tell which
 * operation the call was for. It passes, and the summary counts it apart.
 *
 * Its limits. It proves a performer was used at least once in the counted
 * calls, not at the step that should have used it: setup's own probes can
 * count too (it runs the context gauge once, and starts its check as a
 * general-purpose agent), where setup runs after the level skill loads or,
 * in a resumed session, among the resume steps, unless a `--since` set at a
 * story's start, after setup, cuts them. A use carried
 * from a handoff has no time, so neither cut applies to it; a handoff whose
 * check ran with another `--since`, as for an earlier story, or with one
 * where this run has none, or none where it has one, carries none. It reads only the
 * sessions the bindings file lists, with their subagent transcripts, so work
 * done in a sibling session is not seen; that is why story-worker runs its
 * review in a subagent. A handoff carries only `used` lines, so after a restart onto
 * another machine an `attempted-failed` operation reads `bound-but-unused`,
 * which fails the same way. And a handoff written by the check before MQ-377
 * may carry a `used` line for a call that never ran, and a review line
 * placed in any subagent, a fork included, still carries as fresh; one placed
 * in the main session, or carried before and so placed by its session alone,
 * no longer carries. Only a session spanning that change is affected. So
 * too for GRO-15: a check from before it, run with one story's `--since`,
 * re-prints an earlier story's carried uses under that story's `since` line,
 * and a handoff holding them still credits them.
 *
 * The pull request's body (GRO-21): with `--pr-body <file>`, the check also
 * reads the lines a story's pull request must carry in its body, a `Capture:`
 * line and a `Docs:` line, from the file the caller saved the body to
 * (`pr-body-lines.mjs` has the lines and the forms each takes). It prints one
 * line for each, after the operations and before the summary:
 *
 *   pr-body <file>: found "Capture: skipped: the tests already show the lesson"
 *   pr-body <file>: missing "Docs:": no line starts with it; it takes "Docs: updated <paths>" or "Docs: none needed, because <why>"
 *
 * or `malformed`, quoting the line and naming the forms it accepts, or
 * `repeated`, with how many lines start with the label. Anything but `found`
 * fails the check. Every such line starts with the word `pr-body`, so a
 * handoff that carries the report never reads one as a use, whatever text of
 * the body it quotes. The line prints the file's path as it was given, so a
 * path that holds a line break is refused: what follows the break would start
 * a line of its own. Without the flag nothing about the body is checked and
 * the verdict is what it would be: a story-worker report then says
 * `pr-body: not checked (no --pr-body given)`, and another level skill's,
 * which has no pull request, says nothing. A blocked hand-back and a
 * restart's handoff leave the flag out. The check proves the file it was
 * given, not the pull request, and a line inside a fenced block or an HTML
 * comment counts as a line.
 *
 * An earlier hand-back's check (GRO-85): with `--earlier-check <file>`, the
 * check also reads the check a sent-back worker pasted into its earlier
 * receipt, saved under a `## Receipt check` heading, each line from the start
 * of its line, as for `--handoff` (`handoff-receipt.mjs` reads it). Each
 * operation whose line there failed (bound-but-unused, attempted-failed, no
 * evidence, or moved off failing itself, so a third hand-back chains) and
 * that now reads `not reached`, `by fallback` or `unavailable`, or is no
 * longer in the bindings, fails, whatever `--not-run` says. Its line replaces
 * the operation's usual line, so one operation still gives one failing line:
 *
 *   story-worker/plan: moved off failing: was bound-but-unused, now not reached (declared by caller) compound-engineering:ce-plan
 *
 * or `now by fallback (no performer to find)`, `now unavailable (…)` or
 * `now not in the bindings`. An operation still failing keeps its usual line,
 * and one now `used`, plain or shared, passes. The header says
 * `earlier-check: <file> (<n> failing lines read)`, and the summary ends its
 * counts with how many moved off failing. The earlier check's `--since` is
 * not compared. `--handoff` is unchanged: a restart's handoff shows operations
 * not yet run, and a moved line is never a `used` line, so none carries.
 *
 * Usage: receipt-check.mjs --bindings <bindings.json> [--not-run <table/op>,...]
 * [--handoff <handoff.md>] [--earlier-check <check.md>] [--since <zoned time>]
 * [--pr-body <body.md>]. Exits
 * 1 when any operation is bound-but-unused, attempted-failed or has no
 * evidence, or moved off failing against the check given as `--earlier-check`,
 * when the routing table or the repo's override changed since setup
 * read it (the bindings then follow other suggestions), or when the body
 * given as `--pr-body` holds a required line missing, malformed or repeated,
 * 2 on bad arguments (a `--since` that is not a time with its zone, such as
 * `2026-10-08T21:16:31Z`, a `--pr-body` or `--earlier-check` path that holds
 * a line break, and `--earlier-check` given twice, included) or unusable
 * input (an `--earlier-check` file that is missing, holds an operation line
 * that names no state the check prints, such as a failing state cut short,
 * or holds no operation line under its heading, a bindings file setup
 * did not complete, one listing no transcripts, one recording no sha256 for
 * its table or its override, or a malformed entry, a transcript or a handoff
 * that is not a file, a `--pr-body` path, the empty one included, that is not
 * a file it can read, a routing table that cannot be read or belongs to
 * another skill), else 0. Unusable input is refused before any transcript is
 * read, so a body file that is missing exits 2 even where an operation is
 * unused. It reads files only.
 *
 * Plan: docs/plans/2026-09-25-0105-feat-supervision-operating-model-plan.md,
 * U8 and KTD12; outcomes and fresh-context review, MQ-377:
 * docs/plans/2026-10-04-0734-feat-receipt-check-credits-calls-that-ran-plan.md,
 * KTD4, KTD6, KTD9, KTD10, U3 and U4; the pull request's body, GRO-21:
 * docs/plans/2026-10-11-gro-21-required-capture-line-plan.md, KTD3, KTD4,
 * KTD8 and U2; every review and what it read, KOD-44:
 * docs/plans/2026-11-08-kod-44-merge-gate-plan.md, U2 and KTD10; an earlier
 * hand-back's check, GRO-85:
 * docs/plans/2026-12-03-gro-85-earlier-check-plan.md, KTD1-KTD6 and U2.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import process from "node:process";
import { parseArgs } from "node:util";
import { isEntry } from "./entry.mjs";
import { scopeCalls, sinceTime } from "./call-scope.mjs";
import { CARRIED, FAILING, readDetail, readEarlierCheck, readHandoff } from "./handoff-receipt.mjs";
import { carriedUse, creditable, hasPerformer, judge, matches, ranCalls, unqualified } from "./operation-state.mjs";
import { LINE_BREAK, readBodyLines } from "./pr-body-lines.mjs";
import { readReviewReads } from "./review-reads.mjs";
import { readRoutingTable } from "./routing-table.mjs";
import { readTranscripts } from "./transcript-uses.mjs";

/** Skills that run the supervision itself, never a step of it. */
const SETUP_SKILL = "supervision-setup";
/** The level skill whose hand-back has a pull request: only its report says when the body was not checked. */
const STORY_SKILL = "story-worker";

/** Skills called that no binding names, leaving out the ones that ran setup. */
function unboundSkills(bindings, uses) {
  const exempt = new Set([unqualified(bindings.skill ?? ""), SETUP_SKILL]);
  const skills = bindings.operations.filter(
    (binding) => binding.kind === "skill" && binding.native_id,
  );
  const bound = (use) => exempt.has(unqualified(use.name)) || skills.some((b) => matches(b, use));
  const unbound = new Map();
  for (const use of uses) {
    if (use.kind === "skill" && !bound(use) && !unbound.has(use.name)) {
      unbound.set(use.name, { name: use.name, where: use.where });
    }
  }
  return [...unbound.values()];
}

/** The routing table a bindings file names, resolved from the working directory; throws when unreadable. */
function tableOf(bindings) {
  const table = readRoutingTable(bindings);
  if (table.error) throw new Error(table.error);
  return table;
}

/**
 * The other operations the use a row was credited for could have credited
 * too, as `table/op` keys: their bindings match it, and it is creditable to
 * them under `marked`, the operations the routing table marks.
 */
function sharedWith(binding, credited, bindings, marked) {
  return bindings.operations
    .filter((other) => other !== binding && hasPerformer(other) && matches(other, credited))
    .map((other) => `${other.table}/${other.id}`)
    .filter((key) => creditable(credited, marked.has(key)));
}

/**
 * Check one bindings file against its transcripts, and a handoff's earlier
 * result when one is given. `table` is its routing table as
 * `routing-table.mjs` reads it, read here when not given; `since` a zoned time
 * before which calls are not counted (`call-scope.mjs`). Returns the
 * transcripts read, each read one with its `scope`, the table, one row per
 * operation `{ table, id, performer, state, where, note, shared }`, and the
 * unbound skills, and for a handoff how many uses it carried and how many it
 * dropped for a `--since` other than this run's. `shared` names the other
 * operations the call a used row was credited for could have credited too;
 * it is absent when there are none. `earlier` is an earlier hand-back's check
 * as `readEarlierCheck` reads it, with its `path`, or null: each operation it
 * shows failing that now reads neither `used` nor failing, or has no row,
 * gets `moved`, the state it failed in (GRO-85).
 */
export function checkReceipts({ bindings, notRun = [], handoff = null, table = null, since = null, earlier = null }) {
  const routing = table ?? tableOf(bindings);
  const found = readTranscripts(bindings.transcripts ?? []);
  const { transcripts } = found;
  const sessions = transcripts.filter((t) => t.status === "read").map((t) => t.session_id);
  const skill = bindings.skill ?? "";
  // A skill with its own table in the bindings, as the restart skill, may load before the level skill to resume,
  // in any session setup listed after the first, since each restart appends one.
  const resumeSkills = [...new Set((bindings.operations ?? []).map((op) => op.table).filter((t) => t && t !== skill))];
  const resumed = new Set((bindings.transcripts ?? []).slice(1).map((t) => t.session_id));
  const scoped = scopeCalls(found.uses, sessions, { skill, resumeSkills, resumed, since: sinceTime(since) });
  for (const t of transcripts) if (scoped.scopes.has(t.session_id)) t.scope = scoped.scopes.get(t.session_id);
  // Only a call that ran is a use; a refused or still-pending one is not.
  const uses = scoped.uses.filter((use) => use.outcome === "ran");
  const carried = handoff ? readHandoff(handoff) : { all: new Map(), covered: new Set() };
  for (const t of transcripts) {
    if (t.status === "missing" && carried.covered.has(t.session_id)) t.status = "covered";
  }
  // A carried use stands only for a transcript this run could not read itself:
  // its session's, or for a use in a Codex child thread, that child's, which
  // is listed when its rollout is not found. A Claude Code subagent is never
  // listed, so a carried use in one stands only while its session is unread.
  const read = new Set(transcripts.filter((t) => t.status === "read").map((t) => t.session_id));
  const unread = new Set(transcripts.filter((t) => t.status !== "read").map((t) => t.session_id));
  const stands = (use) => !read.has(use.session) || unread.has(use.child);
  const standing = new Map(
    [...carried.all].map(([key, all]) => [key, all.filter(stands)]).filter(([, all]) => all.length > 0),
  );
  // A carried use has no time to cut, so it counts only for the story its
  // handoff's check was scoped to: one run with another `--since`, or with
  // none where this run has one, carries nothing.
  const dropped = handoff && !sameInstant(carried.since, since) ? [...standing.values()].flat().length : 0;
  if (dropped > 0) standing.clear();
  // Every call, whatever its outcome: `judge` credits only one that ran (`uses`).
  const context = {
    calls: scoped.uses,
    marked: new Set(routing.marked.map((id) => `${routing.skill}/${id}`)),
    // `judge` credits an operation from the first use a handoff carries for it.
    carried: new Map([...standing].map(([key, all]) => [key, all[0]])),
    notRun: new Set(notRun),
    missing: transcripts.some((transcript) => transcript.status === "missing"),
  };
  const details = reviewDetails(bindings, context);
  const operations = bindings.operations.map((binding) => {
    const { credited, ...row } = judge(binding, context);
    const shared = credited ? sharedWith(binding, credited, bindings, context.marked) : [];
    const key = `${binding.table}/${binding.id}`;
    const uses =
      row.state === "used" && context.marked.has(key)
        ? everyUse(binding, context, standing.get(key) ?? [], details, bindings)
        : null;
    return {
      table: binding.table,
      id: binding.id,
      performer: binding.native_id,
      ...row,
      ...(shared.length > 0 && { shared }),
      ...(uses && { uses }),
    };
  });
  if (earlier) movedOffFailing(operations, earlier.failing);
  return {
    transcripts,
    since,
    table: routing,
    operations,
    unbound: unboundSkills(bindings, uses),
    handoff: handoff
      ? {
          path: handoff,
          merged: operations.reduce((n, row) => n + carriedCount(row), 0),
          dropped,
          since: carried.since,
        }
      : null,
    earlier: earlier ? { path: earlier.path, read: earlier.failing.size } : null,
  };
}

/**
 * GRO-85 — mark each operation the earlier check shows failing that no longer
 * fails, after `judge` has given every row its state: a row reading `used`
 * or failing is left as it is, any other row gets `moved`, the state it
 * failed in, and an operation with no row gets one, `not in the bindings`.
 */
function movedOffFailing(operations, failing) {
  for (const [key, was] of failing) {
    const row = operations.find((op) => `${op.table}/${op.id}` === key);
    if (!row) {
      const slash = key.indexOf("/");
      operations.push({ table: key.slice(0, slash), id: key.slice(slash + 1), performer: null, state: "not in the bindings", moved: was });
    } else if (row.state !== "used" && !FAILING.has(row.state)) {
      row.moved = was;
    }
  }
}

/** How many carried uses a row shows: each of its listed uses, or the row itself, whose place is carried. */
function carriedCount(row) {
  return (row.uses ?? [row]).filter((use) => use.where?.endsWith(CARRIED)).length;
}

/** A call's key for pairing it with its review record: where, when and which skill. */
const recordKey = (where, at, name) => `${where}\u0000${at}\u0000${name}`;

/**
 * Each skill call's review record, as `review-reads.mjs` reads them, by the
 * call itself, read from only the listed sessions where a call credits a
 * marked operation, so a session with none is not read twice. Within a key,
 * calls and records pair in the order they appear, whatever each call's
 * outcome, so a call that ran never takes a refused call's record; and the
 * pairing is made once, so every operation one call credits shows the same
 * record.
 */
function reviewDetails(bindings, context) {
  const marked = bindings.operations.filter((binding) => context.marked.has(`${binding.table}/${binding.id}`));
  const sessions = new Set(marked.flatMap((binding) => ranCalls(binding, context.calls, true)).map((call) => call.session));
  const paired = new Map();
  if (sessions.size === 0) return paired;
  const listed = bindings.transcripts.filter((t) => sessions.has(t.session_id));
  const records = Map.groupBy(readReviewReads(listed).reviews, (r) => recordKey(r.place, r.at, r.skill));
  const calls = context.calls.filter((call) => call.kind === "skill" && sessions.has(call.session));
  for (const [key, group] of Map.groupBy(calls, (call) => recordKey(call.where, call.at, call.name))) {
    const found = records.get(key) ?? [];
    group.forEach((call, i) => paired.set(call, found[i]));
  }
  return paired;
}

/** A call's time as an instant, for ordering; a call with no time, or one that does not read as a time, sorts last. */
function instantOf(call) {
  const ms = call.at === null ? Number.NaN : Date.parse(call.at);
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

/**
 * Every use that could credit a marked operation, as `{ where, detail }`,
 * with `shared` where another operation's binding could take it too: the
 * carried ones first, in the handoff's order, then each review call that ran
 * in a fresh-context subagent, by instant, an untimed call last, each with
 * the detail of its review record (`details`). A run of the bound skill's own
 * script is not a review call, and is listed, with no detail, only where no
 * review call credits the operation. Null when nothing is listed.
 */
function everyUse(binding, context, carriedUses, details, bindings) {
  const withShared = (use, credited) => {
    const shared = sharedWith(binding, credited, bindings, context.marked);
    return shared.length > 0 ? { ...use, shared } : use;
  };
  const carried = carriedUses.flatMap((use) => {
    const credited = carriedUse(binding, use, true);
    if (!credited) return [];
    return [withShared({ where: `${use.place} ${CARRIED}`, detail: use.detail ?? null }, credited)];
  });
  // Sorting is stable, so calls at one instant keep their transcript order.
  const ran = ranCalls(binding, context.calls, true).sort((a, b) => instantOf(a) - instantOf(b));
  const reviews = ran.filter((call) => call.kind !== "skill-script");
  const calls = reviews.length > 0
    ? reviews.map((call) => withShared({ where: call.where, detail: readDetail(details.get(call)) }, call))
    : ran.map((call) => withShared({ where: call.where, detail: null }, call));
  const uses = [...carried, ...calls];
  return uses.length > 0 ? uses : null;
}

/** Whether two `--since` values, either absent, name one instant; one that does not read as a time matches nothing. */
function sameInstant(a, b) {
  try {
    return sinceTime(a) === sinceTime(b);
  } catch {
    return false;
  }
}

/** A used line: plain or shared, with a review's detail when it has one. */
function usedLine(name, performer, { where, detail = null, shared }) {
  const read = detail ? `; ${detail}` : "";
  return shared
    ? `${name}: used (shared): ${performer} in ${where}${read}; ` +
        `also bound to ${shared.join(", ")}; the check cannot tell which ran`
    : `${name}: used ${performer} in ${where}${read}`;
}

/** An operation's report lines: one per use listed for a marked one, else one. */
function operationLines(row) {
  const name = `${row.table}/${row.id}`;
  return row.uses ? row.uses.map((use) => usedLine(name, row.performer, use)) : [operationLine(row)];
}

/**
 * One report line for an operation: its usual line, or for one moved off
 * failing (GRO-85), the state it failed in and that line's tail.
 */
function operationLine(row) {
  const usual = usualLine(row);
  if (!row.moved) return usual;
  const name = `${row.table}/${row.id}`;
  return `${name}: moved off failing: was ${row.moved}, now ${usual.slice(name.length + 2)}`;
}

/** An operation's line by its state alone. */
function usualLine(row) {
  const name = `${row.table}/${row.id}`;
  const note = row.note ? ` (${row.note})` : "";
  switch (row.state) {
    case "used":
      return usedLine(name, row.performer, row);
    case "by fallback":
    case "unavailable":
      return `${name}: ${row.state} (no performer to find)`;
    case "not reached":
      return `${name}: not reached (declared by caller) ${row.performer}${note}`;
    case "no evidence":
      return `${name}: no evidence ${row.performer} (a transcript is missing${row.note ? `; ${row.note}` : ""})`;
    case "not in the bindings":
      return `${name}: not in the bindings`;
    default:
      return `${name}: ${row.state} ${row.performer}${note}`;
  }
}

/** What rerunning setup fixes, said on each changed line. */
const RERUN = "rerun setup (seeded with the handoff when this session restarted), then this check";

/** The routing table's lines: whether it moved, which operations it marks, and whether it or its override changed since setup. */
function tableLines(table) {
  const marked = table.marked.length
    ? table.marked.join(", ")
    : "no operation, so a review counts from any context";
  const lines = [];
  if (table.moved !== undefined) lines.push(`table ${table.moved}: gone; read ${table.path} instead`);
  lines.push(`table ${table.path}: fresh_context on ${marked}`);
  if (table.changed) {
    lines.push(
      `table ${table.path}: changed since setup read it ` +
        `(sha256 ${table.sha256}, setup recorded ${table.recorded ?? "none"}); ${RERUN}`,
    );
  }
  const { override } = table;
  if (override?.changed) {
    const now = override.sha256 ? `sha256 ${override.sha256}` : "gone";
    lines.push(
      `override ${override.path}: changed since setup read it ` +
        `(${now}, setup recorded ${override.recorded ?? "none"}); ${RERUN}`,
    );
  }
  return lines;
}

/** Where a read session's calls were counted from, as its transcript line's ending. */
function scopeText(scope, skill) {
  switch (scope?.state) {
    case "loaded":
      return scope.resumedBy
        ? `; counted from ${scope.at}, when ${scope.resumedBy} loaded to resume`
        : `; counted from ${scope.at}, when ${skill} loaded`;
    case "untimed":
      return `; ${skill} loaded at no recorded time, so every call counts`;
    case "never":
      return `; no load of ${skill} found here, so every call counts`;
    default:
      return "";
  }
}

/**
 * The report's lines about the pull request's body: one per required line of
 * a body that was given, as `pr-body-lines.mjs` read it, or for a story with
 * none given, one saying so. Each starts with the word `pr-body`, which the
 * handoff reader takes for no line of its own, whatever a quoted line holds.
 */
function bodyLines(body, skill) {
  if (!body) return skill === STORY_SKILL ? ["pr-body: not checked (no --pr-body given)"] : [];
  const start = `pr-body ${body.path}:`;
  /** The forms a label's line takes, each quoted. */
  const forms = (row) => row.accepts.map((form) => `"${form}"`).join(" or ");
  return body.lines.map((row) => {
    switch (row.state) {
      case "found":
        return `${start} found "${row.line}"`;
      case "malformed":
        return `${start} malformed "${row.line}": write ${forms(row)}, with one space after the colon and the value filled in`;
      case "repeated":
        return `${start} repeated "${row.label}:": ${row.count} lines start with it, keep one`;
      default:
        return `${start} missing "${row.label}:": no line starts with it; it takes ${forms(row)}`;
    }
  });
}

/**
 * The whole report, one line per transcript, operation and unbound skill, then
 * the lines about `body`: the pull request's body as `readBody` returns it, or
 * null when none was given.
 */
function formatReport(result, bindings, bindingsPath, body) {
  const lines = [`receipt-check: ${bindingsPath} (${bindings.skill}, session ${bindings.session})`];
  lines.push(...tableLines(result.table));
  if (result.since) lines.push(`since ${result.since}: calls before it are not counted`);
  for (const t of result.transcripts) {
    const listed = t.listed ? `; listed at ${t.listed}` : "";
    const scope = scopeText(t.scope, bindings.skill);
    const read = `read ${t.path} (${t.subagents} subagent files${listed})${scope}`;
    const other = t.status === "covered" ? "covered by handoff" : "missing";
    lines.push(`transcript ${t.session_id}: ${t.status === "read" ? read : `${other} ${t.path}`}`);
  }
  if (result.handoff) {
    const { path, merged, dropped, since } = result.handoff;
    const why = dropped > 0 ? `, ${dropped} dropped: carried since ${since ?? "none"}, this run's ${result.since ?? "none"}` : "";
    lines.push(`handoff: ${path} (${merged} earlier uses carried${why})`);
  }
  if (result.earlier) lines.push(`earlier-check: ${result.earlier.path} (${result.earlier.read} failing lines read)`);
  lines.push(...result.operations.flatMap(operationLines));
  lines.push(...result.unbound.map((u) => `used-but-unbound: ${u.name} in ${u.where}`));
  lines.push(...bodyLines(body, result.table.skill));
  const count = (state) => result.operations.filter((row) => row.state === state).length;
  const shared = result.operations.filter((row) => row.shared).length;
  lines.push(
    `summary: ${count("used") - shared} used, ${shared} used (shared), ${count("bound-but-unused")} bound-but-unused, ` +
      `${count("attempted-failed")} attempted-failed, ${count("not reached")} not reached, ${count("no evidence")} no evidence, ` +
      `${result.unbound.length} used-but-unbound` +
      (result.earlier ? `, ${result.operations.filter((row) => row.moved).length} moved off failing` : "") +
      (result.table.changed ? "; the table changed since setup" : "") +
      (result.table.override?.changed ? "; the override changed since setup" : ""),
  );
  return lines;
}

/** Read the command line, or return the reason it is wrong. */
function readOptions(argv) {
  const text = { type: "string" };
  let values;
  try {
    const options = {
      bindings: text,
      handoff: text,
      since: text,
      "pr-body": text,
      "not-run": { ...text, multiple: true },
      // Multiple, so a second use is refused below rather than silently taking the last.
      "earlier-check": { ...text, multiple: true },
    };
    ({ values } = parseArgs({ args: argv, options }));
  } catch (error) {
    return { error: error.message };
  }
  if (!values.bindings) return { error: "--bindings <path> is required" };
  const notRun = (values["not-run"] ?? []).flatMap((list) => list.split(",")).filter(Boolean);
  const since = values.since ?? null;
  try {
    sinceTime(since);
  } catch (error) {
    return { error: error.message };
  }
  // An empty `--pr-body` is a path that names no file, never an absent flag.
  const prBody = values["pr-body"] ?? null;
  // The report prints this path as given: a break in it would start a line a handoff's reader could take for a use.
  if (prBody !== null && LINE_BREAK.test(prBody)) {
    return { error: "--pr-body <path> holds a line break; save the body to a path on one line" };
  }
  const earlierChecks = values["earlier-check"] ?? [];
  if (earlierChecks.length > 1) return { error: "--earlier-check given more than once; pass the one earlier check" };
  const earlierCheck = earlierChecks[0] ?? null;
  // The header prints this path as given: a break in it would start a line of its own.
  if (earlierCheck !== null && LINE_BREAK.test(earlierCheck)) {
    return { error: "--earlier-check <path> holds a line break; save the earlier check to a path on one line" };
  }
  return { bindings: values.bindings, handoff: values.handoff ?? null, notRun, since, prBody, earlierCheck };
}

/** Load a bindings file setup completed, or return the reason it cannot be used. */
function loadBindings(path) {
  if (!existsSync(path)) return { error: `no bindings file at ${path}` };
  let bindings;
  try {
    bindings = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { error: `${path} is not valid JSON` };
  }
  const problem = bindingsProblem(bindings);
  return problem ? { error: `${path} ${problem}` } : { bindings };
}

/** What makes parsed JSON unusable as a bindings file, or null when nothing does. */
function bindingsProblem(bindings) {
  if (!Array.isArray(bindings?.operations) || !Array.isArray(bindings.transcripts)) {
    return "is not a bindings file: it has no operations or transcripts list";
  }
  if (!bindings.complete) return "has no completion marker; setup did not finish";
  if (bindings.transcripts.length === 0) return "lists no transcripts, so nothing could be read";
  const operation = bindings.operations.findIndex((o) => typeof o?.id !== "string");
  if (operation >= 0) return `has operation ${operation} with no id`;
  const entry = bindings.transcripts.findIndex(
    (t) => typeof t?.session_id !== "string" || typeof t?.path !== "string",
  );
  if (entry >= 0) return `has transcript ${entry} with no session_id or path`;
  const notFile = bindings.transcripts.find((t) => statOf(t.path)?.isFile() === false);
  return notFile ? `lists transcript ${notFile.path}, which is not a file` : null;
}

/**
 * What a bindings file whose table reads fine still lacks: the sha256 setup
 * recorded for its table or its override, without which a change cannot be
 * told (GRO-12); null when it lacks neither.
 */
function unrecorded(table) {
  if (typeof table.sha256 !== "string") return "records no table.sha256, so a changed table cannot be told";
  if (table.override && typeof table.override_sha256 !== "string") {
    return "records no table.override_sha256 for its override, so a changed override cannot be told";
  }
  return null;
}

/** A path's stats, or null where `existsSync` reads false: missing, unreachable or looping. */
function statOf(path) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

/**
 * The required lines of the pull request's body saved at `path`, as
 * `pr-body-lines.mjs` reads them, or the reason no file there can be read.
 */
function readBody(path) {
  const error = `no pull-request body file at ${path}`;
  if (!statOf(path)?.isFile()) return { error };
  try {
    return { path, lines: readBodyLines(readFileSync(path, "utf8")) };
  } catch {
    return { error };
  }
}

/**
 * The earlier hand-back's check saved at `path`, as `readEarlierCheck` reads
 * it, with its path, or the reason it cannot be used: no file, an
 * operation line that names no state the check prints, or no operation line
 * under its `## Receipt check` heading.
 */
function readEarlier(path) {
  const error = `no earlier-check file at ${path}`;
  if (!statOf(path)?.isFile()) return { error };
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { error };
  }
  const earlier = readEarlierCheck(text);
  const [unreadable] = earlier.unreadable;
  if (unreadable !== undefined) {
    return { error: `--earlier-check ${path} holds an operation line that names no state the check prints: "${unreadable}"` };
  }
  if (earlier.operations === 0) {
    return { error: `--earlier-check ${path} holds no operation line under a "## Receipt check" heading` };
  }
  return { path, ...earlier };
}

/** Run from the command line: print the report and exit by its result. */
function main(argv) {
  const options = readOptions(argv);
  const loaded = options.error ? options : loadBindings(options.bindings);
  if (loaded.error) {
    process.stderr.write(
      `receipt-check: ${loaded.error}\nUsage: receipt-check.mjs --bindings <path> [--not-run <table/op>,...] [--handoff <path>] [--earlier-check <path>] [--since <zoned time>] [--pr-body <path>]\n`,
    );
    return 2;
  }
  if (options.handoff && !statOf(options.handoff)?.isFile()) {
    process.stderr.write(`receipt-check: no handoff file at ${options.handoff}\n`);
    return 2;
  }
  const earlier = options.earlierCheck === null ? null : readEarlier(options.earlierCheck);
  if (earlier?.error) {
    process.stderr.write(`receipt-check: ${earlier.error}\n`);
    return 2;
  }
  const body = options.prBody === null ? null : readBody(options.prBody);
  if (body?.error) {
    process.stderr.write(`receipt-check: ${body.error}\n`);
    return 2;
  }
  const table = readRoutingTable(loaded.bindings, options.bindings);
  if (table.error) {
    process.stderr.write(`receipt-check: ${table.error}\n`);
    return 2;
  }
  const missing = unrecorded(loaded.bindings.table);
  if (missing) {
    process.stderr.write(`receipt-check: ${options.bindings} ${missing}\n`);
    return 2;
  }
  const result = checkReceipts({ ...options, bindings: loaded.bindings, table, earlier });
  process.stdout.write(`${formatReport(result, loaded.bindings, options.bindings, body).join("\n")}\n`);
  // Bindings judged against a table other than the one setup bound prove nothing (GRO-12).
  const changed = table.changed || table.override?.changed;
  // An operation that failed at the earlier hand-back and no longer reads failing or used fails too (GRO-85).
  const unused = result.operations.some((row) => FAILING.has(row.state) || row.moved);
  // A body that was given fails the check unless every line it must carry was found.
  const lacking = body?.lines.some((row) => row.state !== "found");
  return changed || unused || lacking ? 1 : 0;
}

if (isEntry(import.meta)) {
  process.exitCode = main(process.argv.slice(2));
}
