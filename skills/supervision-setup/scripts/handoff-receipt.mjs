/**
 * MQ-353 — read the receipt-check result a handoff carries from before a
 * restart, for the receipt check (`receipt-check.mjs`).
 *
 * In plain words: before a session restarts, it pastes the check's report
 * into its handoff under `## Receipt check`. After a restart onto another
 * machine, the transcripts it read are gone, so the next check takes the
 * operations that report shows used from that section:
 *
 *   story-worker/review: used code-review in <session id> subagent agent-a1
 *
 * gives `story-worker/review` → { performer: "code-review", session:
 * "<session id>", place: "<session id> subagent agent-a1" }. The place is
 * everything after `in`, so a review can show the subagent it ran in; a
 * place the check itself marked carried keeps no second mark. Only `used`
 * lines carry, so a line reading `attempted-failed` or any other state never
 * does. The section's `transcript <id>: read` and `covered` lines name the
 * sessions it read or itself carried, and a used line placed in a subagent
 * names that subagent as read too. Its `since <time>: calls before it are
 * not counted` line, which the check prints when run with `--since`, gives
 * the story start the section was scoped to, so a check for another story
 * can tell its carried uses are not its own. Lines outside that section
 * never count.
 *
 * A review's line (KOD-44, KTD10): for an operation the routing table marks
 * `fresh_context`, the check prints one used line per review, each ending in
 * what the reviewer read and the arguments it called the performer with,
 * as `readDetail` writes them:
 *
 *   story-worker/review: used code-review in <session id> subagent agent-a1; read <head> from <base>; args "base:<sha>"
 *
 * or `read <head> from <base> (dirty tree)`, or `read: none recorded`; then
 * `args none` for a call with none, or `args unknown` where the check found
 * no record of the call, each part set on its own. The arguments are one
 * JSON string, so no text in them can end the line or start another. Several
 * used lines for one operation all carry, in order (`all`); `used` keeps the
 * first, the one `judge` credits when no call of the new run does. A carried
 * line's read and arguments stay with it (`detail`), so a second restart
 * carries them unchanged.
 *
 * An earlier hand-back's check (GRO-85): `readEarlierCheck` reads the same
 * section of the check a sent-back worker pasted into its earlier receipt,
 * for the failing lines a handoff never carries: each operation line there
 * that reads bound-but-unused, attempted-failed, no evidence, or `moved off
 * failing: was <state>`, by key, with the state it failed in. An operation
 * line that starts with no state the check prints is unreadable, so the
 * check refuses the file rather than read it as nothing failing.
 *
 * Plan: docs/plans/2026-09-25-0105-feat-supervision-operating-model-plan.md,
 * U8 and KTD12; the whole place, MQ-377:
 * docs/plans/2026-10-04-0734-feat-receipt-check-credits-calls-that-ran-plan.md,
 * KTD6 and U4; every review and what it read, KOD-44:
 * docs/plans/2026-11-08-kod-44-merge-gate-plan.md, U2 and KTD10; an earlier
 * hand-back's check, GRO-85: docs/plans/2026-12-03-gro-85-earlier-check-plan.md, U1.
 */
import { readFileSync } from "node:fs";

/** The heading of the handoff section that carries an earlier result. */
const HANDOFF_SECTION = "## Receipt check";
/** How a use carried from a handoff is marked where it was found. */
export const CARRIED = "(carried from handoff)";
/** The states that fail the receipt check: exit 1. */
export const FAILING = new Set(["bound-but-unused", "attempted-failed", "no evidence"]);
/** The carried mark as regex text, its special characters escaped. */
const CARRIED_TEXT = CARRIED.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * A review line's detail as regex text: what the reviewer read, then the
 * call's arguments, none or one JSON string, which ends at its first
 * unescaped quote, so no text in it reads as the line's tail.
 */
const DETAIL_TEXT = String.raw`read(?: [0-9a-f]{40} from [0-9a-f]{40}(?: \(dirty tree\))?|: none recorded); args (?:none|unknown|"(?:[^"\\]|\\.)*")`;
/**
 * A used line, plain or shared: its `table/op` key, its performer, its
 * place, and a review's detail, the place less any carried mark, that
 * detail and a shared line's `; also bound to …` tail. The place's first
 * word stops at a `;`, which a shared line can put right after the session
 * id.
 */
const USED_LINE = new RegExp(
  String.raw`^(\S+\/\S+): used (?:\(shared\): )?(\S+) in ([^\s;]+.*?)(?: ${CARRIED_TEXT})?(?:; (${DETAIL_TEXT}))?(?:; also bound to .*)?$`,
);

/**
 * What a review read and its arguments, as its used line ends:
 * `read <head> from <base>`, marked `(dirty tree)` when the tree was not
 * clean, or `read: none recorded`; then `args` and the arguments as one JSON
 * string, or `none`. `record` is the review's record from `review-reads.mjs`;
 * with none, the arguments are `unknown`.
 */
export function readDetail(record) {
  if (!record) return "read: none recorded; args unknown";
  const dirty = record.clean === false ? " (dirty tree)" : "";
  const read = record.head ? `read ${record.head} from ${record.base}${dirty}` : "read: none recorded";
  return `${read}; args ${record.args === null ? "none" : JSON.stringify(record.args)}`;
}

/** The lines of a text's `## Receipt check` section, up to the next `## ` heading; none when it has no such section. */
function sectionOf(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === HANDOFF_SECTION);
  if (start < 0) return [];
  const end = lines.findIndex((line, i) => i > start && line.startsWith("## "));
  return lines.slice(start + 1, end < 0 ? undefined : end);
}

/**
 * An operation's line, from the start of its line: group 1 its `table/op`
 * key, group 2 the text after it, absent for a line holding the key alone.
 */
const OPERATION_LINE = /^(\S+\/\S+):(?: (.*))?$/;
/** The failing states as regex alternatives. */
const FAILING_TEXT = [...FAILING].join("|");
/**
 * The start of each state the check prints after an operation's key
 * (`usualLine` and `usedLine` in `receipt-check.mjs`): used, plain or shared,
 * then its performer; by fallback or unavailable; not reached, then its
 * performer; a failing state, then its performer; or, for a line moved off
 * failing (GRO-85), the failing state it was in, then what it reads now: by
 * fallback, unavailable, not reached, or not in the bindings. Group 1 is a
 * failing state, group 2 a moved line's. A moved line names the state it
 * failed in first, so a third hand-back reads it as failing too.
 */
const STATE_TEXT = new RegExp(
  String.raw`^(?:used (?:\(shared\): )?\S|(?:by fallback|unavailable) \(no performer to find\)|` +
    String.raw`not reached \(declared by caller\) \S|(${FAILING_TEXT}) \S|` +
    String.raw`moved off failing: was (${FAILING_TEXT}), now ` +
    String.raw`(?:(?:by fallback|unavailable) \(no performer to find\)|not reached \(declared by caller\) \S|not in the bindings$))`,
);

/**
 * GRO-85 — what an earlier hand-back's pasted check says failed: each
 * operation whose line there failed, by `table/op` key, with the state it
 * failed in (`failing`); how many operation lines its `## Receipt check`
 * section holds (`operations`), none when it has no such section; and each
 * operation line whose text after its key starts with no state the check
 * prints (`unreadable`), such as a failing state cut short, which reads no
 * state and counts as no operation line, so a mis-saved check cannot pass as
 * one with nothing failing. A `used`, `not reached`, `by fallback` or
 * `unavailable` line is not failing.
 */
export function readEarlierCheck(text) {
  const failing = new Map();
  const unreadable = [];
  let operations = 0;
  for (const line of sectionOf(text).map((each) => each.trimEnd())) {
    const operation = OPERATION_LINE.exec(line);
    if (!operation) continue;
    const [, key, after] = operation;
    const state = STATE_TEXT.exec(after ?? "");
    if (!state) {
      unreadable.push(line);
      continue;
    }
    operations += 1;
    const was = state[1] ?? state[2];
    if (was && !failing.has(key)) failing.set(key, was);
  }
  return { failing, operations, unreadable };
}

/** The line the check prints for its `--since`; group 1 is the time as given. */
const SINCE_LINE = /^since (\S+): calls before it are not counted$/;

/** The keys a section's lines match: each line's first group, for lines that match. */
function keysMatching(lines, pattern) {
  return new Set(lines.flatMap((line) => pattern.exec(line)?.slice(1, 2) ?? []));
}

/**
 * What a handoff's receipt-check section carries: each operation it reports
 * used, by `table/op` key, with the performer, the session it was used in,
 * the whole place and a review's detail: the first such use in `used`, and
 * every one, in order, in `all`; the session ids of the transcripts it read
 * or itself carried; and its `--since` as written, or null when it ran
 * without one, or, where the section holds more than one, all of them
 * joined, which reads as no time.
 */
export function readHandoff(path) {
  const section = sectionOf(readFileSync(path, "utf8"));
  const all = new Map();
  for (const line of section) {
    const match = USED_LINE.exec(line.trimEnd());
    if (!match) continue;
    const [, key, performer, place, detail] = match;
    // The session leads the place, and a subagent's name ends it, in the
    // shape `subagentPlace` (`transcript-uses.mjs`) writes.
    const child = place.split(" subagent ")[1] ?? null;
    const use = { performer, session: place.split(" ")[0], child, place, ...(detail && { detail }) };
    all.set(key, [...(all.get(key) ?? []), use]);
  }
  const used = new Map([...all].map(([key, uses]) => [key, uses[0]]));
  const covered = keysMatching(section, /^transcript (\S+): (?:read|covered) /);
  // The report gives no transcript line for a child thread it read, so a
  // used line placed in one is what shows it was read.
  for (const uses of all.values()) for (const { child } of uses) if (child) covered.add(child);
  // Two since lines name no one story: joined, they read as no time, so they
  // match no `--since` and carry nothing.
  const sinces = section.flatMap((line) => SINCE_LINE.exec(line.trimEnd())?.slice(1, 2) ?? []);
  const since = sinces.length > 0 ? sinces.join(" and ") : null;
  return { used, all, covered, since };
}
