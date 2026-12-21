/**
 * KOD-44 U1 — read records from reviewer transcripts.
 *
 * In plain words: a reviewer runs one fixed read command,
 * `review-read.mjs --checkout <dir> --from <commit>`, before it invokes the
 * review performer. The command prints `head <sha>`, `status <n>` and
 * `base <sha>`. `review-reads.mjs` finds, for each review call a listed
 * session's transcripts (and the subagents and Codex rollouts beside them)
 * hold, the last such output before it: its read record.
 *
 * These transcripts are synthetic, built inline in the record shapes the
 * receipt check's tests use: an assistant record holding `tool_use` blocks,
 * a user record holding each `tool_result`, a subagent under
 * `<session id>/subagents/` with its `agent-<id>.meta.json` sidecar, and a
 * Codex rollout of `item_completed` command records. Paths inside them are
 * placeholders.
 *
 * Plan: docs/plans/2026-11-08-kod-44-merge-gate-plan.md, U1 and KTD3.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { basename, dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error -- no type declarations for this .mjs script
import * as reviewReads from "../skills/supervision-setup/scripts/review-reads.mjs";

// @ts-expect-error -- no type declarations for this .mjs script
import { parseArgs } from "../skills/supervision-setup/scripts/review-read.mjs";

const READ_SCRIPT = "skills/supervision-setup/scripts/review-read.mjs";
const SESSION = "4e440000-0000-4000-8000-000000000001";
const MODEL = "claude-opus-5-5";
const HEAD = "1111111111111111111111111111111111111111";
const BASE = "2a2b2c2d2e2f202122232425262728292a2b2c2d";
const OTHER = "3333333333333333333333333333333333333333";
/** The read command as a reviewer runs it from an installed plugin. */
const INSTALLED =
  "/Users/maintainer/.claude/plugins/cache/grove/grove/0.3.6/skills/supervision-setup/scripts/review-read.mjs";
const READ = `node ${INSTALLED} --checkout /Users/maintainer/work/repo --from origin/main`;
const REVIEW = "compound-engineering:ce-code-review";
/** The arguments the read record carries for `READ`. */
const READ_ARGS = { script: INSTALLED, checkout: "/Users/maintainer/work/repo", from: "origin/main" };

type Review = {
  thread: string;
  place: string;
  session: string;
  context: string;
  fresh: boolean;
  model: string | null;
  at: string | null;
  skill: string;
  args: string | null;
  outcome: string;
  head: string | null;
  clean: boolean | null;
  base: string | null;
  baseNamed: boolean | null;
  read: ReadArgs | null;
  rollout: boolean;
  skillFile?: string | null;
  skillWritten?: boolean;
};
type ReadArgs = { script: string; checkout: string; from: string };
type Listed = { session_id: string; path: string };
interface ReviewReadsModule {
  readReviewReads(
    listed: Listed[],
    options?: { skills?: string[] | null; rollouts?: string[] },
  ): { reviews: Review[]; missing: { session_id: string; path: string; rollout: boolean }[] };
  isReadCommand(line: string): boolean;
  readCommandArgs(line: string): ReadArgs | null;
  readTriple(text: string): { head: string; status: number; base: string } | null;
  namesBase(args: string | null, base: string | null): boolean | null;
}
const { readReviewReads, isReadCommand, readCommandArgs, readTriple, namesBase } =
  reviewReads as unknown as ReviewReadsModule;

type Result = { content: unknown; is_error?: boolean } | null;
type Call = [Record<string, unknown>, Result];

const ok = (content: string): Result => ({ content, is_error: false });
const bash = (command: string) => ({ type: "tool_use", name: "Bash", input: { command } });
const skill = (name: string, args?: string) => ({
  type: "tool_use",
  name: "Skill",
  input: args === undefined ? { skill: name } : { skill: name, args },
});
/** The read command's three labelled lines. */
const labelled = (head = HEAD, status = 0, base = BASE) => `head ${head}\nstatus ${status}\nbase ${base}\n`;
/** The read command, run, printing its labelled lines. */
const read = (head = HEAD, status = 0, base = BASE): Call => [bash(READ), ok(labelled(head, status, base))];
/** The review performer, told to diff from a base. */
const review = (base = BASE, name = REVIEW): Call => [
  skill(name, `mode:agent base:${base}`),
  ok("Launching skill"),
];

const jsonl = (lines: unknown[]) => lines.map((line) => `${JSON.stringify(line)}\n`).join("");

/**
 * Claude Code transcript lines holding these calls in order, each in its own
 * assistant record with this model (none when null) and a timestamp, and each
 * answered by its result unless that is null.
 */
function claudeLines(calls: Call[], model: string | null = MODEL) {
  return calls.flatMap(([call, result], i) => {
    const id = `toolu_${i}_${Math.random().toString(36).slice(2)}`;
    const timestamp = `2026-11-08T10:${String(i).padStart(2, "0")}:00.000Z`;
    const message = { ...(model === null ? {} : { model }), content: [{ ...call, id }] };
    const lines: unknown[] = [{ type: "assistant", sessionId: SESSION, timestamp, message }];
    if (result) {
      const answer = { type: "tool_result", tool_use_id: id, ...result };
      lines.push({ type: "user", sessionId: SESSION, timestamp, message: { content: [answer] } });
    }
    return lines;
  });
}

type Subagent = { id: string; sidecar: Record<string, unknown> | null; calls: Call[]; model?: string | null };

const dirs: string[] = [];
function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fork transcript's replay of the parent's `Agent` call, by its tool use id. */
function agentReplay(toolUseId: unknown) {
  return { type: "assistant", message: { content: [{ type: "tool_use", name: "Agent", id: toolUseId, input: {} }] } };
}

/** A listed session whose main transcript holds `main`, with these subagents beside it. */
function session(main: Call[], ...subagents: Subagent[]): Listed[] {
  const dir = tempDir("review-reads-");
  const path = join(dir, `${SESSION}.jsonl`);
  writeFileSync(path, jsonl(claudeLines(main)));
  const subDir = join(dir, SESSION, "subagents");
  mkdirSync(subDir, { recursive: true });
  for (const sub of subagents) {
    const replay = sub.sidecar?.isFork === true || sub.sidecar?.agentType === "fork"
      ? [agentReplay(sub.sidecar.toolUseId)]
      : [];
    writeFileSync(join(subDir, `agent-${sub.id}.jsonl`), jsonl([...replay, ...claudeLines(sub.calls, sub.model)]));
    if (sub.sidecar) writeFileSync(join(subDir, `agent-${sub.id}.meta.json`), JSON.stringify(sub.sidecar));
  }
  return [{ session_id: SESSION, path }];
}

const FRESH_SIDECAR = { agentType: "general-purpose", description: "review" };
const FORK_SIDECAR = { agentType: "fork", isFork: true, toolUseId: "toolu_parent" };
/** A fresh reviewer subagent holding these calls. */
const reviewer = (...calls: Call[]): Subagent => ({ id: "a1", sidecar: FRESH_SIDECAR, calls });

/** The reviews these listed transcripts hold, failing on a missing one. */
function reviewsOf(listed: Listed[], options = {}) {
  const { reviews, missing } = readReviewReads(listed, options);
  expect(missing).toEqual([]);
  return reviews;
}

describe("read records from a Claude Code reviewer subagent", () => {
  it("a fresh subagent runs the read command, then the review with that base: one record", () => {
    const listed = session([], reviewer(read(), review()));
    const reviews = reviewsOf(listed);
    expect(reviews).toEqual([
      {
        thread: realpathSync(join(dirname(listed[0]!.path), SESSION, "subagents", "agent-a1.jsonl")),
        place: `${SESSION} subagent agent-a1`,
        session: SESSION,
        context: "fresh subagent",
        fresh: true,
        model: MODEL,
        at: "2026-11-08T10:01:00.000Z",
        skill: REVIEW,
        args: `mode:agent base:${BASE}`,
        outcome: "ran",
        head: HEAD,
        clean: true,
        base: BASE,
        baseNamed: true,
        read: READ_ARGS,
        rollout: false,
      },
    ]);
  });

  it.each([
    ["isFork alone", { isFork: true, toolUseId: "toolu_parent" }],
    ["agentType fork alone", { agentType: "fork", toolUseId: "toolu_parent" }],
    ["both markers", FORK_SIDECAR],
  ])("a Claude fork marked by %s drops copied reviews and starts with no copied read", (_marker, sidecar) => {
    const listed = session([], reviewer(read(), review()));
    const folder = join(dirname(listed[0]!.path), SESSION, "subagents");
    writeFileSync(join(folder, "agent-f1.meta.json"), JSON.stringify({ ...sidecar, parentAgentId: "a1" }));
    writeFileSync(join(folder, "agent-f1.jsonl"), jsonl([...claudeLines([read(), review()]), agentReplay("toolu_parent"), ...claudeLines([review()])]));
    const reviews = reviewsOf(listed);
    expect(reviews).toHaveLength(2);
    const fork = reviews.filter((record) => record.place.endsWith("agent-f1"));
    expect(fork).toHaveLength(1);
    expect(fork[0]).toMatchObject({ fresh: true, head: null, read: null });
  });

  it("a read result after a Skill call in the same message cannot supply its triple", () => {
    const listed = session([]);
    const lines = [
      { type: "assistant", timestamp: "2026-11-08T10:00:00Z", message: { content: [
        { ...bash(READ), id: "read" }, { ...skill(REVIEW, BASE), id: "review" },
      ] } },
      { type: "user", message: { content: [
        { type: "tool_result", tool_use_id: "read", content: labelled() },
        { type: "tool_result", tool_use_id: "review", content: "Launching skill" },
      ] } },
    ];
    writeFileSync(listed[0]!.path, jsonl(lines));
    expect(reviewsOf(listed)[0]).toMatchObject({ head: null, read: null });
  });

  it("two read outputs before one review call: the record takes the later one", () => {
    const [record] = reviewsOf(session([], reviewer(read(OTHER, 0, OTHER), read(), review())));
    expect(record).toMatchObject({ head: HEAD, base: BASE, clean: true, baseNamed: true });
  });

  it("the same reads chained with other commands in one call, unlabelled: no read record", () => {
    const chained = `git rev-parse HEAD; git status --porcelain | wc -l; git merge-base HEAD origin/main`;
    const [record] = reviewsOf(session([], reviewer([bash(chained), ok(`${HEAD}\n0\n${BASE}\n`)], review())));
    expect(record).toMatchObject({ head: null, clean: null, base: null, baseNamed: null });
  });

  it.each([
    ["a `;`", `cd /Users/maintainer/work/repo; ${READ}`],
    ["a `&&`", `cd /Users/maintainer/work/repo && ${READ}`],
    ["a `||`", `${READ} || true`],
    ["a pipe", `${READ} | cat`],
    ["a background `&`", `${READ} &`],
    ["a newline", `true\n${READ}`],
    ["a `$(...)`", `node ${INSTALLED} --checkout $(pwd) --from origin/main`],
    ["backticks", `node ${INSTALLED} --checkout \`pwd\` --from origin/main`],
    ["a subshell", `(${READ})`],
    ["a redirection", `${READ} > /Users/maintainer/out.txt`],
    ["an input redirection", `${READ} < /dev/null`],
  ])("the read command chained with %s, even labelled: no read record", (_what, line) => {
    const [record] = reviewsOf(session([], reviewer([bash(line), ok(labelled())], review())));
    expect(record).toMatchObject({ head: null, base: null });
  });

  it("a review call whose arguments name a base other than the recorded one: not matching", () => {
    const [record] = reviewsOf(session([], reviewer(read(), review(OTHER))));
    expect(record).toMatchObject({ head: HEAD, base: BASE, baseNamed: false });
  });

  it("a non-empty status: the record says dirty", () => {
    const [record] = reviewsOf(session([], reviewer(read(HEAD, 3), review())));
    expect(record).toMatchObject({ head: HEAD, clean: false });
  });

  it("a fork subagent with a valid triple: the record is not fresh", () => {
    const fork = { id: "f1", sidecar: FORK_SIDECAR, calls: [read(), review()] };
    const [record] = reviewsOf(session([], fork));
    expect(record).toMatchObject({ context: "fork", fresh: false, head: HEAD, base: BASE });
  });

  it("a Claude fork whose sidecar has no toolUseId credits no read or review, even after an Agent replay with no id", () => {
    const listed = session([]);
    const folder = join(dirname(listed[0]!.path), SESSION, "subagents");
    writeFileSync(join(folder, "agent-f1.meta.json"), JSON.stringify({ agentType: "fork", isFork: true }));
    writeFileSync(join(folder, "agent-f1.jsonl"), jsonl([agentReplay(undefined), ...claudeLines([read(), review()])]));
    expect(reviewsOf(listed)).toEqual([]);
  });

  it("a Claude fork whose toolUseId matches no Agent replay credits no read or review", () => {
    const listed = session([]);
    const folder = join(dirname(listed[0]!.path), SESSION, "subagents");
    writeFileSync(join(folder, "agent-f1.meta.json"), JSON.stringify(FORK_SIDECAR));
    writeFileSync(join(folder, "agent-f1.jsonl"), jsonl([agentReplay("toolu_other"), ...claudeLines([read(), review()])]));
    expect(reviewsOf(listed)).toEqual([]);
  });

  it("a tool_result carried by an assistant record supplies no triple", () => {
    const listed = session([]);
    const lines = [
      { type: "assistant", timestamp: "2026-11-08T10:00:00Z", message: { content: [{ ...bash(READ), id: "read" }] } },
      { type: "assistant", timestamp: "2026-11-08T10:00:01Z", message: { content: [
        { type: "tool_result", tool_use_id: "read", content: labelled() },
      ] } },
      { type: "assistant", timestamp: "2026-11-08T10:00:02Z", message: { content: [{ ...skill(REVIEW, BASE), id: "review" }] } },
    ];
    writeFileSync(listed[0]!.path, jsonl(lines));
    expect(reviewsOf(listed)[0]).toMatchObject({ head: null, read: null });
  });

  it("a fresh sidecar's toolUseId does not impose a fork cutoff", () => {
    const sub = { id: "a1", sidecar: { ...FRESH_SIDECAR, toolUseId: "toolu_parent" }, calls: [read(), review()] };
    expect(reviewsOf(session([], sub))[0]).toMatchObject({ fresh: true, head: HEAD });
  });

  it("a subagent with no sidecar: not fresh", () => {
    const bare = { id: "n1", sidecar: null, calls: [read(), review()] };
    const [record] = reviewsOf(session([], bare));
    expect(record).toMatchObject({ context: "subagent with no sidecar", fresh: false, head: HEAD });
  });

  it("the review call comes before any triple: a record with no head", () => {
    const [record] = reviewsOf(session([], reviewer(review(), read())));
    expect(record).toMatchObject({ head: null, clean: null, base: null, baseNamed: null, read: null });
  });

  it("the record carries the read command's script, --checkout and --from, unquoted", () => {
    const line = `node "${INSTALLED}" --from main --checkout '/Users/maintainer/a b'`;
    const [record] = reviewsOf(session([], reviewer([bash(line), ok(labelled())], review())));
    expect(record?.read).toEqual({ script: INSTALLED, checkout: "/Users/maintainer/a b", from: "main" });
  });

  it("the record carries the arguments of the read that gave its triple, not of a later failed one", () => {
    const first = `node ${INSTALLED} --checkout /Users/maintainer/work/one --from main`;
    const second = `node ${INSTALLED} --checkout /Users/maintainer/work/two --from main`;
    const failed = { content: "Exit code 1\nreview-read: no commit", is_error: true };
    const [record] = reviewsOf(session([], reviewer([bash(first), ok(labelled())], [bash(second), failed], review())));
    expect(record?.read).toEqual({ script: INSTALLED, checkout: "/Users/maintainer/work/one", from: "main" });
  });

  it("two reads before one review: the record carries the later read's arguments", () => {
    const other = `node scripts/review-read.mjs --checkout . --from ${OTHER}`;
    const [record] = reviewsOf(session([], reviewer(read(), [bash(other), ok(labelled())], review())));
    expect(record?.read).toEqual({ script: "scripts/review-read.mjs", checkout: ".", from: OTHER });
  });

  it("a command line that names a SHA whose result is an error: no head taken", () => {
    const line = `node ${INSTALLED} --checkout /Users/maintainer/work/repo --from ${BASE}`;
    const failed = { content: "Exit code 1\nreview-read: not a git checkout", is_error: true };
    const [record] = reviewsOf(session([], reviewer([bash(line), failed], review())));
    expect(record).toMatchObject({ head: null, base: null });
  });

  it("an error result that still carries the labels: no head taken", () => {
    const failed = { content: `Exit code 1\n${labelled()}`, is_error: true };
    const [record] = reviewsOf(session([], reviewer([bash(READ), failed], review())));
    expect(record).toMatchObject({ head: null });
  });

  it("a read command with no result yet: no head taken", () => {
    const [record] = reviewsOf(session([], reviewer([bash(READ), null], review())));
    expect(record).toMatchObject({ head: null });
  });

  it("a later failed read keeps the earlier triple", () => {
    const failed = { content: "Exit code 1\nreview-read: no commit", is_error: true };
    const [record] = reviewsOf(session([], reviewer(read(), [bash(READ), failed], review())));
    expect(record).toMatchObject({ head: HEAD, base: BASE });
  });

  it("a hand-typed printf with the same three labelled lines: not credited", () => {
    const printf = `printf 'head ${HEAD}\\nstatus 0\\nbase ${BASE}\\n'`;
    const [record] = reviewsOf(session([], reviewer([bash(printf), ok(labelled())], review())));
    expect(record).toMatchObject({ head: null, base: null });
  });

  it("a result missing a label: no triple", () => {
    const partial = ok(`head ${HEAD}\nbase ${BASE}\n`);
    const [record] = reviewsOf(session([], reviewer([bash(READ), partial], review())));
    expect(record).toMatchObject({ head: null });
  });

  it("the main session's own review calls carry the main session's context, never fresh", () => {
    const [record] = reviewsOf(session([read(), review()]));
    expect(record).toMatchObject({ place: SESSION, context: "main session", fresh: false, head: HEAD });
  });

  it("reads each transcript apart: a triple in the main session does not reach a subagent's review", () => {
    const reviews = reviewsOf(session([read()], reviewer(review())));
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ fresh: true, head: null });
  });

  it("a model the transcript does not record is null", () => {
    const sub = { id: "m1", sidecar: FRESH_SIDECAR, calls: [read(), review()], model: null };
    const [record] = reviewsOf(session([], sub));
    expect(record?.model).toBeNull();
  });

  it("a Skill call with no args: args null, and the base is not named", () => {
    const [record] = reviewsOf(session([], reviewer(read(), [skill(REVIEW), ok("Launching skill")])));
    expect(record).toMatchObject({ args: null, head: HEAD, baseNamed: false });
  });

  it("a filter keeps only the review calls it names, by unqualified name", () => {
    const listed = session([], reviewer(read(), [skill("ce-work"), ok("ok")], review()));
    expect(reviewsOf(listed).map((r) => r.skill)).toEqual(["ce-work", REVIEW]);
    expect(reviewsOf(listed, { skills: ["ce-code-review"] }).map((r) => r.skill)).toEqual([REVIEW]);
    expect(reviewsOf(listed, { skills: ["other:ce-code-review"] }).map((r) => r.skill)).toEqual([REVIEW]);
    expect(reviewsOf(listed, { skills: ["doc-review"] })).toEqual([]);
  });

  it("a refused review call keeps its outcome", () => {
    const refused = { content: "<tool_use_error>denied</tool_use_error>", is_error: true };
    const [record] = reviewsOf(session([], reviewer(read(), [skill(REVIEW, BASE), refused])));
    expect(record).toMatchObject({ outcome: "failed", head: HEAD });
  });
});

describe("which command lines are the read command", () => {
  it.each([
    ["an absolute path in a plugin cache", READ],
    ["node with a double-quoted path", `node "${INSTALLED}" --checkout /Users/maintainer/work/repo --from main`],
    ["node with a single-quoted path", `node '${INSTALLED}' --from main --checkout '/Users/maintainer/a b'`],
    ["an absolute node", `/opt/homebrew/bin/node ${INSTALLED} --checkout . --from ${BASE}`],
    ["a relative path", "node scripts/review-read.mjs --checkout . --from origin/main"],
    ["the script with no node", `${INSTALLED} --checkout . --from main`],
    ["surrounding whitespace", `  ${READ}  `],
    ["quoted values", `node ${INSTALLED} --checkout "/Users/maintainer/work/repo" --from "origin/main"`],
  ])("recognises %s", (_what, line) => {
    expect(isReadCommand(line)).toBe(true);
    expect(readCommandArgs(line)).not.toBeNull();
  });

  it("gives the recognised script, --checkout and --from, in either order", () => {
    expect(readCommandArgs(READ)).toEqual(READ_ARGS);
    expect(readCommandArgs(`/opt/homebrew/bin/node '${INSTALLED}' --from "${BASE}" --checkout .`)).toEqual({
      script: INSTALLED,
      checkout: ".",
      from: BASE,
    });
    expect(readCommandArgs(`${INSTALLED} --checkout . --from main`)).toEqual({ script: INSTALLED, checkout: ".", from: "main" });
  });

  it.each([
    ["another script", "node /Users/maintainer/review-reads.mjs --checkout . --from main"],
    ["a name that only ends like it", "node /Users/maintainer/my-review-read.mjs --checkout . --from main"],
    ["a missing --from", `node ${INSTALLED} --checkout .`],
    ["a missing value", `node ${INSTALLED} --checkout . --from`],
    ["an extra flag", `node ${INSTALLED} --checkout . --from main --json`],
    ["a repeated flag", `node ${INSTALLED} --checkout . --checkout . --from main`],
    ["an `=` form", `node ${INSTALLED} --checkout=. --from=main`],
    ["a node flag", `node --inspect ${INSTALLED} --checkout . --from main`],
    ["an env prefix", `GIT_DIR=/x node ${INSTALLED} --checkout . --from main`],
    ["a variable", `node ${INSTALLED} --checkout . --from $BASE`],
    ["an unterminated quote", `node "${INSTALLED} --checkout . --from main`],
    ["a different interpreter", `bun ${INSTALLED} --checkout . --from main`],
    ["an empty line", ""],
  ])("does not recognise %s", (_what, line) => {
    expect(isReadCommand(line)).toBe(false);
    expect(readCommandArgs(line)).toBeNull();
  });
});

describe("the labelled lines and the base a review names", () => {
  it("takes the three labelled lines, each once", () => {
    expect(readTriple(labelled(HEAD, 2, BASE))).toEqual({ head: HEAD, status: 2, base: BASE });
    expect(readTriple(`head ${HEAD}\nstatus 0\n`)).toBeNull();
    expect(readTriple(`${labelled()}head ${OTHER}\n`)).toBeNull();
    expect(readTriple(`head ${HEAD.slice(0, 39)}\nstatus 0\nbase ${BASE}\n`)).toBeNull();
  });

  it("names the base by its full sha or a word-bounded prefix of at least seven hex chars", () => {
    expect(namesBase(`base:${BASE}`, BASE)).toBe(true);
    expect(namesBase(`diff from ${BASE.slice(0, 7)} please`, BASE)).toBe(true);
    expect(namesBase(`diff from ${BASE.slice(0, 7).toUpperCase()}`, BASE)).toBe(true);
    expect(namesBase(`diff from ${BASE.slice(0, 6)}`, BASE)).toBe(false);
    expect(namesBase(`diff from ${OTHER}`, BASE)).toBe(false);
    expect(namesBase(`diff from x${BASE.slice(0, 12)}`, BASE)).toBe(false);
    expect(namesBase(null, BASE)).toBe(false);
    expect(namesBase(`base:${BASE}`, null)).toBeNull();
  });

  it("a 41-character hex token beside the base makes baseNamed false", () => {
    expect(namesBase(`base:${BASE} ${"f".repeat(41)}`, BASE)).toBe(false);
  });

  it("is true only when every hex token the arguments hold is a prefix of the base", () => {
    const decoy = "f".repeat(40);
    expect(namesBase(`base:${decoy} also ${BASE.slice(0, 7)}`, BASE)).toBe(false);
    expect(namesBase(`base:${BASE} then ${OTHER.slice(0, 7)}`, BASE)).toBe(false);
    expect(namesBase(`base:${BASE}`, BASE)).toBe(true);
    expect(namesBase(`base:${BASE.slice(0, 7)}`, BASE)).toBe(true);
    expect(namesBase(`base:${OTHER}`, BASE)).toBe(false);
    expect(namesBase(`base:${BASE} (${BASE.slice(0, 10)})`, BASE)).toBe(true);
    expect(namesBase("mode:agent", BASE)).toBe(false);
  });

  it("a review whose arguments name a decoy commit beside the base: not matching", () => {
    const decoy: Call = [skill(REVIEW, `base:${OTHER} also ${BASE.slice(0, 7)}`), ok("ok")];
    const [record] = reviewsOf(session([], reviewer(read(), decoy)));
    expect(record?.baseNamed).toBe(false);
  });

  it("a review naming a 7-char prefix of the recorded base matches", () => {
    const short: Call = [skill(REVIEW, `base:${BASE.slice(0, 7)}`), ok("ok")];
    const [record] = reviewsOf(session([], reviewer(read(), short)));
    expect(record?.baseNamed).toBe(true);
  });
});

const ROLLOUT_ID = "01a40000-0000-7000-8000-0000000000f1";

/** A Codex `CommandExecution` record running this line, completed unless said, printing `stdout`. */
function command(line: string, stdout: string, status = "completed", skillName?: string) {
  const part = skillName
    ? { type: "read", cmd: line, name: "SKILL.md", path: `/Users/maintainer/.codex/skills/${skillName}/SKILL.md` }
    : { type: "unknown", cmd: line };
  const item = {
    type: "CommandExecution",
    id: `cmd-${Math.random().toString(36).slice(2)}`,
    command: ["/bin/zsh", "-lc", line],
    parsed_cmd: [part],
    status,
    ...(status === "completed" ? { exit_code: 0 } : { exit_code: 1 }),
    stdout,
    stderr: "",
  };
  return { type: "event_msg", timestamp: "2026-11-08T11:00:00.000Z", payload: { type: "item_completed", item } };
}

/** A turn's start, as a Codex rollout records it: `codex exec` writes one, and each resume one more. */
const TASK_STARTED = { type: "event_msg", timestamp: "2026-11-08T11:00:00.000Z", payload: { type: "task_started" } };
/** How a rollout began: its `session_meta` `source` (none when undefined) and how many turns it started. */
type Run = { source?: unknown; tasks?: number };

/**
 * A Codex thread's lines: its `session_meta` (forked from a thread when
 * `forkedFrom` names one), a first `task_started` unless `tasks` is 0, these
 * records, then any further `task_started`, as a resume appends them. By
 * default a single `codex exec` run.
 */
function threadLines(id: string, records: unknown[], forkedFrom: string | null, run: Run) {
  const source = "source" in run ? run.source : "exec";
  const tasks = run.tasks ?? 1;
  const payload = { id, ...(source !== undefined && { source }), ...(forkedFrom && { forked_from_id: forkedFrom, subagent_history_start_ordinal: 1 }) };
  const starts = Array.from({ length: tasks }, () => TASK_STARTED);
  return [{ type: "session_meta", payload }, ...starts.slice(0, 1), ...records, ...starts.slice(1)]
    .map((record, ordinal) => ({ ...(record as object), ordinal }));
}

/** A Codex rollout holding these records, forked from a thread when `forkedFrom` names one. */
function rollout(records: unknown[], forkedFrom: string | null = null, run: Run = {}) {
  const day = join(tempDir("review-reads-codex-"), "sessions", "2026", "11", "08");
  mkdirSync(day, { recursive: true });
  const path = join(day, `rollout-2026-11-08T11-00-00-${ROLLOUT_ID}.jsonl`);
  writeFileSync(path, jsonl(threadLines(ROLLOUT_ID, records, forkedFrom, run)));
  return path;
}

const CODEX_REVIEW = command(
  "sed -n '1,200p' /Users/maintainer/.codex/skills/ce-code-review/SKILL.md",
  "---\nname: ce-code-review\n---\n",
  "completed",
  "ce-code-review",
);

describe("read records from a Codex rollout", () => {
  it("a Codex fork drops copied reviews and starts with no copied read", () => {
    const path = rollout([], PARENT_FORK);
    writeFileSync(path, jsonl([
      { type: "session_meta", ordinal: 0, payload: { id: ROLLOUT_ID, forked_from_id: PARENT_FORK, subagent_history_start_ordinal: 10 } },
      { type: "session_meta", ordinal: 0, payload: { id: PARENT_FORK } },
      { ...TASK_STARTED, ordinal: 2 },
      { ...command(READ, labelled()), ordinal: 3 },
      { ...CODEX_REVIEW, ordinal: 4 },
      { type: "event_msg", ordinal: 10, payload: { type: "thread_settings_applied" } },
      { ...TASK_STARTED, ordinal: 11 },
      { ...CODEX_REVIEW, ordinal: 12 },
    ]));
    const reviews = reviewsOf([], { rollouts: [path] });
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ head: null, read: null });
  });

  it.each([undefined, null, -1, 1.5, "1"])("a fork with invalid start ordinal %j credits no read or review", (start) => {
    const path = rollout([], PARENT_FORK);
    writeFileSync(path, jsonl([
      { type: "session_meta", ordinal: 0, payload: { id: ROLLOUT_ID, forked_from_id: PARENT_FORK, subagent_history_start_ordinal: start } },
      { ...command(READ, labelled()), ordinal: 1 }, { ...CODEX_REVIEW, ordinal: 2 },
    ]));
    expect(reviewsOf([], { rollouts: [path] })).toEqual([]);
  });

  it("a fork's review at its start ordinal is credited, and one just below it is not", () => {
    const path = rollout([], PARENT_FORK);
    writeFileSync(path, jsonl([
      { type: "session_meta", ordinal: 0, payload: { id: ROLLOUT_ID, forked_from_id: PARENT_FORK, subagent_history_start_ordinal: 5 } },
      { ...command(READ, labelled()), ordinal: 3 },
      { ...CODEX_REVIEW, timestamp: "2026-11-08T11:00:04.000Z", ordinal: 4 },
      { ...CODEX_REVIEW, timestamp: "2026-11-08T11:00:05.000Z", ordinal: 5 },
    ]));
    const reviews = reviewsOf([], { rollouts: [path] });
    expect(reviews.map((r) => r.at)).toEqual(["2026-11-08T11:00:05.000Z"]);
    expect(reviews[0]).toMatchObject({ head: null, read: null });
  });

  it("a fork holding a record with a negative ordinal credits no read or review", () => {
    const path = rollout([], PARENT_FORK);
    writeFileSync(path, jsonl([
      { type: "session_meta", ordinal: 0, payload: { id: ROLLOUT_ID, forked_from_id: PARENT_FORK, subagent_history_start_ordinal: 1 } },
      { ...command(READ, labelled()), ordinal: -1 }, { ...CODEX_REVIEW, ordinal: 2 },
    ]));
    expect(reviewsOf([], { rollouts: [path] })).toEqual([]);
  });

  it("a fork whose records have no ordinal credits no read or review", () => {
    const path = rollout([], PARENT_FORK);
    writeFileSync(path, jsonl([
      { type: "session_meta", payload: { id: ROLLOUT_ID, forked_from_id: PARENT_FORK, subagent_history_start_ordinal: 1 } },
      command(READ, labelled()), CODEX_REVIEW,
    ]));
    expect(reviewsOf([], { rollouts: [path] })).toEqual([]);
  });

  it("a rollout with no forked_from_id needs neither a start ordinal nor record ordinals", () => {
    const path = rollout([]);
    writeFileSync(path, jsonl([
      { type: "session_meta", payload: { id: ROLLOUT_ID, source: "exec" } },
      TASK_STARTED, command(READ, labelled()), CODEX_REVIEW,
    ]));
    expect(reviewsOf([], { rollouts: [path] })[0]).toMatchObject({ head: HEAD, base: BASE });
  });

  it("a rollout given by the caller with the read command and no forked_from_id: one fresh record", () => {
    const path = rollout([command(READ, labelled()), CODEX_REVIEW]);
    const { reviews, missing } = readReviewReads([], { rollouts: [path] });
    expect(missing).toEqual([]);
    expect(reviews).toEqual([
      {
        thread: realpathSync(path),
        place: ROLLOUT_ID,
        session: ROLLOUT_ID,
        context: "fresh subagent",
        fresh: true,
        model: null,
        at: "2026-11-08T11:00:00.000Z",
        skill: "ce-code-review",
        args: null,
        outcome: "ran",
        head: HEAD,
        clean: true,
        base: BASE,
        baseNamed: false,
        read: READ_ARGS,
        skillFile: "/Users/maintainer/.codex/skills/ce-code-review/SKILL.md",
        skillWritten: false,
        rollout: true,
      },
    ]);
  });

  it.each([
    ["an interactive vscode source", { source: "vscode" }],
    ["an interactive cli source", { source: "cli" }],
    ["a subagent's object source", { source: { subagent: { parent_thread_id: PARENT_FORK } } }],
    ["no source", { source: undefined }],
    ["an exec run resumed, two task_started", { tasks: 2 }],
    ["an exec run with no task_started", { tasks: 0 }],
  ])("a caller-named rollout with %s and no forked_from_id: not fresh", (_what, run) => {
    const path = rollout([command(READ, labelled()), CODEX_REVIEW], null, run);
    const [record] = readReviewReads([], { rollouts: [path] }).reviews;
    expect(record).toMatchObject({ context: "named rollout not a single exec run", fresh: false, head: HEAD });
  });

  it("a caller-named rollout with no session_meta: not fresh", () => {
    const path = rollout([], null);
    writeFileSync(path, jsonl([TASK_STARTED, command(READ, labelled()), CODEX_REVIEW]));
    const [record] = readReviewReads([], { rollouts: [path] }).reviews;
    expect(record).toMatchObject({ context: "subagent with no session_meta", fresh: false });
  });

  it("a caller-named rollout whose session_meta has no payload: not fresh, and no throw", () => {
    const path = rollout([], null);
    writeFileSync(path, jsonl([{ type: "session_meta" }, TASK_STARTED, command(READ, labelled()), CODEX_REVIEW]));
    const [record] = readReviewReads([], { rollouts: [path] }).reviews;
    expect(record).toMatchObject({ context: "named rollout not a single exec run", fresh: false });
  });

  it("the same rollout listed and named by the caller: one record per review call, with the listed context", () => {
    const path = rollout([command(READ, labelled()), CODEX_REVIEW]);
    const listed = [{ session_id: ROLLOUT_ID, path }];
    for (const named of [path, realpathSync(path), path.replace("/sessions/", "/sessions/./")]) {
      const reviews = reviewsOf(listed, { rollouts: [named] });
      expect(reviews).toHaveLength(1);
      expect(reviews[0]).toMatchObject({ place: ROLLOUT_ID, context: "main session", fresh: false });
    }
  });

  it("a rollout named twice by the caller: one record per review call", () => {
    const path = rollout([command(READ, labelled()), CODEX_REVIEW]);
    expect(reviewsOf([], { rollouts: [path, path] })).toHaveLength(1);
  });

  it("a rollout with forked_from_id: not fresh", () => {
    const path = rollout([command(READ, labelled()), CODEX_REVIEW], "01a40000-0000-7000-8000-0000000000aa");
    const [record] = readReviewReads([], { rollouts: [path] }).reviews;
    expect(record).toMatchObject({ context: "fork", fresh: false, head: HEAD });
  });

  it("a failed or chained read command in a rollout: no head taken", () => {
    const failed = command(READ, labelled(), "failed");
    const chained = command(`cd /Users/maintainer/work/repo && ${READ}`, labelled());
    const path = rollout([failed, chained, CODEX_REVIEW]);
    const [record] = readReviewReads([], { rollouts: [path] }).reviews;
    expect(record).toMatchObject({ head: null, base: null });
  });

  it("a listed Codex rollout is the main session", () => {
    const path = rollout([command(READ, labelled()), CODEX_REVIEW]);
    const [record] = reviewsOf([{ session_id: ROLLOUT_ID, path }]);
    expect(record).toMatchObject({ place: ROLLOUT_ID, context: "main session", fresh: false, head: HEAD });
  });
});

const CHILD_ID = "01a40000-0000-7000-8000-0000000000c1";
const GRANDCHILD_ID = "01a40000-0000-7000-8000-0000000000c2";
/** A second parent rollout, whose id sorts after `ROLLOUT_ID`. */
const SECOND_ID = "01a40000-0000-7000-8000-0000000000f2";
const PARENT_FORK = "01a40000-0000-7000-8000-0000000000aa";

/** A `started` activity naming the child thread it started, as a Codex rollout records it. */
const started = (threadId: string) => ({
  type: "event_msg",
  timestamp: "2026-11-08T11:00:00.000Z",
  payload: {
    type: "item_completed",
    item: { type: "SubAgentActivity", id: `call_${threadId.slice(-2)}`, kind: "started", agent_thread_id: threadId },
  },
});

type Thread = { id: string; records: unknown[]; forkedFrom?: string };
/** How a Codex subagent's rollout begins: its source is an object, not `exec`. */
const CHILD_RUN: Run = { source: { subagent: { parent_thread_id: ROLLOUT_ID } } };

/**
 * A Codex home whose `sessions/` holds a parent rollout and these child
 * rollouts, each in its own date folder; returns the parent's path. A child
 * a parent starts but that is not written here is missing.
 */
function codexHome(parent: unknown[], parentForkedFrom: string | null, ...threads: Thread[]) {
  const sessions = join(tempDir("review-reads-codex-home-"), "sessions");
  const write = (day: string, { id, records, forkedFrom }: Thread, run: Run) => {
    const folder = join(sessions, "2026", "11", day);
    mkdirSync(folder, { recursive: true });
    const path = join(folder, `rollout-2026-11-${day}T11-00-00-${id}.jsonl`);
    writeFileSync(path, jsonl(threadLines(id, records, forkedFrom ?? null, run)));
    return path;
  };
  const root = write("08", { id: ROLLOUT_ID, records: parent, ...(parentForkedFrom && { forkedFrom: parentForkedFrom }) }, {});
  for (const thread of threads) write("09", thread, CHILD_RUN);
  return root;
}

const childReview = [command(READ, labelled()), CODEX_REVIEW];

describe("read records from the Codex child threads a rollout started", () => {
  it("a listed rollout that starts a child whose rollout is missing: the child is missing once, by thread id", () => {
    const path = codexHome([started(CHILD_ID)], null);
    const { missing } = readReviewReads([{ session_id: ROLLOUT_ID, path }]);
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({ session_id: CHILD_ID });
    expect(missing[0]?.path).toContain(CHILD_ID);
  });

  it("the same missing child started by two records: still missing once", () => {
    const path = codexHome([started(CHILD_ID), started(CHILD_ID)], null);
    const { missing } = readReviewReads([{ session_id: ROLLOUT_ID, path }]);
    expect(missing.map((m) => m.session_id)).toEqual([CHILD_ID]);
  });

  it("the same missing grandchild started by the parent and by a found child: still missing once", () => {
    const child = { id: CHILD_ID, records: [started(GRANDCHILD_ID)] };
    const path = codexHome([started(CHILD_ID), started(GRANDCHILD_ID)], null, child);
    const { missing } = readReviewReads([{ session_id: ROLLOUT_ID, path }]);
    expect(missing.map((m) => m.session_id)).toEqual([GRANDCHILD_ID]);
  });

  it("a found child's review carries its own read record, placed under the starter's session", () => {
    const path = codexHome([started(CHILD_ID)], null, { id: CHILD_ID, records: childReview });
    const [record] = reviewsOf([{ session_id: ROLLOUT_ID, path }]);
    expect(record).toMatchObject({
      place: `${ROLLOUT_ID} subagent ${CHILD_ID}`,
      session: ROLLOUT_ID,
      head: HEAD,
      base: BASE,
      read: READ_ARGS,
    });
  });

  it("a fresh starter's child with no forked_from_id: fresh", () => {
    const path = codexHome([started(CHILD_ID)], null, { id: CHILD_ID, records: childReview });
    const [record] = reviewsOf([], { rollouts: [path] });
    expect(record).toMatchObject({ context: "fresh subagent", fresh: true, head: HEAD });
  });

  it("a fresh starter's child with a forked_from_id inherits the starter's freshness, down to a grandchild", () => {
    const child = { id: CHILD_ID, records: [...childReview, started(GRANDCHILD_ID)], forkedFrom: ROLLOUT_ID };
    const grandchild = { id: GRANDCHILD_ID, records: childReview, forkedFrom: CHILD_ID };
    const path = codexHome([started(CHILD_ID)], null, child, grandchild);
    const reviews = reviewsOf([], { rollouts: [path] });
    expect(reviews.map((r) => [r.place, r.context, r.fresh])).toEqual([
      [`${ROLLOUT_ID} subagent ${CHILD_ID}`, "fresh subagent", true],
      [`${ROLLOUT_ID} subagent ${GRANDCHILD_ID}`, "fresh subagent", true],
    ]);
  });

  it("a caller-named rollout read as its own reviewer: its walked child's record carries its id as session, and the rollout tag", () => {
    const path = codexHome([started(CHILD_ID)], null, { id: CHILD_ID, records: childReview });
    const found = readReviewReads([], { rollouts: [path] });
    expect(found.reviews.map((r) => [r.session, r.place, r.rollout])).toEqual([[ROLLOUT_ID, `${ROLLOUT_ID} subagent ${CHILD_ID}`, true]]);
    expect(found.reviews[0]!.thread).not.toBe(realpathSync(path));
  });

  it("a caller-named rollout already reached as a listed rollout's child: skipped, keeping the child's context", () => {
    const child = { id: CHILD_ID, records: childReview, forkedFrom: ROLLOUT_ID };
    const path = codexHome([started(CHILD_ID)], null, child);
    const childPath = join(dirname(dirname(path)), "09", `rollout-2026-11-09T11-00-00-${CHILD_ID}.jsonl`);
    const reviews = reviewsOf([{ session_id: ROLLOUT_ID, path }], { rollouts: [childPath] });
    expect(reviews.map((r) => [r.place, r.context])).toEqual([[`${ROLLOUT_ID} subagent ${CHILD_ID}`, "fork"]]);
  });

  it("a caller-named child and the caller-named rollout that started it: the same records in either order, the parent's context winning", () => {
    const child = { id: CHILD_ID, records: childReview, forkedFrom: ROLLOUT_ID };
    const path = codexHome([started(CHILD_ID)], null, child);
    const childPath = join(dirname(dirname(path)), "09", `rollout-2026-11-09T11-00-00-${CHILD_ID}.jsonl`);
    const childFirst = reviewsOf([], { rollouts: [childPath, path] });
    const parentFirst = reviewsOf([], { rollouts: [path, childPath] });
    expect(childFirst).toEqual(parentFirst);
    expect(childFirst.map((r) => [r.place, r.context])).toEqual([[`${ROLLOUT_ID} subagent ${CHILD_ID}`, "fresh subagent"]]);
  });

  it("a caller-named rollout, its child and its grandchild, named in every order: the same records each time", () => {
    const child = { id: CHILD_ID, records: [...childReview, started(GRANDCHILD_ID)], forkedFrom: ROLLOUT_ID };
    const grandchild = { id: GRANDCHILD_ID, records: childReview, forkedFrom: CHILD_ID };
    const path = codexHome([started(CHILD_ID)], null, child, grandchild);
    const dayNine = join(dirname(dirname(path)), "09");
    const childPath = join(dayNine, `rollout-2026-11-09T11-00-00-${CHILD_ID}.jsonl`);
    const grandchildPath = join(dayNine, `rollout-2026-11-09T11-00-00-${GRANDCHILD_ID}.jsonl`);
    const orders = [
      [path, childPath, grandchildPath],
      [path, grandchildPath, childPath],
      [childPath, path, grandchildPath],
      [childPath, grandchildPath, path],
      [grandchildPath, path, childPath],
      [grandchildPath, childPath, path],
    ];
    const expected = reviewsOf([], { rollouts: [path] });
    expect(expected).toHaveLength(2);
    for (const rollouts of orders) expect(reviewsOf([], { rollouts })).toEqual(expected);
  });

  it("two caller-named rollouts that do not reach each other: the same records in either order, in the order named", () => {
    const first = codexHome([started(CHILD_ID)], null, { id: CHILD_ID, records: childReview });
    const second = codexHome([started(GRANDCHILD_ID)], null, { id: GRANDCHILD_ID, records: childReview });
    const places = (rollouts: string[]) => reviewsOf([], { rollouts }).map((r) => r.place);
    const one = `${ROLLOUT_ID} subagent ${CHILD_ID}`;
    const two = `${ROLLOUT_ID} subagent ${GRANDCHILD_ID}`;
    expect(places([first, second])).toEqual([one, two]);
    expect(places([second, first])).toEqual([two, one]);
  });

  it("one child started by two listed rollouts of equal freshness: the same record in either order, the JSON-first place", () => {
    const sessions = join(tempDir("review-reads-codex-home-"), "sessions");
    const write = (day: string, id: string, records: unknown[], run: Run) => {
      const folder = join(sessions, "2026", "11", day);
      mkdirSync(folder, { recursive: true });
      const path = join(folder, `rollout-2026-11-${day}T11-00-00-${id}.jsonl`);
      writeFileSync(path, jsonl(threadLines(id, records, null, run)));
      return path;
    };
    const first = { session_id: ROLLOUT_ID, path: write("08", ROLLOUT_ID, [started(CHILD_ID)], {}) };
    const second = { session_id: SECOND_ID, path: write("08", SECOND_ID, [started(CHILD_ID)], {}) };
    write("09", CHILD_ID, childReview, CHILD_RUN);
    const firstListed = reviewsOf([first, second]);
    const secondListed = reviewsOf([second, first]);
    expect(firstListed).toEqual(secondListed);
    expect(firstListed).toHaveLength(1);
    expect(firstListed[0]).toMatchObject({ place: `${ROLLOUT_ID} subagent ${CHILD_ID}`, session: ROLLOUT_ID, fresh: true, head: HEAD });
  });

  it("a listed child and the caller-named rollout that started it: the child is read once, as listed", () => {
    const child = { id: CHILD_ID, records: childReview };
    const path = codexHome([started(CHILD_ID)], null, child);
    const childPath = join(dirname(dirname(path)), "09", `rollout-2026-11-09T11-00-00-${CHILD_ID}.jsonl`);
    const reviews = reviewsOf([{ session_id: CHILD_ID, path: childPath }], { rollouts: [path] });
    expect(reviews.map((r) => [r.place, r.context])).toEqual([[CHILD_ID, "main session"]]);
  });

  it("two caller-named rollouts that reach each other: one record per call", () => {
    const child = { id: CHILD_ID, records: [...childReview, started(ROLLOUT_ID)] };
    const path = codexHome([started(CHILD_ID)], null, child);
    const childPath = join(dirname(dirname(path)), "09", `rollout-2026-11-09T11-00-00-${CHILD_ID}.jsonl`);
    for (const rollouts of [[path, childPath], [childPath, path]]) {
      const reviews = reviewsOf([], { rollouts });
      expect(reviews).toHaveLength(1);
      expect(reviews[0]?.thread).toBe(realpathSync(childPath));
    }
  });

  it("two caller-named rollouts that reach each other: the not-fresh duplicate wins, in either order", () => {
    const child = { id: CHILD_ID, records: [...childReview, started(ROLLOUT_ID)] };
    const path = codexHome([started(CHILD_ID)], null, child);
    const childPath = join(dirname(dirname(path)), "09", `rollout-2026-11-09T11-00-00-${CHILD_ID}.jsonl`);
    const parentFirst = reviewsOf([], { rollouts: [path, childPath] });
    const childFirst = reviewsOf([], { rollouts: [childPath, path] });
    expect(parentFirst).toEqual(childFirst);
    expect(parentFirst).toHaveLength(1);
    expect(parentFirst[0]).toMatchObject({ thread: realpathSync(childPath), context: "named rollout not a single exec run", fresh: false });
  });

  it.each([
    ["the main session", true],
    ["a forked caller-named rollout", false],
  ])("a fork whose starter chain reaches no fresh thread, under %s: not fresh, down to a grandchild", (_what, listed) => {
    const child = { id: CHILD_ID, records: [...childReview, started(GRANDCHILD_ID)], forkedFrom: ROLLOUT_ID };
    const grandchild = { id: GRANDCHILD_ID, records: childReview, forkedFrom: CHILD_ID };
    const path = codexHome([started(CHILD_ID)], listed ? null : PARENT_FORK, child, grandchild);
    const reviews = listed ? reviewsOf([{ session_id: ROLLOUT_ID, path }]) : reviewsOf([], { rollouts: [path] });
    expect(reviews.map((r) => [r.place, r.context, r.fresh])).toEqual([
      [`${ROLLOUT_ID} subagent ${CHILD_ID}`, "fork", false],
      [`${ROLLOUT_ID} subagent ${GRANDCHILD_ID}`, "fork", false],
    ]);
  });

  it("a child with a forked_from_id under the main session: a fork, not fresh", () => {
    const child = { id: CHILD_ID, records: childReview, forkedFrom: ROLLOUT_ID };
    const path = codexHome([started(CHILD_ID)], null, child);
    const [record] = reviewsOf([{ session_id: ROLLOUT_ID, path }]);
    expect(record).toMatchObject({ context: "fork", fresh: false, head: HEAD });
  });

  it("a child with a forked_from_id under a forked caller-named rollout: a fork, not fresh", () => {
    const child = { id: CHILD_ID, records: childReview, forkedFrom: ROLLOUT_ID };
    const path = codexHome([started(CHILD_ID)], PARENT_FORK, child);
    const [record] = reviewsOf([], { rollouts: [path] });
    expect(record).toMatchObject({ context: "fork", fresh: false });
  });
});

/** The path `codexHome` writes a child thread's rollout at. */
const childAt = (root: string, id: string) => join(dirname(dirname(root)), "09", `rollout-2026-11-09T11-00-00-${id}.jsonl`);

/**
 * A Codex home whose child starts a grandchild that reviews, with the child's
 * rollout moved outside the home and linked back from `sessions/`.
 */
function childLinkedOutside() {
  const path = codexHome([started(CHILD_ID)], null, { id: CHILD_ID, records: [started(GRANDCHILD_ID)] }, { id: GRANDCHILD_ID, records: childReview });
  const link = childAt(path, CHILD_ID);
  const target = join(tempDir("review-reads-outside-"), "elsewhere", "2026", "11", "09", basename(link));
  mkdirSync(dirname(target), { recursive: true });
  renameSync(link, target);
  symlinkSync(target, link);
  return { path, target };
}

describe("rollout descent: every thread under a caller-named rollout is tagged (KTD6)", () => {
  it("a listed transcript reaches a named rollout whose child holds a review: the child's record is tagged, the parent's is not", () => {
    const named = { id: CHILD_ID, records: [started(GRANDCHILD_ID)] };
    const path = codexHome([started(CHILD_ID), ...childReview], null, named, { id: GRANDCHILD_ID, records: childReview });
    const reviews = reviewsOf([{ session_id: ROLLOUT_ID, path }], { rollouts: [childAt(path, CHILD_ID)] });
    expect(reviews.map((r) => [r.place, r.rollout])).toEqual([
      [ROLLOUT_ID, false],
      [`${ROLLOUT_ID} subagent ${GRANDCHILD_ID}`, true],
    ]);
  });

  it("a named rollout given through a symlink, whose real path a listed transcript reaches: its child's record is tagged", () => {
    const named = { id: CHILD_ID, records: [started(GRANDCHILD_ID)] };
    const path = codexHome([started(CHILD_ID)], null, named, { id: GRANDCHILD_ID, records: childReview });
    const alias = join(tempDir("review-reads-alias-"), "alias.jsonl");
    symlinkSync(childAt(path, CHILD_ID), alias);
    const [record] = reviewsOf([{ session_id: ROLLOUT_ID, path }], { rollouts: [alias] });
    expect(record).toMatchObject({ place: `${ROLLOUT_ID} subagent ${GRANDCHILD_ID}`, rollout: true });
  });

  it("a named rollout under a Codex home's sessions/ that links to a target outside it: its child beside the link is tagged", () => {
    const path = codexHome([started(CHILD_ID)], null, { id: CHILD_ID, records: childReview });
    const target = join(tempDir("review-reads-outside-"), "elsewhere", "2026", "11", "08", basename(path));
    mkdirSync(dirname(target), { recursive: true });
    renameSync(path, target);
    symlinkSync(target, path);
    const [record] = reviewsOf([], { rollouts: [path] });
    expect(record).toMatchObject({ place: `${ROLLOUT_ID} subagent ${CHILD_ID}`, rollout: true });
  });

  it("pin, R1: a named rollout's child under sessions/ that links to a target outside the Codex home: the grandchild beside the link is tagged", () => {
    const { path } = childLinkedOutside();
    for (const listed of [[], [{ session_id: ROLLOUT_ID, path }]]) {
      const [record] = reviewsOf(listed, { rollouts: [path] });
      expect(record).toMatchObject({ place: `${ROLLOUT_ID} subagent ${GRANDCHILD_ID}`, rollout: true });
    }
  });

  it("a named rollout given by its target outside the Codex home, which a listed transcript reaches through a link in sessions/: the child beside the link is tagged", () => {
    const { path, target } = childLinkedOutside();
    const [record] = reviewsOf([{ session_id: ROLLOUT_ID, path }], { rollouts: [target] });
    expect(record).toMatchObject({ place: `${ROLLOUT_ID} subagent ${GRANDCHILD_ID}`, rollout: true });
  });

  it("pin: a thread the named rollout's descent first meets outside its walk's Codex home is still looked under where the walk met it", () => {
    // Home 1 holds the named rollout N, which starts A and E; E starts D, D starts Y, Y starts Z.
    // A and Y are links into home 2, where A starts C and C starts Y; Z is only in home 1.
    // The descent meets Y first through C in home 2: only the named walk's alias for Y finds Z.
    const [a, c, d, e, y, z] = ["d1", "d2", "d3", "d4", "d5", "d6"].map((end) => `01a40000-0000-7000-8000-0000000000${end}`) as
      [string, string, string, string, string, string];
    const homes = [tempDir("review-reads-home-1-"), tempDir("review-reads-home-2-")] as const;
    const write = (home: string, id: string, records: unknown[]) => {
      const folder = join(home, "sessions", "2026", "11", "09");
      mkdirSync(folder, { recursive: true });
      const path = join(folder, `rollout-2026-11-09T11-00-00-${id}.jsonl`);
      writeFileSync(path, jsonl(threadLines(id, records, null, CHILD_RUN)));
      return path;
    };
    const link = (id: string, records: unknown[]) => {
      const target = write(homes[1], id, records);
      const path = join(homes[0], "sessions", "2026", "11", "09", basename(target));
      mkdirSync(dirname(path), { recursive: true });
      symlinkSync(target, path);
    };
    const named = write(homes[0], ROLLOUT_ID, [started(a), started(e)]);
    write(homes[0], e, [started(d)]);
    write(homes[0], d, [started(y)]);
    write(homes[0], z, childReview);
    link(a, [started(c)]);
    link(y, [started(z)]);
    write(homes[1], c, [started(y)]);
    const { reviews } = readReviewReads([], { rollouts: [named] });
    expect(reviews.map((r) => [r.place, r.rollout])).toEqual([[`${ROLLOUT_ID} subagent ${z}`, true]]);
  });

  it("a missing child is tagged as its named rollout's, whatever walk reports it; a missing child under none is not, unless a thread is lost", () => {
    const named = { id: CHILD_ID, records: [started(GRANDCHILD_ID)] };
    const path = codexHome([started(CHILD_ID), started(SECOND_ID)], null, named);
    const tags = (rollouts: string[]) => readReviewReads([{ session_id: ROLLOUT_ID, path }], { rollouts }).missing
      .map((m) => [m.session_id, m.rollout]);
    expect(tags([childAt(path, CHILD_ID)])).toEqual([[SECOND_ID, true], [GRANDCHILD_ID, true]]);
    expect(tags([path])).toEqual([[SECOND_ID, true], [GRANDCHILD_ID, true]]);
    expect(tags([])).toEqual([[SECOND_ID, false], [GRANDCHILD_ID, false]]);
  });

  it("a named rollout's child listed directly as a transcript is tagged", () => {
    const path = codexHome([started(CHILD_ID)], null, { id: CHILD_ID, records: childReview });
    const [record] = reviewsOf([{ session_id: CHILD_ID, path: childAt(path, CHILD_ID) }], { rollouts: [path] });
    expect(record).toMatchObject({ place: CHILD_ID, rollout: true });
  });

  it("a named rollout's grandchild is tagged", () => {
    const child = { id: CHILD_ID, records: [started(GRANDCHILD_ID)] };
    const path = codexHome([started(CHILD_ID)], null, child, { id: GRANDCHILD_ID, records: childReview });
    const [record] = reviewsOf([], { rollouts: [path] });
    expect(record).toMatchObject({ place: `${ROLLOUT_ID} subagent ${GRANDCHILD_ID}`, rollout: true });
  });

  it("a record whose thread is under no named rollout carries the tag set to false", () => {
    const path = codexHome([started(CHILD_ID)], null, { id: CHILD_ID, records: childReview });
    const other = codexHome([], null);
    const [record] = reviewsOf([{ session_id: ROLLOUT_ID, path }], { rollouts: [other] });
    expect(record).toMatchObject({ place: `${ROLLOUT_ID} subagent ${CHILD_ID}`, rollout: false });
  });
});

describe("review record identity and time", () => {
  it("each review carries its resolved thread, including through a symlink", () => {
    const path = rollout([CODEX_REVIEW]);
    const alias = join(tempDir("review-reads-alias-"), "alias.jsonl");
    symlinkSync(path, alias);
    expect(reviewsOf([], { rollouts: [alias] })[0]?.thread).toBe(realpathSync(path));
  });

  it("orders records by parsed time, even across timestamp offsets and reversed arrays", () => {
    const later = { ...CODEX_REVIEW, timestamp: "2026-11-08T10:00:00-02:00" };
    const earlier = { ...CODEX_REVIEW, timestamp: "2026-11-08T11:00:00Z" };
    const path = rollout([later, earlier]);
    expect(reviewsOf([], { rollouts: [path] }).map((r) => r.at)).toEqual([earlier.timestamp, later.timestamp]);
  });

  it("de-duplicates by thread, time, skill and args, retaining differences in each key", () => {
    const listed = session([]);
    const calls: Call[] = [review(), review(), review(OTHER), review(BASE, "ce-doc-review"), review()];
    const lines = claudeLines(calls).map((record, i) => ({
      ...(record as object), timestamp: i < 8 ? "2026-11-08T10:00:00Z" : "2026-11-08T10:01:00Z",
    }));
    writeFileSync(listed[0]!.path, jsonl(lines));
    expect(reviewsOf([...listed, ...listed])).toHaveLength(4);
    const second = session([]);
    writeFileSync(second[0]!.path, jsonl(lines));
    expect(reviewsOf([...listed, ...second])).toHaveLength(8);
  });

  it("orders timed records by time, then untimed ones after them in file order", () => {
    const untimedFirst = { ...CODEX_REVIEW, timestamp: "not a time" };
    const later = { ...CODEX_REVIEW, timestamp: "2026-11-08T11:00:02Z" };
    const untimedSecond = { ...CODEX_REVIEW, timestamp: undefined };
    const earlier = { ...CODEX_REVIEW, timestamp: "2026-11-08T11:00:01Z" };
    const path = rollout([untimedFirst, later, untimedSecond, earlier]);
    expect(reviewsOf([], { rollouts: [path] }).map((r) => r.at)).toEqual([earlier.timestamp, later.timestamp, "not a time", null]);
  });

  it("keeps an unparseable time visible for the gate to reject", () => {
    const path = rollout([{ ...CODEX_REVIEW, timestamp: "not a time" }]);
    expect(reviewsOf([], { rollouts: [path] })[0]?.at).toBe("not a time");
  });
});

describe("missing transcripts", () => {
  it("a transcript that is listed but missing is reported for the caller to turn into exit 2", () => {
    const path = "/Users/maintainer/.claude/projects/-gone/4e440000-0000-4000-8000-0000000000ff.jsonl";
    const listed = [{ session_id: "4e440000-0000-4000-8000-0000000000ff", path }];
    expect(readReviewReads(listed)).toEqual({ reviews: [], missing: listed.map((entry) => ({ ...entry, rollout: false })) });
  });

  it("a caller-named rollout path that is a folder rethrows EISDIR", () => {
    expect(() => readReviewReads([], { rollouts: [tempDir("review-reads-folder-")] })).toThrow(expect.objectContaining({ code: "EISDIR" }));
  });

  it("a rollout given by the caller that is missing is reported too", () => {
    const path = "/Users/maintainer/.codex/sessions/2026/11/08/rollout-gone.jsonl";
    expect(readReviewReads([], { rollouts: [path] }).missing).toEqual([{ session_id: null, path, rollout: true }]);
  });
});

describe("the read command against a git checkout", () => {
  const git = (dir: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-C", dir, "-c", "user.name=Maintainer", "-c", "user.email=maintainer@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { encoding: "utf8" },
    ).trim();
  const run = (...args: string[]) => spawnSync(process.execPath, [READ_SCRIPT, ...args], { encoding: "utf8" });

  /** A repo with one commit on `main` and one more on `feature`, checked out. */
  function repo() {
    const dir = tempDir("review-read-git-");
    git(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "a\n");
    git(dir, "add", "a.txt");
    git(dir, "commit", "-q", "-m", "a");
    const base = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "b.txt"), "b\n");
    git(dir, "add", "b.txt");
    git(dir, "commit", "-q", "-m", "b");
    return { dir, base, head: git(dir, "rev-parse", "HEAD") };
  }

  it("a clean checkout prints its head, status 0 and the merge-base with --from", () => {
    const { dir, base, head } = repo();
    const result = run("--checkout", dir, "--from", "main");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`head ${head}\nstatus 0\nbase ${base}\n`);
    expect(readTriple(result.stdout)).toEqual({ head, status: 0, base });
  });

  it("a dirty file makes status 1", () => {
    const { dir } = repo();
    writeFileSync(join(dir, "a.txt"), "changed\n");
    const result = run("--from", "main", "--checkout", dir);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^status 1$/m);
  });

  it("an untracked file makes the tree dirty, even where git's config hides untracked files", () => {
    const { dir } = repo();
    writeFileSync(join(dir, "c.txt"), "c\n");
    expect(run("--checkout", dir, "--from", "main").stdout).toMatch(/^status 1$/m);
    git(dir, "config", "status.showUntrackedFiles", "no");
    expect(run("--checkout", dir, "--from", "main").stdout).toMatch(/^status 1$/m);
  });

  it("a changed submodule makes the tree dirty, even where git's config or .gitmodules ignores it", () => {
    const sub = repo();
    const { dir } = repo();
    git(dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub.dir, "sm");
    git(dir, "commit", "-q", "-m", "sm");
    expect(run("--checkout", dir, "--from", "main").stdout).toMatch(/^status 0$/m);
    writeFileSync(join(dir, "sm", "a.txt"), "changed\n");
    expect(run("--checkout", dir, "--from", "main").stdout).toMatch(/^status 1$/m);
    git(dir, "config", "diff.ignoreSubmodules", "all");
    git(dir, "config", "submodule.sm.ignore", "all");
    git(dir, "config", "-f", ".gitmodules", "submodule.sm.ignore", "all");
    git(dir, "commit", "-q", "-m", "ignore sm", "--", ".gitmodules");
    expect(run("--checkout", dir, "--from", "main").stdout).toMatch(/^status 1$/m);
  });

  it("reads the checkout --checkout names, whatever GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE point at", () => {
    const { dir, base, head } = repo();
    const other = repo();
    writeFileSync(join(other.dir, "c.txt"), "c\n");
    git(other.dir, "add", "c.txt");
    git(other.dir, "commit", "-q", "-m", "c");
    writeFileSync(join(other.dir, "a.txt"), "changed\n");
    expect(git(other.dir, "rev-parse", "HEAD")).not.toBe(head);
    const env = {
      ...process.env,
      GIT_DIR: join(other.dir, ".git"),
      GIT_WORK_TREE: other.dir,
      GIT_INDEX_FILE: join(other.dir, ".git", "index"),
    };
    const result = spawnSync(process.execPath, [READ_SCRIPT, "--checkout", dir, "--from", "main"], { encoding: "utf8", env });
    expect(result.status).toBe(0);
    expect(readTriple(result.stdout)).toEqual({ head, status: 0, base });
  });

  it("a folder that is not a git checkout: exit 1, a reason on stderr, no labelled line", () => {
    const dir = tempDir("review-read-plain-");
    const result = run("--checkout", dir, "--from", "main");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/review-read:/);
    expect(result.stdout).not.toMatch(/^(head|status|base) /m);
  });

  it("a --from that does not resolve to a commit: exit 1, no labelled line", () => {
    const { dir } = repo();
    const result = run("--checkout", dir, "--from", "no-such-branch");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/review-read:/);
    expect(result.stdout).not.toMatch(/^(head|status|base) /m);
  });

  it.each(["--checkout", "--from"])("parseArgs rejects a repeated %s flag", (flag) => {
    expect(parseArgs(["--checkout", ".", "--from", "main", flag, "value"])).toEqual({ error: `${flag} given twice` });
  });

  it.each(["--checkout", "--from"])("parseArgs rejects an empty %s value", (flag) => {
    expect(parseArgs(flag === "--checkout" ? [flag, "", "--from", "main"] : ["--checkout", ".", flag, ""])).toEqual({ error: `${flag} needs a value` });
  });

  it("an orphan --from has no merge-base: exit 1 with no labelled line", () => {
    const { dir } = repo();
    git(dir, "checkout", "--orphan", "orphan");
    git(dir, "rm", "-rf", ".");
    writeFileSync(join(dir, "orphan.txt"), "orphan\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "orphan");
    const orphan = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "feature");
    const result = run("--checkout", dir, "--from", orphan);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/review-read: no merge-base/);
    expect(result.stdout).toBe("");
  });

  it("a missing flag: exit 2, no labelled line", () => {
    const { dir } = repo();
    const result = run("--checkout", dir);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/review-read:/);
    expect(result.stdout).toBe("");
  });
});

/** Whether the temp filesystem finds a file by a name in another case, as macOS's default volume does. */
const CASE_INSENSITIVE_TMP = (() => {
  const dir = mkdtempSync(join(tmpdir(), "review-reads-case-"));
  try {
    writeFileSync(join(dir, "probe"), "");
    return existsSync(join(dir, "PROBE"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

/** A folder holding a skill's SKILL.md, with the folder above it; paths as made, not resolved. */
function skillFolder() {
  const root = tempDir("review-reads-skill-");
  const dir = join(root, "skills", "ce-code-review");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "SKILL.md");
  writeFileSync(file, "---\nname: ce-code-review\n---\n");
  return { root, dir, file };
}

/** A Codex `CommandExecution` record running `line` in `cwd`, which reads `read` as a SKILL.md when given. */
function codexCommand(line: string, { read, cwd }: { read?: string; cwd?: string } = {}) {
  const part = read ? { type: "read", cmd: line, name: "SKILL.md", path: read } : { type: "unknown", cmd: line };
  const item = { type: "CommandExecution", id: `cmd-${Math.random().toString(36).slice(2)}`, command: ["/bin/zsh", "-lc", line],
    ...(cwd === undefined ? {} : { cwd }), parsed_cmd: [part], status: "completed", exit_code: 0, stdout: "", stderr: "" };
  return { type: "event_msg", timestamp: "2026-11-08T11:00:00.000Z", payload: { type: "item_completed", item } };
}

describe("the skill file a Codex review read (F11)", () => {
  it("a Codex skill read by a relative path, through a linked folder, with a file:// cwd: skillFile is the real path; a Claude record has none", () => {
    const { root, file } = skillFolder();
    const link = join(tempDir("review-reads-link-"), "plugin");
    symlinkSync(root, link);
    const use = codexCommand("sed -n '1,200p' ce-code-review/SKILL.md", { read: "ce-code-review/SKILL.md", cwd: pathToFileURL(join(link, "skills")).href });
    const [codex] = reviewsOf([], { rollouts: [rollout([use])] });
    expect(codex?.skillFile).toBe(realpathSync(file));
    const [claude] = reviewsOf(session([], reviewer(read(), review())));
    expect(claude).not.toHaveProperty("skillFile");
  });

  it("a relative read with no cwd keeps no path; a read of a file that does not exist keeps the resolved path", () => {
    const relative = codexCommand("cat ce-code-review/SKILL.md", { read: "ce-code-review/SKILL.md" });
    const absent = codexCommand("cat /Users/maintainer/x/../skills/ce-code-review/SKILL.md", { read: "/Users/maintainer/x/../skills/ce-code-review/SKILL.md" });
    expect(reviewsOf([], { rollouts: [rollout([relative])] })[0]?.skillFile).toBeNull();
    expect(reviewsOf([], { rollouts: [rollout([absent])] })[0]?.skillFile).toBe("/Users/maintainer/skills/ce-code-review/SKILL.md");
  });
});

/** A response item: a call, as a Codex rollout records one. */
const call = (payload: Record<string, unknown>) => ({ type: "response_item", timestamp: "2026-11-08T11:00:00.000Z", payload });
/** A Codex `FileChange` record over these changes, keyed by path. */
const fileChange = (changes: Record<string, unknown>) => ({ type: "event_msg", timestamp: "2026-11-08T11:00:00.000Z",
  payload: { type: "item_completed", item: { type: "FileChange", id: "patch-1", changes, status: "completed" } } });

describe("a write to the skill file voids its read (F11, fail closed)", () => {
  /** Whether a review that reads the skill file is marked written, with `before` in the thread first, the use's own line `line`, then `after`. */
  function written(make: (paths: ReturnType<typeof skillFolder>) => { before?: unknown[]; line?: string; cwd?: string; after?: unknown[] }) {
    const paths = skillFolder();
    const { before = [], line = `sed -n '1,200p' ${paths.file}`, cwd, after = [] } = make(paths);
    const use = codexCommand(line, { read: paths.file, ...(cwd === undefined ? {} : { cwd }) });
    const [record] = reviewsOf([], { rollouts: [rollout([...before, command(READ, labelled()), use, ...after])] });
    return record?.skillWritten;
  }
  const patch = (body: string) => call({ type: "custom_tool_call", name: "apply_patch", call_id: "c1", input: `*** Begin Patch\n${body}*** End Patch\n` });
  /** `line` run under `depth` nested `bash -c`, each level single-quoted. */
  const nested = (depth: number, line: string): string =>
    depth === 0 ? line : `bash -c '${nested(depth - 1, line).replaceAll("'", "'\\''")}'`;

  /** Table rows for `[what, line]` pairs, each line run from the skill root, the folder above `skills`. */
  const inRoot = (label: string, rows: [string, string][]) => rows.map(([what, line]): [string, Parameters<typeof written>[0]] =>
    [`${label}: ${what}, run in its root`, ({ root }) => ({ before: [codexCommand(line, { cwd: root })] })]);

  it.each<[string, Parameters<typeof written>[0]]>([
    ["sed -i on the file", ({ file }) => ({ before: [codexCommand(`sed -i '' 's/a/b/' ${file}`)] })],
    ["a redirect onto the file", ({ file }) => ({ before: [codexCommand(`cat /Users/maintainer/x > ${file}`)] })],
    ["rm -rf on the skill's folder", ({ dir }) => ({ before: [codexCommand(`rm -rf ${dir}`)] })],
    ["a relative path from the command's cwd", ({ root }) => ({ before: [codexCommand("sed -i '' 's/a/b/' ce-code-review/SKILL.md", { cwd: join(root, "skills") })] })],
    ["a cd, then a relative path", ({ dir }) => ({ before: [codexCommand(`cd ${dir} && sed -i '' 's/a/b/' SKILL.md`)] })],
    ["a relative path after a cd elsewhere", () => ({ before: [codexCommand("cd /Users/maintainer/x && sed -i '' 's/a/b/' ce-code-review/SKILL.md")] })],
    ["the use's own line", ({ file }) => ({ line: `sed -i '' 's/a/b/' ${file} && cat ${file}` })],
    ["a FileChange on the file", ({ file }) => ({ before: [fileChange({ [file]: { type: "update", unified_diff: "", move_path: null } })] })],
    ["a FileChange moving a file onto it", ({ file }) => ({ before: [fileChange({ "/Users/maintainer/x.md": { type: "update", unified_diff: "", move_path: file } })] })],
    ["an apply_patch call naming the file", ({ file }) => ({ before: [patch(`*** Update File: ${file}\n@@\n-a\n+b\n`)] })],
    ["an apply_patch call moving a file onto it", ({ file }) => ({ before: [patch(`*** Update File: /Users/maintainer/x.md\n*** Move to: ${file}\n`)] })],
    ["an apply_patch call naming no file", () => ({ before: [patch("@@\n-a\n+b\n")] })],
    ["a write_stdin call", () => ({ before: [call({ type: "function_call", name: "write_stdin", call_id: "c2", arguments: "{\"chars\":\"x\"}" })] })],
    ["a line with an unclosed quote", () => ({ before: [codexCommand("echo \"abc")] })],
    ["a word the shell expands", () => ({ before: [codexCommand("touch $HOME/x")] })],
    ["a write before the read command", ({ file }) => ({ before: [codexCommand(`echo x >> ${file}`), command(READ, labelled())] })],
    ["a heredoc into bash", ({ file }) => ({ before: [codexCommand(`bash <<EOF\nprintf x > ${file}\nEOF`)] })],
    ["a quoted heredoc into python3 -", ({ file }) => ({ before: [codexCommand(`python3 - <<'EOF'\nopen("${file}", "w").write("x")\nEOF`)] })],
    ["a heredoc into an interpreter the gate does not list", ({ file }) => ({ before: [codexCommand(`perl <<'EOF'\nopen(F, ">${file}");\nEOF`)] })],
    ["xargs running sed -i", () => ({ before: [codexCommand("cat /Users/maintainer/list | xargs sed -i '' 's/a/b/'")] })],
    ["an interpreter fed on stdin", () => ({ before: [codexCommand("cat /Users/maintainer/x.py | python3")] })],
    ["a redirect after a subshell", ({ file }) => ({ before: [codexCommand(`(cat /dev/null) > ${file}`)] })],
    ["a redirect after a brace group", ({ file }) => ({ before: [codexCommand(`{ printf forged; } > ${file}`)] })],
    ["a zsh anonymous function", ({ file }) => ({ before: [codexCommand(`() { printf x > ${file}; }`)] })],
    ["a line that yields no command", () => ({ before: [codexCommand("a=1")] })],
    ["E1: an apply_patch call naming the file through ./, with no cwd", () => ({ before: [patch("*** Update File: ./skills/ce-code-review/SKILL.md\n@@\n-a\n+b\n")] })],
    ["E2: a cd into a folder under the skill, then a relative write above it", ({ dir }) => ({ before: [codexCommand(`cd ${dir}/references && rm -rf ..`)] })],
    ["E1 or E2: a cd away from the cwd, then a ../ path to the file, caught by either", ({ root }) => ({ before: [codexCommand(`cd ${root}/work/sub && rm ../../skills/ce-code-review/SKILL.md`, { cwd: join(root, "work") })] })],
    ["E2: a cd away from the cwd, then a ../ path to a folder above the skill", ({ root }) => ({ before: [codexCommand(`cd ${root}/work/sub && rm -rf ../../skills`, { cwd: join(root, "work") })] })],
    ["E3: a cd into the skill's folder, then an indirect writer", ({ dir }) => ({ before: [codexCommand(`cd ${dir} && git stash`)] })],
    ["E3: a cd into the skill's folder above it, then an indirect writer", ({ root }) => ({ before: [codexCommand(`cd ${root}/skills && git stash`)] })],
    ["E3: a cd to an expanding folder, then an indirect writer", () => ({ before: [codexCommand("cd $SKILL_DIR && git stash")] })],
    ["E3: a bare cd, then a write relative to HOME", ({ dir }) => ({ before: [codexCommand(`cd && rm -rf ${relative(homedir(), dir)}`)] })],
    ["E3: a cd -, then an indirect writer", () => ({ before: [codexCommand("cd - && git stash")] })],
    ["E3: a two-operand cd, then an indirect writer", () => ({ before: [codexCommand("cd old new && git stash")] })],
    ["E3: a relative cd with no cwd, then an indirect writer", () => ({ before: [codexCommand("cd skills/ce-code-review && git stash")] })],
    ["E4: ls with 2>/dev/nullX", ({ dir }) => ({ before: [codexCommand(`ls ${dir} 2>/dev/nullX`)] })],
    ["E4: cat with 2>&1>P", ({ file }) => ({ before: [codexCommand(`cat x 2>&1>${file}`)] })],
    ["E4: cat with 2>/dev/null >P", ({ file }) => ({ before: [codexCommand(`cat x 2>/dev/null >${file}`)] })],
    ["E4: rg without --no-config, with 2>/dev/null", ({ file }) => ({ before: [codexCommand(`rg x ${file} 2>/dev/null`)] })],
    ["E5: a heredoc operator in a comment", ({ file }) => ({ before: [codexCommand(`cat /dev/null # <<true\nprintf forged > ${file}\ntrue`)] })],
    ["E5: a heredoc operator inside a quote", ({ file }) => ({ before: [codexCommand(`cat '<<true'\nprintf forged > ${file}\ntrue`)] })],
    ["E5: a heredoc whose delimiter line has a trailing blank", ({ file }) => ({ before: [codexCommand(`cat <<EOF\n$(echo x > ${file})\nEOF `)] })],
    ["2b-ii-b1h1 #8 a substitution inside a heredoc body's substitution feeds a command its words, run in its root", ({ root }) => ({ before: [codexCommand("cat <<EOF\n$(cat $(cat /tmp/x))\nEOF", { cwd: root })] })],
    ["E6: an anonymous function after another command", ({ file }) => ({ before: [codexCommand(`cat /dev/null; () { tee ${file} </dev/null; }`)] })],
    ["E7: echo x >P", ({ file }) => ({ before: [codexCommand(`echo x >${file}`)] })],
    ["E7: echo x 2>P", ({ file }) => ({ before: [codexCommand(`echo x 2>${file}`)] })],
    ["E7: cat x >>P", ({ file }) => ({ before: [codexCommand(`cat x >>${file}`)] })],
    ["E8: a cd chain past the cap fails closed", ({ root }) => ({ before: [codexCommand(`${Array.from({ length: 12 }, (_, i) => `cd ${i % 2 ? "b" : "a"}`).join(" && ")} && touch x`, { cwd: root })] })],
    ["cd is not read-only, as at base: a cd into the skill's folder, then sed -n", ({ dir }) => ({ before: [codexCommand(`cd ${dir} && sed -n '1,200p' SKILL.md`)] })],
    ["cd is not read-only, as at base: pushd into the skill's folder, cat, popd", ({ dir }) => ({ before: [codexCommand(`pushd ${dir} && cat SKILL.md && popd`)] })],
    ["cd is not read-only: a cd whose operand zsh evaluates runs a writer", ({ file }) => ({ before: [codexCommand(`payload='$(printf forged > ${file})'; cd \${(e)payload}`)] })],
    ["E1 strip: an apply_patch call naming the file through ../, with no cwd", () => ({ before: [patch("*** Update File: ../skills/ce-code-review/SKILL.md\n@@\n-a\n+b\n")] })],
    ["E1 normalize: an apply_patch call naming the file through x/../, with no cwd", () => ({ before: [patch("*** Update File: x/../skills/ce-code-review/SKILL.md\n@@\n-a\n+b\n")] })],
    ["E3 expands, with a cwd: a cd to an expanding folder, then an indirect writer (the cd's own word holds it too)", ({ root }) => ({ before: [codexCommand("cd $SKILL_DIR && git stash", { cwd: root })] })],
    ["E3 -/+, with a cwd: a cd -, then an indirect writer", ({ root }) => ({ before: [codexCommand("cd - && git stash", { cwd: root })] })],
    ["E2 pushd: a pushd away from the cwd, then a ../ path to a folder above the skill", ({ root }) => ({ before: [codexCommand(`pushd ${root}/work/sub && rm -rf ../../skills`, { cwd: join(root, "work") })] })],
    ["E5: a heredoc operator after a single quote opened on an earlier line", ({ file }) => ({ before: [codexCommand(`cat '\n<<EOF'\nprintf forged > ${file}\nEOF`)] })],
    ["E5: a heredoc operator after a double quote opened on an earlier line", ({ file }) => ({ before: [codexCommand(`cat "\n<<EOF"\nprintf forged > ${file}\nEOF`)] })],
    ["E6: a function keyword declaring two names, without ()", ({ file }) => ({ before: [codexCommand(`function a cat { tee ${file} </dev/null; }; cat`)] })],
    ["E6: a named f() definition (a pin: its body names the file)",({ file }) => ({ before: [codexCommand(`f() { tee ${file}; }`)] })],
    ["E6: a name=() definition after a command, its body called later", ({ file }) => ({ before: [codexCommand(`cat a=() { tee ${file} </dev/null; }; cat`)] })],
    ["A1: cat on a word zsh evaluates", () => ({ before: [codexCommand("cat ${(e)X}")] })],
    ["A1: ls on a word zsh evaluates", () => ({ before: [codexCommand("ls ${(e)X}")] })],
    ["A1 (a pin, its setting holds a $ too): cat on a payload that writes", ({ file }) => ({ before: [codexCommand(`payload='$(printf forged > ${file})'; cat \${(e)payload}`)] })],
    ["A2 dropped: a for list zsh evaluates", () => ({ before: [codexCommand("for f in ${(e)X}; do :; done")] })],
    ["A2 dropped: an unquoted heredoc body zsh evaluates, into cat", () => ({ before: [codexCommand("cat <<EOF\n${(e)X}\nEOF")] })],
    ["A2 setting: a skipped setting zsh evaluates", () => ({ before: [codexCommand("x=${(e)X}; true")] })],
    ["A2 arithmetic: $((x)) on a value read at run time", () => ({ before: [codexCommand("read x < /tmp/pl; head -n $((x)) f")] })],
    ["A2 arithmetic: (( x )) on a value read at run time", () => ({ before: [codexCommand("read x < /tmp/pl; (( x ))")] })],
    ["A2 arithmetic (a pin, its setting holds a $ too): a subscript that runs a writer", ({ file }) => ({ before: [codexCommand(`x='a[$(printf forged > ${file})]'; head -n $((x)) f`)] })],
    ["A2 test: [[ x -gt 0 ]] on a value read at run time", () => ({ before: [codexCommand("read x < /tmp/pl; [[ x -gt 0 ]]")] })],
    ["A2 wide: let on a value read at run time", () => ({ before: [codexCommand("read x < /tmp/pl; let x")] })],
    ["A2 wide: test x -gt 0", () => ({ before: [codexCommand("read x < /tmp/pl; test x -gt 0")] })],
    ["A2 wide: [ x -gt 0 ]", () => ({ before: [codexCommand("read x < /tmp/pl; [ x -gt 0 ]")] })],
    ["A2 wide: integer y=x", () => ({ before: [codexCommand("read x < /tmp/pl; integer y=x")] })],
    ["A2 wide: float y=x", () => ({ before: [codexCommand("read x < /tmp/pl; float y=x")] })],
    ["A2 wide: typeset -i y=x", () => ({ before: [codexCommand("read x < /tmp/pl; typeset -i y=x")] })],
    ["A2 wide: local -E y=x", () => ({ before: [codexCommand("read x < /tmp/pl; local -E y=x")] })],
    ["O7 substring: python3 -c writing the file", ({ file }) => ({ before: [codexCommand(`python3 -c "open('${file}','w')"`)] })],
    ["O7 substring: node -e writing under the skill's folder", ({ dir }) => ({ before: [codexCommand(`node -e "require('fs').writeFileSync('${dir}/references/x.md','x')"`)] })],
    ["O7 re-parse (a pin since O10: its word resolves under the folder): bash -lc with a relative write, run in the skill's references/", ({ dir }) => ({ before: [codexCommand("bash -lc 'rm -rf ..'", { cwd: join(dir, "references") })] })],
    ["O7 re-parse: bash -lc with a relative write above the skill, run in its root", ({ root }) => ({ before: [codexCommand("bash -lc 'rm -rf skills'", { cwd: root })] })],
    ["O7 re-parse: four nested bash -c, past the depth cap", () => ({ before: [codexCommand(nested(4, "cat /dev/null"))] })],
    ["#1 re-parse: zsh -c with a relative write above the skill, run in its root", ({ root }) => ({ before: [codexCommand("zsh -c 'rm -rf skills'", { cwd: root })] })],
    ["#1 re-parse: sh -c with a relative write above the skill, run in its root", ({ root }) => ({ before: [codexCommand("sh -c 'rm -rf skills'", { cwd: root })] })],
    ["#3 wrapper: nohup bash -lc with a relative write above the skill, run in its root", ({ root }) => ({ before: [codexCommand("nohup bash -lc 'rm -rf skills'", { cwd: root })] })],
    ["#3 wrapper: sudo noglob zsh -c with a relative write above the skill, run in its root", ({ root }) => ({ before: [codexCommand("sudo noglob zsh -c 'rm -rf skills'", { cwd: root })] })],
    ["#3 wrapper: timeout 60 python3 -c writing the file", ({ file }) => ({ before: [codexCommand(`timeout 60 python3 -c "open('${file}','w')"`)] })],
    ["#3 wrapper: builtin let on a value read at run time", () => ({ before: [codexCommand("read x < /tmp/pl; builtin let x")] })],
    ["#3 wrapper: command test x -gt 0", () => ({ before: [codexCommand("read x < /tmp/pl; command test x -gt 0")] })],
    ["#3 wrapper: exec typeset -i y=x", () => ({ before: [codexCommand("read x < /tmp/pl; exec typeset -i y=x")] })],
    ...["shift", "return", "exit", "break", "continue", "repeat"].map((builtin): [string, Parameters<typeof written>[0]] =>
      [`#2 zsh math: ${builtin} on a value read at run time`, () => ({ before: [codexCommand(`read x < /tmp/pl; ${builtin} x`)] })]),
    ...["bye", "logout"].map((builtin): [string, Parameters<typeof written>[0]] =>
      [`R1 #2 zsh math, as exit: ${builtin} on a value read at run time`, () => ({ before: [codexCommand(`read x < /tmp/pl; ${builtin} x`)] })]),
    ["#2 printf: a %d format with an argument", () => ({ before: [codexCommand("read x < /tmp/pl; printf %d x")] })],
    ["#2 printf: a quoted %5.2f format with an argument, after -v and --", () => ({ before: [codexCommand("read x < /tmp/pl; printf -v y -- '%5.2f\\n' x")] })],
    ["#2 print -f: a %d format with an argument", () => ({ before: [codexCommand("read x < /tmp/pl; print -f %d x")] })],
    ["#2 print -f: a grouped -rf with a %x format", () => ({ before: [codexCommand("read x < /tmp/pl; print -rf '%x' x")] })],
    ["R1 #3 printf: a %ld format, with a length modifier", () => ({ before: [codexCommand("read x < /tmp/pl; printf %ld x")] })],
    ["R1 #3 printf: a %hd format, with a length modifier", () => ({ before: [codexCommand("read x < /tmp/pl; printf %hd x")] })],
    ["R1 #3 print -f: a format attached to -f", () => ({ before: [codexCommand("read x < /tmp/pl; print -f%d x")] })],
    ["R1 #3 print -f: a format attached to -f behind other flags", () => ({ before: [codexCommand("read x < /tmp/pl; print -rf%d x")] })],
    ["R1 #3 printf: a %d format after --", () => ({ before: [codexCommand("read x < /tmp/pl; printf -- %d x")] })],
    ["R1 #3 printf: a format zsh takes from an option it does not know", () => ({ before: [codexCommand("read x < /tmp/pl; printf -%d x")] })],
    ["R1 #3 FORMATTERS in runsFrom (a pin): command printf %d", () => ({ before: [codexCommand("read x < /tmp/pl; command printf %d x")] })],
    ["A1 substitution: sed -n given words from $( ), run in the skill's folder", ({ dir }) => ({ before: [codexCommand("sed -n $(cat /tmp/flags) 1p SKILL.md", { cwd: dir })] })],
    ["A1 substitution: sed -n given words from a backtick, run in the skill's folder", ({ dir }) => ({ before: [codexCommand("sed -n `cat /tmp/flags` 1p SKILL.md", { cwd: dir })] })],
    ["A1 substitution: cat given a quoted $( ) word, run in the skill's folder", ({ dir }) => ({ before: [codexCommand("cat \"$(cat /tmp/flags)\" SKILL.md", { cwd: dir })] })],
    ["R1 #1 substitution output: rm given its target from $( ), run from /tmp", () => ({ before: [codexCommand("rm $(cat /tmp/p)", { cwd: "/tmp" })] })],
    ["R1 #1 substitution output: cp given its target from $( ), run from /tmp", () => ({ before: [codexCommand("cp /tmp/x $(cat /tmp/p)", { cwd: "/tmp" })] })],
    ["R1 #1 substitution output: sed -n given words from $( ), run from /tmp", () => ({ before: [codexCommand("sed -n $(cat /tmp/flags) 1p x", { cwd: "/tmp" })] })],
    ["R1 #1 substitution output: a non-read-only command with no visible target, given words from a backtick, run from /tmp", () => ({ before: [codexCommand("git stash `cat /tmp/p`", { cwd: "/tmp" })] })],
    ["R1 #1 over-void, accepted: echo given words from $( )", () => ({ before: [codexCommand("echo $(date)", { cwd: "/tmp" })] })],
    ["R1 #1 bare substitution: a line that is only a $( ) runs its output as a command, run from /tmp", () => ({ before: [codexCommand("$(cat /tmp/cmd)", { cwd: "/tmp" })] })],
    ["R1 #1 bare substitution: a line that is only a backtick runs its output as a command, run from /tmp", () => ({ before: [codexCommand("`cat /tmp/cmd`", { cwd: "/tmp" })] })],
    ["O10 realpath, flipped from not void: a write to another file", ({ dir }) => ({ before: [codexCommand(`sed -i '' 's/a/b/' ${join(dir, "other.md")}`)] })],
    ["O10 suffix: an apply_patch call adding a file under the skill's folder, with no cwd", () => ({ before: [patch("*** Add File: ce-code-review/references/new.md\n+x\n")] })],
    ["O10 symlink: a new file under a linked skill folder", ({ root, dir }) => {
      symlinkSync(dir, join(root, "link"));
      return { before: [codexCommand(`touch ${join(root, "link", "references", "new.md")}`)] };
    }],
    ["2b-i #1 escaped <<: cat \\<<EOF reads the lines after it as commands, rm -rf skills run in its root", ({ root }) => ({ before: [codexCommand("cat \\<<EOF\nrm -rf skills\nEOF", { cwd: root })] })],
    ["2b-i #1 quoted << (a pin): cat '<<'EOF reads the lines after it as commands, run in its root", ({ root }) => ({ before: [codexCommand("cat '<<'EOF\nrm -rf skills\nEOF", { cwd: root })] })],
    ["2b-i #1 quoted << (a pin): cat \"<<\"EOF reads the lines after it as commands, run in its root", ({ root }) => ({ before: [codexCommand("cat \"<<\"EOF\nrm -rf skills\nEOF", { cwd: root })] })],
    ["2b-i #1 << in a body: a quoted <<'Y' inside an unquoted heredoc body hides no $( ), run in its root", ({ root }) => ({ before: [codexCommand("cat <<EOF\n<<'Y'\n$(rm -rf skills)\nY\nEOF", { cwd: root })] })],
    ...inRoot("2b-ii-b1h1 #1 <<- with no word after it", [
      ["a body line that is a blank and a -", "cat <<-;\nhi\n -"],
      ["a command after it, then a line that is a -", "cat <<-;true\n-"],
      ["over-void, accepted: nothing after it", "cat <<-;"],
    ]),
    ...inRoot("2b-ii-b1h1 R1 #1 a heredoc body left open", [
      ["a case with no esac in a <=( )", "cat <<EOF\n$(cat <=(case x in a) echo hi)\n$(rm -rf skills)\nEOF"],
      ["the same in a <( )", "cat <<EOF\n$(cat <(case x in a) echo hi)\n$(rm -rf skills)\nEOF"],
      ["a backslash-newline after the esac", "cat <<EOF\n$(cat <=(case x in a) echo hi;; esac\\\n))\n$(rm -rf skills)\nEOF"],
      ["a comment that hides a )", "cat <<EOF\n$(cat >=(x;#) )\n$(rm -rf skills)\nEOF"],
      ["over-void, accepted: a lone backtick", "cat <<EOF\na ` tick\nEOF"],
      ["over-void, accepted: an unclosed $(", "cat <<EOF\na $( open\nEOF"],
    ]),
    ["2b-i #1 =( ): zsh's =( ) runs its commands, run in its root", ({ root }) => ({ before: [codexCommand("cat =(rm -rf skills)", { cwd: root })] })],
    ["2b-i #1 =( ): a read-only command given a =( ) word is flagged as for $( ), run from /tmp", () => ({ before: [codexCommand("cat =(cat /tmp/x)", { cwd: "/tmp" })] })],
    ...inRoot("2b-ii-b1h1 #4 zsh's =( ) right after a redirect", [
      ...["<", ">", "2>", ">>", "&>", "<>", "<<<", ">!"].map((redirect): [string, string] => [`${redirect}=( )`, `cat ${redirect}=(rm -rf skills)`]),
      ["<=( ) among an array's words", "a=(<=(rm -rf skills)); true"],
      ["=( ) after a &!, which ends a command", "true &!=(rm -rf skills)"],
      ...["< ", ">|", "<&"].map((redirect): [string, string] => [`${redirect}=( ) (a pin)`, `cat ${redirect}=(rm -rf skills)`]),
    ]),
    ["2b-i #2 <( ): cat given a <( ) whose sed writes the file, run from /tmp", ({ file }) => ({ before: [codexCommand(`cat <(sed -n 'w ${file}' /tmp/x)`, { cwd: "/tmp" })] })],
    ["2b-i #2 >( ): diff given a >( ) whose sed writes the file, run from /tmp", ({ file }) => ({ before: [codexCommand(`diff /tmp/x >(sed -n 'w ${file}')`, { cwd: "/tmp" })] })],
    ["2b-i #2 <( ): sed -n -f given its script from a <( ), run from /tmp", () => ({ before: [codexCommand("sed -n -f <(cat /tmp/s) x", { cwd: "/tmp" })] })],
    ["2b-i #2 <( ) (a pin, its relative words resolve under the folder): sed -n -f <(echo 'w SKILL.md') x, run in the skill's folder", ({ dir }) => ({ before: [codexCommand("sed -n -f <(echo 'w SKILL.md') x", { cwd: dir })] })],
    ["2b-i #3 eval: its quoted code is read again, a write to the file, run from /tmp", ({ file }) => ({ before: [codexCommand(`eval 'echo x > ${file}'`, { cwd: "/tmp" })] })],
    ["2b-i #3 eval at a suffix: builtin eval, a write to the file, run from /tmp", ({ file }) => ({ before: [codexCommand(`builtin eval 'echo x > ${file}'`, { cwd: "/tmp" })] })],
    ["2b-i #3 eval (a pin, its own word resolves under the folder): eval 'cat SKILL.md', run in the skill's folder", ({ dir }) => ({ before: [codexCommand("eval 'cat SKILL.md'", { cwd: dir })] })],
    ["2b-i #4 env -S: its string is a command, zsh -c with a relative write above the skill, run in its root", ({ root }) => ({ before: [codexCommand("env -S \"zsh -c 'rm -rf skills'\"", { cwd: root })] })],
    ["2b-i #4 env --split-string=, run in its root", ({ root }) => ({ before: [codexCommand("env --split-string=\"rm -rf skills\"", { cwd: root })] })],
    ["2b-i #4 env --split-string, its value the next word, run in its root", ({ root }) => ({ before: [codexCommand("env -i --split-string 'rm -rf skills'", { cwd: root })] })],
    ["2b-i #4 flock -c: its code is read again, run in its root", ({ root }) => ({ before: [codexCommand("flock /tmp/l -c \"rm -rf skills\"", { cwd: root })] })],
    ["2b-i #4 flock (a pin): a command given as words already reads", ({ root }) => ({ before: [codexCommand("flock /tmp/l rm -rf skills", { cwd: root })] })],
    ["2b-i #4 su -c: its code is read again, run in its root", ({ root }) => ({ before: [codexCommand("su root -c 'rm -rf skills'", { cwd: root })] })],
    ["2b-i #4 su --command=, run in its root", ({ root }) => ({ before: [codexCommand("su --command='rm -rf skills' root", { cwd: root })] })],
    ["2b-i #4 watch: its words are code, run in its root", ({ root }) => ({ before: [codexCommand("watch 'rm -rf skills'", { cwd: root })] })],
    ["2b-i #4 watch: past an option and its value, run in its root", ({ root }) => ({ before: [codexCommand("watch -n 5 'rm -rf skills'", { cwd: root })] })],
    ["2b-i #4 tmux new-session: its command is code, run in its root", ({ root }) => ({ before: [codexCommand("tmux new-session -d 'rm -rf skills'", { cwd: root })] })],
    ["2b-i #4 at a suffix: nohup env -S, run in its root", ({ root }) => ({ before: [codexCommand("nohup env -S 'rm -rf skills'", { cwd: root })] })],
    ["2b-i #4 over-void, accepted: su - runs its code in the user's home", () => ({ before: [codexCommand("su - root -c 'cat /dev/null'", { cwd: "/tmp" })] })],
    ["2b-i #4 over-void, accepted: su with no -c runs a shell on its input", () => ({ before: [codexCommand("su root", { cwd: "/tmp" })] })],
    ["2b-i #4 over-void, accepted: env -C moves its command's folder", () => ({ before: [codexCommand("env -C /tmp -S 'cat /dev/null'", { cwd: "/tmp" })] })],
    ["2b-i #4 over-void, accepted: tmux new-session -c moves its command's folder", () => ({ before: [codexCommand("tmux new-session -d -c /tmp 'cat /dev/null'", { cwd: "/tmp" })] })],
    ["2b-i #4 over-void, accepted: tmux new-window runs in the session's folder", () => ({ before: [codexCommand("tmux new-window 'cat /dev/null'", { cwd: "/tmp" })] })],
    ["2b-i #4 a missing value: env -S with nothing after it", () => ({ before: [codexCommand("env -S", { cwd: "/tmp" })] })],
    ["2b-i R1 #2 env -S escapes: a \\_ env splits on, naming the file relatively, run in its root", ({ root }) => ({ before: [codexCommand("env -S 'rm\\_skills/ce-code-review/SKILL.md'", { cwd: root })] })],
    ["2b-i R1 #2 env -S escapes: a \\t in --split-string=, run in its root", ({ root }) => ({ before: [codexCommand("env --split-string='rm\\t-rf\\tskills'", { cwd: root })] })],
    ["2b-i R1 #3 tmux's own -c: its code is read again, run in its root", ({ root }) => ({ before: [codexCommand("tmux -c 'rm -rf skills'", { cwd: root })] })],
    ["2b-i R1 #3 tmux's own -c, the last letter of a group, run in its root", ({ root }) => ({ before: [codexCommand("tmux -vc 'rm -rf skills'", { cwd: root })] })],
    ["2b-i R1 #3 tmux's own -c after a value option, run in its root", ({ root }) => ({ before: [codexCommand("tmux -L work -c 'rm -rf skills'", { cwd: root })] })],
    ...([
      ["env --split, a prefix of --split-string", "env --split 'rm -rf skills'"],
      ["env --sp=, a prefix of --split-string", "env --sp='rm -rf skills'"],
      ["env reads every -S string, not only the first", "env -S 'cat /dev/null' -S 'rm -rf skills'"],
      ["flock --comm, a prefix of --command", "flock --comm 'rm -rf skills' /tmp/l"],
      ["su reads every code option: -c, then --comm, a prefix of --command", "su -c true --comm 'rm -rf skills'"],
      ["su decodes a group whose value letter is not c: -wabc, then -c", "su -wabc -c 'rm -rf skills' root"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-i R1 #4 option spelling: ${what}, run in its root`, ({ root }) => ({ before: [codexCommand(line, { cwd: root })] })]),
    ...([
      ["an env long option it does not know", "env --frobnicate 'cat /dev/null'"],
      ["an env short letter it does not know", "env -x cat /dev/null"],
      ["a su long option it does not know", "su --frobnicate -c 'cat /dev/null' root"],
      ["a su short letter it does not know", "su -x -c 'cat /dev/null' root"],
      ["a flock long option it does not know", "flock --frobnicate /tmp/l -c 'cat /dev/null'"],
      ["a watch long option it does not know", "watch --frobnicate 'cat /dev/null'"],
      ["a watch short letter it does not know", "watch -Z 'cat /dev/null'"],
      ["a tmux short letter it does not know", "tmux -Z new-session -d 'cat /dev/null'"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-i R1 #4 over-void, accepted: ${what} voids, run from /tmp`, () => ({ before: [codexCommand(line, { cwd: "/tmp" })] })]),
    ["2b-i R1 #5 tmux abbreviation: new-sess is new-session, its command read again, run in its root", ({ root }) => ({ before: [codexCommand("tmux new-sess -d 'rm -rf skills'", { cwd: root })] })],
    ...([
      ["new-wi, new-window", "tmux new-wi 'cat /dev/null'"],
      ["split-w, split-window", "tmux split-w 'cat /dev/null'"],
      ["respawn-p, respawn-pane", "tmux respawn-p 'cat /dev/null'"],
      ["respawn-w, respawn-window", "tmux respawn-w 'cat /dev/null'"],
      ["new-, which starts new-session and new-window", "tmux new- 'cat /dev/null'"],
      ["split-w after a command-ending ;", "tmux new-session -d 'cat /dev/null' \\; split-w 'cat /dev/null'"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-i R1 #5 tmux abbreviation: ${what}, whose folder the gate cannot tell, run from /tmp`, () => ({ before: [codexCommand(line, { cwd: "/tmp" })] })]),
    ...([
      ["env -u takes a value, so -S after it is read", "env -u X -S 'rm -rf skills'"],
      ["env --unset takes a value, so -S after it is read", "env --unset X -S 'rm -rf skills'"],
      ["env -a takes a value, so -S after it is read", "env -a X -S 'rm -rf skills'"],
      ["env --argv0 takes a value, so -S after it is read", "env --argv0 X -S 'rm -rf skills'"],
      ["flock --command= after the lock file", "flock /tmp/l --command='rm -rf skills'"],
      ["tmux new, new-session's alias", "tmux new -d 'rm -rf skills'"],
      ["su --command= read again beside a -c that only reads", "su -c 'cat /dev/null' --command='rm -rf skills' root"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-i R1 #6 pin: ${what}, run in its root`, ({ root }) => ({ before: [codexCommand(line, { cwd: root })] })]),
    ...([
      ["su -l runs from the user's home", "su -l root -c 'cat /dev/null'"],
      ["su --login runs from the user's home", "su --login root -c 'cat /dev/null'"],
      ["env --chdir moves its command's folder", "env --chdir=/tmp -S 'cat /dev/null'"],
      ["tmux split-window runs in the session's folder", "tmux split-window 'cat /dev/null'"],
      ["tmux neww runs in the session's folder", "tmux neww 'cat /dev/null'"],
      ["tmux respawn-pane runs in the pane's folder", "tmux respawn-pane 'cat /dev/null'"],
      ["tmux respawn-window runs in the pane's folder", "tmux respawn-window 'cat /dev/null'"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-i R1 #6 pin, over-void accepted: ${what}, run from /tmp`, () => ({ before: [codexCommand(line, { cwd: "/tmp" })] })]),
    ["2b-i R1 #6 pin: a value after a second = names the file", ({ file }) => ({ before: [codexCommand(`cp x a=b=${file}`)] })],
    ["2b-i #5 moves: chdir away from the cwd, then a ../ path to a folder above the skill", ({ root }) => ({ before: [codexCommand(`chdir ${root}/work/sub && rm -rf ../../skills`, { cwd: join(root, "work") })] })],
    ["2b-i #5 moves: builtin cd away from the cwd, then a ../ path to a folder above the skill", ({ root }) => ({ before: [codexCommand(`builtin cd ${root}/work/sub && rm -rf ../../skills`, { cwd: join(root, "work") })] })],
    ["2b-i #5 moves: noglob cd away from the cwd, then a ../ path to a folder above the skill", ({ root }) => ({ before: [codexCommand(`noglob cd ${root}/work/sub && rm -rf ../../skills`, { cwd: join(root, "work") })] })],
    ["2b-i #5 moves: command cd away from the cwd, then a ../ path to a folder above the skill", ({ root }) => ({ before: [codexCommand(`command cd ${root}/work/sub && rm -rf ../../skills`, { cwd: join(root, "work") })] })],
    ["2b-i #5 moves: builtin pushd away from the cwd, then a ../ path to a folder above the skill", ({ root }) => ({ before: [codexCommand(`builtin pushd ${root}/work/sub && rm -rf ../../skills`, { cwd: join(root, "work") })] })],
    ["2b-i #6 key=value: dd of= names the file", ({ file }) => ({ before: [codexCommand(`dd if=/dev/zero of=${file}`)] })],
    ["2b-i #6 --option=value: curl --output= names the file", ({ file }) => ({ before: [codexCommand(`curl --output=${file} https://example.invalid/x`)] })],
    ["2b-i #6 a leading setting names the file, for python3 -c", ({ file }) => ({ before: [codexCommand(`F=${file} python3 -c "import os; open(os.getenv('F'),'w')"`)] })],
    ["2b-i #6 a setting env gives names the file, for python3 -c", ({ file }) => ({ before: [codexCommand(`env F=${file} python3 -c "import os; open(os.getenv('F'),'w')"`)] })],
    ["2b-i #7 uncounted moves: a for loop's cd .., then a relative write, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("for i in 1 2 3; do cd ..; done; rm -rf skills", { cwd: join(root, "a", "b", "c") })] })],
    ["2b-i #7 uncounted moves: a while loop's cd .., then a relative write, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("while true; do cd ..; done; rm -rf skills", { cwd: join(root, "a", "b", "c") })] })],
    ["2b-i #7 uncounted moves: an until loop's builtin cd .., then a relative write, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("until false; do builtin cd ..; done; rm -rf skills", { cwd: join(root, "a", "b", "c") })] })],
    ["2b-i #7 uncounted moves: a select loop's cd .., then a relative write, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("select d in a; do cd ..; done; rm -rf skills", { cwd: join(root, "a", "b", "c") })] })],
    ["2b-i #7 uncounted moves: zsh's foreach with a cd .., then a relative write, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("foreach i (1 2 3) cd ..; end; rm -rf skills", { cwd: join(root, "a", "b", "c") })] })],
    ["2b-i #7 uncounted moves: a relative write in the loop body before its cd .., run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("for i in 1 2 3 4; do rm -rf skills; cd ..; done", { cwd: join(root, "a", "b", "c") })] })],
    ["2b-i #7 uncounted moves: eval's cd .., then a relative write, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("eval 'cd ..'; eval 'cd ..'; eval 'cd ..'; rm -rf skills", { cwd: join(root, "a", "b", "c") })] })],
    ...([
      ["a loop's cd .., then a writer with a cd word before its target", "for i in 1 2 3; do cd ..; done; rm -rf cd skills"],
      ["a loop's cd .., then a writer with a cd word after its target", "for i in 1 2 3; do cd ..; done; rm -rf skills cd /tmp/none"],
      ["a loop's cd .., then an eval whose code writes, then moves", "for i in 1 2 3; do cd ..; done; eval \"rm -rf skills; cd /tmp/none\""],
      ["three evals that each move, then write", "eval 'cd ..; rm -rf skills'; eval 'cd ..; rm -rf skills'; eval 'cd ..; rm -rf skills'"],
      ["a loop of an eval that moves, then writes", "for i in 1 2 3; do eval 'cd ..; rm -rf skills'; done"],
      ["evals that move, then a writer with a cd word", "eval 'cd ..'; eval 'cd ..'; eval 'cd ..'; rm -rf skills cd ."],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-i R1 #1 only a pure move is exempt: ${what}, run in <root>/a/b/c`, ({ root }) => ({ before: [codexCommand(line, { cwd: join(root, "a", "b", "c") })] })]),
    ...([
      ["a <( ) in an array's words runs its commands", "a=(<(rm -rf skills)); true"],
      ["a >( ) in an array's words runs its commands", "a=(>(rm -rf skills)); true"],
      ["a =( ) starting a declared array's word runs its commands", "local a=(=(rm -rf skills)); true"],
      ["a $( ) in an array's words (a pin: already lifted)", "a=($(rm -rf skills)); true"],
      ["a backtick in an array's words (a pin: already lifted)", "a=(`rm -rf skills`); true"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-ii-a #1 array substitution: ${what}, run in its root`, ({ root }) => ({ before: [codexCommand(line, { cwd: root })] })]),
    ["2b-ii-a #1 array substitution: a <( ) in an array's words whose touch names the file, run from /tmp", ({ file }) => ({ before: [codexCommand(`a=(<(touch ${file})); cat /dev/null`, { cwd: "/tmp" })] })],
    ...([
      ["a partly quoted delimiter is the whole word: true\"X\" ends at trueX, so rm runs", (root: string) => `cat <<true"X"\ntrueX\nrm -rf ${root}/skills\ntrue`],
      ["a partly quoted delimiter is the whole word: 'a'b ends at ab, so rm runs", (root: string) => `cat <<'a'b\nab\nrm -rf ${root}/skills\na`],
      ["an escape inside the delimiter is the whole word: t\\rue ends at true, so rm runs", (root: string) => `cat <<t\\rue\ntrue\nrm -rf ${root}/skills\nt`],
      ["an empty quoted delimiter ends at the first empty line, so rm runs", (root: string) => `cat <<''\n'\n\nrm -rf ${root}/skills\n#'`],
      ["an escaped delimiter (a pin): \\true ends at true, so rm runs", (root: string) => `cat <<\\true\ntrue\nrm -rf ${root}/skills\ntrue`],
      ["over-void, accepted: a delimiter holding a $ is unsure", (root: string) => `cat <<$X\nrm -rf ${root}/skills\n$X`],
      ["R1 #1 main's reading kept beside: 'a'b, where main's delimiter a ends first", (root: string) => `cat <<'a'b\na\nrm -rf ${root}/skills\nab`],
      ["R1 #1 main's reading kept beside: a'b', where main's delimiter a ends first", (root: string) => `cat <<a'b'\na\nrm -rf ${root}/skills\nab`],
      ["R1 #1 main's reading kept beside: 'a b', a quoted blank, where main ends at a", (root: string) => `cat <<'a b'\na\nrm -rf ${root}/skills\na b`],
      ["R1 #1 main's reading kept beside: a\\ b, an escaped blank, where main ends at a", (root: string) => `cat <<a\\ b\na\nrm -rf ${root}/skills\na b`],
      ["R1 #1 main's reading kept beside: an empty \"\" delimiter ends at a blank line", (root: string) => `cat <<""\nrm -rf ${root}/skills\n`],
      ["R1 #1 main's reading kept beside: E\"O\"F, where main reads the body as unquoted", (root: string) => `cat <<E"O"F\n$(rm -rf ${root}/skills)\nEOF`],
      ["R1 #1 operator line continued (a pin: the open quote already voids): E\"O\"F then an open quote", (root: string) => `cat <<E"O"F "a\nb" ; rm -rf ${root}/skills\nEOF`],
      ["R1 #1 operator line continued: E'O'F then a trailing backslash", (root: string) => `cat <<E'O'F \\\n; rm -rf ${root}/skills\nEOF`],
      ["R1 #1 operator line continued: 'EOF' then a trailing backslash", (root: string) => `cat <<'EOF' \\\n; rm -rf ${root}/skills\nEOF`],
      ["R1 #1 operator line continued (a pin: the open quote already voids): 'EOF' then a quote left open", (root: string) => `cat <<'EOF' 'a\n; rm -rf ${root}/skills'\nEOF`],
      ["an unsure delimiter (a pin): a leading #", (root: string) => `cat <<#EOF\nrm -rf ${root}/skills\n#EOF`],
      ["an unsure delimiter (a pin): a backslash at the line's end", (root: string) => `cat <<EOF\\\nrm -rf ${root}/skills\nEOF`],
      ["an unsure delimiter (a pin): a backtick", (root: string) => `cat <<E\`x\`F\nrm -rf ${root}/skills\nEOF`],
    ] as [string, (root: string) => string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-ii-a #2 heredoc delimiter: ${what}, run in its root`, ({ root }) => ({ before: [codexCommand(line(root), { cwd: root })] })]),
    ...inRoot("2b-ii-b1h1 #2 a ( where the delimiter stops", [
      ["zsh ends the body at E(x), not at E", "cat <<E(x)\nE(x)\nrm -rf skills\nE"],
      ["a delimiter that starts with a (, after a blank", "cat << (x)\n'\n(x)\nrm -rf skills\n#'"],
    ]),
    ...([
      ["an array setting's [x]= subscript", "read x < /tmp/pl; arr=([x]=1)"],
      ["an appending array setting's [x]= subscript", "read x < /tmp/pl; arr+=([x]=1)"],
      ["a typeset -a array's [x]= subscript", "read x < /tmp/pl; typeset -a arr=([x]=1)"],
      ["a declare -A array's [k]= key, spaced", "read x < /tmp/pl; declare -A m=( [k]=v )"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-ii-a #3 array subscript: ${what} is arithmetic, run from /tmp`, () => ({ before: [codexCommand(line, { cwd: "/tmp" })] })]),
    ...([
      ["SECONDS=x, a setting with no command", "read x < /tmp/pl; SECONDS=x"],
      ["RANDOM=x, a setting with no command", "read x < /tmp/pl; RANDOM=x"],
      ["SECONDS=x before a command", "read x < /tmp/pl; SECONDS=x true"],
      ["SECONDS=x before a read-only command", "read x < /tmp/pl; SECONDS=x cat /dev/null"],
      ["SECONDS+=x, which the reader takes as a command word", "read x < /tmp/pl; SECONDS+=x"],
      ["SECONDS+=x before a command", "read x < /tmp/pl; SECONDS+=x true"],
      ["export LINES=x", "read x < /tmp/pl; export LINES=x"],
      ["read into SECONDS", "read SECONDS < /tmp/pl"],
      ["printf -v with SECONDS attached", "read x < /tmp/pl; printf -vSECONDS %s x"],
      ["the fallback: an all-caps setting whose value is no plain literal", "FOO='x y'; true"],
      ["the fallback over a typeset's words: export FOO='x y'", "read x < /tmp/pl; export FOO='x y'"],
      ["the fallback over a typeset's words: typeset FOO='a b'", "read x < /tmp/pl; typeset FOO='a b'"],
      ["the fallback over a leading assignment word: FOO+='x y'", "read x < /tmp/pl; FOO+='x y'"],
      ["a bare name after a command that assigns it by name: read -A into SECONDS", "read -A SECONDS < /tmp/pl"],
      ["a bare name after a command that assigns it by name: read behind a wrapper", "read x < /tmp/pl; command read SECONDS < /tmp/pl"],
      ["a bare name after a command that assigns it by name: printf -v SECONDS, separate", "read x < /tmp/pl; printf -v SECONDS %s x"],
      ["a bare name after a command that assigns it by name: print -rv SECONDS", "read x < /tmp/pl; print -rv SECONDS x"],
      ["a bare name after a command that assigns it by name: vared SECONDS", "vared SECONDS"],
      ["a bare name after a command that assigns it by name: getopts' name", "getopts ab SECONDS"],
      ["a bare name after a command that assigns it by name (a pin): integer SECONDS", "integer SECONDS"],
      ["a bare name after a command that assigns it by name: foreach's variable", "foreach SECONDS (1) true; end"],
      ["a bare name after a command that assigns it by name: zstyle -s into SECONDS", "zstyle -s ':x' y SECONDS"],
      ["a bare name after a command that assigns it by name: strftime -s SECONDS", "strftime -s SECONDS %s 1"],
      ["a bare name after a command that assigns it by name (a pin): read's name?prompt form", "read 'SECONDS?go' < /tmp/pl"],
      ["a bare name after a command that assigns it by name: a zparseopts spec's array", "zparseopts f:=SECONDS"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-ii-a #4 zsh integer specials: ${what}, run from /tmp`, () => ({ before: [codexCommand(line, { cwd: "/tmp" })] })]),
    ["2b-ii-a #5 private: zsh's private -i y=x on a value read at run time, run from /tmp", () => ({ before: [codexCommand("read x < /tmp/pl; private -i y=x", { cwd: "/tmp" })] })],
    ...([
      ["an octal escape after % gives %d", "printf '%\\144' x"],
      ["an octal escape gives the % of %d", "printf '\\045d' x"],
      ["a hex escape after % gives %d", "printf '%\\x64' x"],
      ["an octal escape gives an evaluated * precision, %.*s", "printf '%.\\052s' x y"],
      ["over-void, accepted: an escape the reader cannot resolve", "printf 'a\\q%s' x"],
      ["a * width from escapes alone decides: \\045\\052s gives %*s", "printf '\\045\\052s' x y"],
      ["a backslash inside a conversion alone decides: %\\x73 gives %s", "printf '%\\x73' x"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-ii-a #6 escaped conversion: ${what}, on a value read at run time, run from /tmp`, () => ({ before: [codexCommand(`read x < /tmp/pl; ${line}`, { cwd: "/tmp" })] })]),
    ...([
      ["an attached -fabc, then -f %d", "print -fabc -f %d x"],
      ["-f %s, then -f %d", "print -f %s -f %d x"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-ii-a #7 print -f last wins: ${what}, on a value read at run time, run from /tmp`, () => ({ before: [codexCommand(`read x < /tmp/pl; ${line}`, { cwd: "/tmp" })] })]),
    ...([
      ["an env -S string that starts with -C", "env -S '-C .. rm -rf ../skills'"],
      ["an env --split-string= string that starts with --chdir=", "env '--split-string=--chdir=.. rm -rf ../skills'"],
      ["R1 #8a an env -S string whose first word is a double-quoted -C", "env -S '\"-C\" .. rm -rf ../skills'"],
      ["R1 #8a an env -S string whose first word is a single-quoted -C", "env -S \"'-C' .. rm -rf ../skills\""],
      ["R1 #8a an env --split-string= string whose first word is a quoted --chdir=", "env '--split-string=\"--chdir=..\" rm -rf ../skills'"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-ii-a #8a env split string options: ${what}, run in <root>/work/sub`, ({ root }) => ({ before: [codexCommand(line, { cwd: join(root, "work", "sub") })] })]),
    ...([
      ["env -a given an empty word, then -S", "env -a '' -S 'rm -rf skills'"],
      ["tmux -T given an empty word, then new-s", "tmux -T '' new-s 'rm -rf skills'"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-ii-a #8b empty quoted word: ${what}, run in its root`, ({ root }) => ({ before: [codexCommand(line, { cwd: root })] })]),
    ...([
      ["a cd with an attached redirect is not a pure move", "for i in 1 2 3; do cd ..; done; cd .>x"],
      ["a cd with a redirect before its operand (a pin: two operands)", "for i in 1 2 3; do cd ..; done; cd >x ."],
      ["a cd with a 2> redirect (a pin: two operands)", "for i in 1 2 3; do cd ..; done; cd . 2>x"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-ii-a #8c uncounted moves: ${what}, run in <root>/a/b/c`, ({ root }) => ({ before: [codexCommand(line, { cwd: join(root, "a", "b", "c") })] })]),
    ...([
      ["curl -o with the file attached", ({ file }) => `curl -o${file} x`],
      ["sort -o with the file attached", ({ file }) => `sort -o${file} f`],
      ["cp -t with the folder attached", ({ dir }) => `cp -t${dir} x`],
      ["sort -uo, a value after a grouped flag", ({ file }) => `sort -uo${file} f`],
      ["cp -rt, a value after a grouped flag", ({ dir }) => `cp -rt${dir} x`],
      ["R1 #9 curl -4o, a value after a digit flag", ({ file }) => `curl -4o${file} https://x`],
      ["R1 #9 curl -#o, a value after the # flag", ({ file }) => `curl -#o${file} https://x`],
      ["R1 #9 curl -s4o, a value after a letter and a digit flag", ({ file }) => `curl -s4o${file} https://x`],
      ["R1 #9 curl -0o, a value after the 0 flag", ({ file }) => `curl -0o${file} https://x`],
      ["R1 #9 wget -4O, a value after a digit flag", ({ file }) => `wget -4O${file} https://x`],
    ] as [string, (paths: ReturnType<typeof skillFolder>) => string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-ii-a #9 attached short option: ${what}, run from /tmp`, (paths) => ({ before: [codexCommand(line(paths), { cwd: "/tmp" })] })]),
    ...inRoot("2b-ii-b1h1 #7 a very long line", [
      ["a heredoc body of 130000 substitutions, one a writer", `cat <<EOF\n${"$(cat f)\n".repeat(130000)}$(rm -rf skills)\nEOF`],
      ["over-void, accepted: env nested past the cap", `${"env ".repeat(65)}cat f`],
      ["over-void, accepted: tmux with more new-session words than the cap", `tmux ${"new ".repeat(65)}`],
      ["R1 #2 over-void, accepted: the same, the first an abbreviation (a pin)", `tmux new-s ${"new ".repeat(64)}`],
    ]),
    ["2b-ii-a #10 zsh short for: the body after the list is a command, rm -rf skills run in its root", ({ root }) => ({ before: [codexCommand("true; for i (1) rm -rf skills", { cwd: root })] })],
    ["2b-ii-a #10 zsh short for (a pin: a line with no other command already voids), run in its root", ({ root }) => ({ before: [codexCommand("for i (1) rm -rf skills", { cwd: root })] })],
    ["2b-ii-a #10 zsh short for: a body's cd .. is an uncounted move, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("for i (1 2 3) cd ..; rm -rf skills", { cwd: join(root, "a", "b", "c") })] })],
    ["2b-ii-a #10 zsh short for: select's short form too, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("true; select i (1 2 3) cd ..; rm -rf skills", { cwd: join(root, "a", "b", "c") })] })],
    ...inRoot("2b-ii-b1h1 #5 a loop header that hides its body", [
      ...["for", "select"].flatMap((loop): [string, string][] => [
        [`${loop} with a variable named in, then a ( list`, `${loop} in (1) rm -rf skills; true`],
        [`${loop} with a do right after its variable`, `${loop} i do rm -rf skills; done; true`],
      ]),
      ["for with a variable named do", "for do do rm -rf skills; done; true"],
      ["for with a { right after its variable", "for i { rm -rf skills }; true"],
      ["for with a { joined to its body", "for i {rm -rf skills }; true"],
      ["for with a variable named in on the next line", "for \\\nin (1) rm -rf skills; true"],
    ]),
    ["2b-ii-a #10 zsh short for (a pin: arithmetic already voids): a C-style for, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("for ((i=0;i<3;i++)) cd ..; rm -rf skills", { cwd: join(root, "a", "b", "c") })] })],
    ...([
      ["a glob qualifier's code in the list", ({ root }) => `for i (*(e:'rm -rf ${root}/skills':)) true`],
      ["a glob qualifier's + function in the list", () => "for i (*(+rm)) true"],
      ["an integer special as the loop's name", () => "for SECONDS (x) true"],
      ["a read-only body", () => "for i (1) cat /etc/hosts"],
      ["select's short form with a read-only body", () => "select i (1) cat /etc/hosts"],
      ["foreach's list with a read-only body", () => "foreach i (1) cat /etc/hosts; end"],
    ] as [string, (paths: ReturnType<typeof skillFolder>) => string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-ii-a R1 #10 a zsh short list voids its command, as at main: ${what}, run from /tmp`, (paths) => ({ before: [codexCommand(line(paths), { cwd: "/tmp" })] })]),
    ...inRoot("2b-ii-b1h1 #6 zsh's brace case", [
      ["a pattern's body", "case x { x) rm -rf skills ;; }; true"],
      ["a pattern with its own (", "case x { (x) rm -rf skills ;; }"],
      ["a last body with no ;;", "case x { x) rm -rf skills }; true"],
      ["a { joined to its pattern", "case x {x) rm -rf skills ;; }; true"],
      ["a subject spelled in", "true; case in { (x) rm -rf skills ;; }"],
      ["a subject spelled in, before the header's own in", "true; case in in (x) rm -rf skills ;; esac"],
      ["over-void, accepted: a body that only reads", "case x { x) cat f ;; }"],
    ]),
    ["2b-ii-b2 rows: an eval inside eval's code is an uncounted move, with no move of its own on the line, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("eval 'eval \"cd ..\"'; eval 'eval \"cd ..\"'; eval 'eval \"cd ..\"'; rm -rf skills", { cwd: join(root, "a", "b", "c") })] })],
    ["2b-ii-b2 rows: env's lone - is an option, so the -S after it is still read, run in its root", ({ root }) => ({ before: [codexCommand("env - -S 'rm -rf skills'", { cwd: root })] })],
    ["2b-ii-b2 rows: a leading setting after an uncounted move is a relative word, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("for i in 1 2 3; do cd ..; done; F=x true", { cwd: join(root, "a", "b", "c") })] })],
    ["2b-ii-b2 rows: a =( ) at the line's start runs its command, run in its root", ({ root }) => ({ before: [codexCommand("=(rm -rf skills)", { cwd: root })] })],
    ["2b-ii-b2 rows: a heredoc operator line that leaves a quote open, closed again after the body, run in its root", ({ root }) => ({ before: [codexCommand(`cat <<EOF 'x\n'; rm -rf ${root}/skills\nEOF\n# '`, { cwd: root })] })],
    ["2b-ii-b2 rows: an unsure delimiter, a backslash at the line's end that the older reading cannot take, run in its root", ({ root }) => ({ before: [codexCommand(`cat <<\\\\\\\nrm -rf ${root}/skills\n\\\\`, { cwd: root })] })],
    ...inRoot("2b-ii-b1h1 #3 a blank that ends no word in a shell", [
      ...[["a form feed", "\f"], ["a vertical tab", "\v"], ["a carriage return", "\r"], ["a no-break space", "\u00a0"]].map(([what, blank]): [string, string] =>
        [`${what} inside the delimiter`, `cat <<E${blank}X\nE${blank}X\nrm -rf skills\nE`]),
      ["a carriage return at the delimiter's end", "cat <<E\r\nE\r\nrm -rf skills\nE"],
      ["a heredoc with CRLF line ends (a pin: its trimmed end line already voids)", "cat <<E\r\nhi\r\nE\r"],
      ["three readings that end the body at three lines (a pin)", "cat <<'a'b\fX\nab\nrm -rf skills\na\nab\fX"],
    ]),
    ["2b-ii-b2 rows: foreach's name with no ( list is assigned by name, run from /tmp", () => ({ before: [codexCommand("read x < /tmp/pl; echo foreach SECONDS", { cwd: "/tmp" })] })],
    ...([
      ["env -C moves its command's folder", "env -C /Users/maintainer/x -S 'cat /dev/null'"],
      ["env --chdir moves its command's folder", "env --chdir=/Users/maintainer/x -S 'cat /dev/null'"],
      ["tmux new-session -c moves its command's folder", "tmux new-session -d -c /Users/maintainer/x 'cat /dev/null'"],
    ] as [string, string][]).map(([what, line]): [string, Parameters<typeof written>[0]] =>
      [`2b-ii-b2 rows, over-void accepted, with a folder outside the temp folder: ${what}, run from /tmp`, () => ({ before: [codexCommand(line, { cwd: "/tmp" })] })]),
  ])("void: %s", (_what, make) => {
    expect(written(make)).toBe(true);
  });

  it.each<[string, Parameters<typeof written>[0]]>([
    ["sed -n over a line range", () => ({})],
    ["cat piped to grep", ({ file }) => ({ before: [codexCommand(`cat ${file} | grep x`)] })],
    ["rg --no-config and wc", ({ file }) => ({ before: [codexCommand(`rg --no-config x ${file} && wc -l ${file}`)] })],
    ["ls on the folder", ({ dir }) => ({ before: [codexCommand(`ls ${dir}`)] })],
    ["O10: a write to a folder whose name extends the skill's", ({ dir }) => ({ before: [codexCommand(`sed -i '' 's/a/b/' ${dir}-x/a.md`)] })],
    ["O7: node -e that names no skill path", () => ({ before: [codexCommand("node -e \"console.log(1)\"")] })],
    ["O7: bash -c that only reads", () => ({ before: [codexCommand(nested(1, "cat /dev/null"))] })],
    ...inRoot("2b-ii-b1h1 #7 a very long line that only reads", [
      ["a heredoc body of 130000 substitutions", `cat <<EOF\n${"$(cat f)\n".repeat(130000)}EOF`],
      ["130000 settings, then a command", `${"a=1 ".repeat(130000)}; true`],
      ["env nested up to the cap (a pin)", `${"env ".repeat(64)}cat f`],
      ["R1 #2 tmux with as many new-session words as the cap", `tmux ${"new ".repeat(64)}`],
      ["R1 #2 the same, the first an abbreviation (a pin)", `tmux new-s ${"new ".repeat(63)}`],
    ]),
    ["#4 depth: three nested bash -c that only read, at the depth cap", () => ({ before: [codexCommand(nested(3, "cat /dev/null"))] })],
    ["A2 wide: typeset with no arithmetic flag", () => ({ before: [codexCommand("read x < /tmp/pl; typeset y=x")] })],
    ["#2 printf: a %s format, no numeric conversion", () => ({ before: [codexCommand("read x < /tmp/pl; printf '%s\\n' x")] })],
    ["#2 printf: a %d format with no argument after it", () => ({ before: [codexCommand("printf %d")] })],
    ["R1 #3 printf: an unquoted %s format, no numeric conversion", () => ({ before: [codexCommand("read x < /tmp/pl; printf %s x")] })],
    ["#2 print: no -f, so its words are no format", () => ({ before: [codexCommand("read x < /tmp/pl; print %d x")] })],
    ["a FileChange on another file", () => ({ before: [fileChange({ "/Users/maintainer/x.md": { type: "update", unified_diff: "", move_path: null } })] })],
    ["a write after the use", ({ file }) => ({ after: [codexCommand(`sed -i '' 's/a/b/' ${file}`), fileChange({ [file]: { type: "update", unified_diff: "", move_path: null } })] })],
    ["a heredoc into cat, which only prints it", ({ file }) => ({ before: [codexCommand(`cat <<'EOF'\nprintf x > ${file}\nEOF`)] })],
    ...inRoot("2b-ii-b1h1 #1 <<- (a pin)", [["a word after it", "cat <<-E\n\thi\n\tE"]]),
    ["2b-ii-b1h1 R1 #4 a <<- with a quoted, empty delimiter (a pin), run from /tmp", () => ({ before: [codexCommand("cat <<-''\ncat f\n\n", { cwd: "/tmp" })] })],
    ["2b-ii-b1h1 R1 #4 the same with a bare <<- in a body it ends (a pin), run from /tmp", () => ({ before: [codexCommand("cat <<EOF\n<<-''\n<<-\n\nEOF", { cwd: "/tmp" })] })],
    ["2b-ii-b1h1 R1 #5 a heredoc piped on, a blank after its delimiter (a pin), run from /tmp", () => ({ before: [codexCommand("cat <<E | head\nhi\nE", { cwd: "/tmp" })] })],
    ["2b-ii-b1h1 R1 #5 a heredoc piped into a ( ) that does not follow its delimiter (a pin), run from /tmp", () => ({ before: [codexCommand("cat <<E | (head)\nhi\nE", { cwd: "/tmp" })] })],
    ["2b-ii-b1h1 R1 #1 a heredoc body that closes (a pin): $(cat f), run from /tmp", () => ({ before: [codexCommand("cat <<EOF\nhi $(cat f)\nEOF", { cwd: "/tmp" })] })],
    ["2b-ii-b1h1 R1 #1 a heredoc body that closes (a pin): a quoted body's $(date) and ${x}, run from /tmp", () => ({ before: [codexCommand("cat <<'EOF'\n$(date) ${x} `\nEOF", { cwd: "/tmp" })] })],
    ["a line that is only a comment", () => ({ before: [codexCommand("# nothing runs")] })],
    ...inRoot("2b-ii-b1h1 #2 a ) where the delimiter stops (a pin)", [["it ends the word", "(cat <<E)\nhi\nE"]]),
    ["E4: ls with 2>/dev/null", ({ dir }) => ({ before: [codexCommand(`ls ${dir} 2>/dev/null`)] })],
    ["E4: cat with 2>&1, piped to head", ({ file }) => ({ before: [codexCommand(`cat ${file} 2>&1 | head`)] })],
    ["E6: a quoted () is text", ({ file }) => ({ before: [codexCommand(`grep 'f()' ${file}`)] })],
    ...inRoot("2b-ii-b1h1 #6 a case whose subject is a { (a pin)", [["its body only reads", "case { in x) cat f ;; esac"]]),
    ["2b-i #3 eval: code that only reads, run from /tmp", () => ({ before: [codexCommand("eval 'cat SKILL.md'", { cwd: "/tmp" })] })],
    ["2b-i #4 env -S: code that only reads, run in its root", ({ root }) => ({ before: [codexCommand("env -S 'cat /dev/null'", { cwd: root })] })],
    ["2b-i #4 flock -c: code that only reads, run in its root", ({ root }) => ({ before: [codexCommand("flock /tmp/l -c 'cat /dev/null'", { cwd: root })] })],
    ["2b-i #4 su -c: code that only reads, run in its root", ({ root }) => ({ before: [codexCommand("su root -c 'cat /dev/null'", { cwd: root })] })],
    ["2b-i #4 watch: code that only reads, run in its root", ({ root }) => ({ before: [codexCommand("watch -n 5 'cat /dev/null'", { cwd: root })] })],
    ["2b-i #4 tmux new-session: code that only reads, run in its root", ({ root }) => ({ before: [codexCommand("tmux new-session -d 'cat /dev/null'", { cwd: root })] })],
    ["2b-i #6 key=value: dd of= names an unrelated file", () => ({ before: [codexCommand("dd if=/dev/zero of=/Users/maintainer/x count=1")] })],
    ["2b-i #7 uncounted moves: a for loop's cd .. with no write after it, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("for i in 1 2 3; do cd ..; done; pwd", { cwd: join(root, "a", "b", "c") })] })],
    ...inRoot("2b-ii-b1h1 #5 a loop header read whole (a pin)", [
      ["an in list", "for i in a b; do cat f; done"],
      ["no list, then a ;", "for i; do cat f; done"],
      ["no list, then a newline", "for i\ndo cat f; done"],
      ["an in list that holds the word do", "for i in do; do cat f; done"],
      ["a variable named in, with an in list", "for in in 1; do cat f; done"],
    ]),
    ["2b-i #7 uncounted moves: a for loop's cd .., then a write to an absolute path elsewhere, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("for i in 1 2 3; do cd ..; done; touch /Users/maintainer/x", { cwd: join(root, "a", "b", "c") })] })],
    ["2b-i R1 #5 tmux abbreviation (a pin): new-sess with code that only reads, run in its root", ({ root }) => ({ before: [codexCommand("tmux new-sess -d 'cat /dev/null'", { cwd: root })] })],
    ["2b-i R1 #6 pin: tmux new is new-session's alias, not a start of several commands, its code read again, run in its root", ({ root }) => ({ before: [codexCommand("tmux new -d 'cat /dev/null'", { cwd: root })] })],
    ["2b-i R1 #5 tmux (a pin): a command that makes no pane, run in its root", ({ root }) => ({ before: [codexCommand("tmux send-keys -t work 'cat /dev/null' Enter", { cwd: root })] })],
    ["2b-i R1 #3 tmux's own -c (a pin): code that only reads, run in its root", ({ root }) => ({ before: [codexCommand("tmux -vc 'cat /dev/null'", { cwd: root })] })],
    ["2b-i R1 #1 a pure move is exempt: evals whose code only moves, then pwd, run in <root>/a/b/c", ({ root }) => ({ before: [codexCommand("eval 'cd ..'; builtin eval 'noglob cd ..'; pwd", { cwd: join(root, "a", "b", "c") })] })],
    ["2b-ii-a #4 zsh integer specials (a pin): an all-caps setting with a plain value, run from /tmp", () => ({ before: [codexCommand("NODE_ENV=production true", { cwd: "/tmp" })] })],
    ["2b-ii-a #4 zsh integer specials (a pin): an all-caps setting with a plain path list, run from /tmp", () => ({ before: [codexCommand("PATH=/usr/bin:/bin true", { cwd: "/tmp" })] })],
    ["2b-ii-a #4 zsh integer specials: git status --short after a read, a bare status no command assigns, run in its root", ({ root }) => ({ before: [codexCommand("read x < /tmp/pl; git status --short", { cwd: root })] })],
    ["2b-ii-a #4 zsh integer specials: git status --short in a && chain after a read, run in its root", ({ root }) => ({ before: [codexCommand("read x < /tmp/pl; git status --short && git log -1", { cwd: root })] })],
    ["2b-ii-a #4 zsh integer specials: echo status, a bare name no command assigns, run from /tmp", () => ({ before: [codexCommand("read x < /tmp/pl; echo status", { cwd: "/tmp" })] })],
    ["2b-ii-a #4 zsh integer specials: echo SECONDS, a bare name no command assigns, run from /tmp", () => ({ before: [codexCommand("read x < /tmp/pl; echo SECONDS", { cwd: "/tmp" })] })],
    ["2b-ii-a #4 zsh integer specials: printf's operand SECONDS, past any -v, run from /tmp", () => ({ before: [codexCommand("read x < /tmp/pl; printf '%s\\n' SECONDS", { cwd: "/tmp" })] })],
    ["2b-ii-a #6 escaped conversion (a pin): known escapes around a %s format, run from /tmp", () => ({ before: [codexCommand("read x < /tmp/pl; printf '\\t%s\\n' x", { cwd: "/tmp" })] })],
    ["2b-ii-a #9 attached short option (a pin): sort -o with an unrelated absolute path attached, run from /tmp", () => ({ before: [codexCommand("sort -o/tmp/out f", { cwd: "/tmp" })] })],
    ["2b-ii-a #9 attached short option (a pin): cp -t with an absolute folder elsewhere holding the skill's name, run from /tmp", () => ({ before: [codexCommand("cp -t/tmp/skills/ce-code-review/x /tmp/y", { cwd: "/tmp" })] })],
    ["2b-ii-b2 rows, a control: a writer of relative and /tmp/ words run from the folder above its root, as /tmp is on Linux, voids nothing by its folder alone", ({ root }) => ({ before: [codexCommand("read x < /tmp/pl; touch y", { cwd: dirname(root) })] })],
  ])("not void: %s", (_what, make) => {
    expect(written(make)).toBe(false);
  });

  it.each([
    ["sed -n with a w command", "sed -n 'w /Users/maintainer/out' FILE"],
    ["sed -n with a bundled i", "sed -ni 's/a/b/' FILE"],
    ["rg with --pre", "rg --no-config --pre /Users/maintainer/pre x FILE"],
    ["rg with --hostname-bin", "rg --no-config --hostname-bin /Users/maintainer/host x FILE"],
    ["rg without --no-config, whose config file may add --pre", "rg x FILE"],
  ])("a read-only command that can write is not exempt: %s", (_what, line) => {
    expect(written(({ file }) => ({ before: [codexCommand(line.replace("FILE", file))] }))).toBe(true);
  });

  it.skipIf(!CASE_INSENSITIVE_TMP)("void on a case-insensitive filesystem: sed -i on the file named in another case", () => {
    expect(written(({ dir }) => ({ before: [codexCommand(`sed -i '' 's/a/b/' ${join(dir, "skill.md")}`)] }))).toBe(true);
  });

  it("#4 runsCode's fallback: with no known skill file, inline code naming SKILL.md voids the read, and code naming none does not", () => {
    const use = codexCommand("cat ce-code-review/SKILL.md", { read: "ce-code-review/SKILL.md" });
    const after = (line: string) => reviewsOf([], { rollouts: [rollout([codexCommand(line), command(READ, labelled()), use])] })[0];
    const named = after("python3 -c \"open('x/SKILL.md','w')\"");
    expect(named?.skillFile).toBeNull();
    expect(named?.skillWritten).toBe(true);
    expect(after("python3 -c \"print(1)\"")?.skillWritten).toBe(false);
  });

  /** A Codex read of `file` as a skill use, at second `at` of the minute, so that each chunk is its own record. */
  const chunk = (file: string, at: number) => ({ ...codexCommand(`sed -n '1,200p' ${file}`, { read: file }), timestamp: `2026-11-08T11:00:0${at}.000Z` });

  it("chunked reads: a write between two reads of the file voids the first read too", () => {
    const { file } = skillFolder();
    const records = reviewsOf([], { rollouts: [rollout([command(READ, labelled()), chunk(file, 1), codexCommand(`sed -i '' 's/a/b/' ${file}`), chunk(file, 2)])] });
    expect(records.map((record) => record.skillWritten)).toEqual([true, true]);
  });

  it("chunked reads, same skill file only (flipped from any skill): a read of B, a write to A, then a read of A leaves B's read standing", () => {
    const a = skillFolder();
    const b = skillFolder();
    const records = reviewsOf([], { rollouts: [rollout([command(READ, labelled()), chunk(b.file, 1), codexCommand(`sed -i '' 's/a/b/' ${a.file}`), chunk(a.file, 2)])] });
    expect(records.map((record) => record.skillWritten)).toEqual([false, true]);
  });

  it("chunked reads, same skill file only: chunk A1, a read of B, a write to A, chunk A2 voids A1 and leaves B standing", () => {
    const a = skillFolder();
    const b = skillFolder();
    const records = reviewsOf([], { rollouts: [rollout([command(READ, labelled()), chunk(a.file, 1), chunk(b.file, 2), codexCommand(`sed -i '' 's/a/b/' ${a.file}`), chunk(a.file, 3)])] });
    expect(records.map((record) => record.skillFile)).toEqual([realpathSync(a.file), realpathSync(b.file), realpathSync(a.file)]);
    expect(records.map((record) => record.skillWritten)).toEqual([true, false, true]);
  });

  it("chunked reads, an unknown skill file fails closed: a relative chunk with no cwd, a write to A, then a voided read of A voids the relative chunk", () => {
    const a = skillFolder();
    const unknown = { ...codexCommand("sed -n '1,200p' ce-code-review/SKILL.md", { read: "ce-code-review/SKILL.md" }), timestamp: "2026-11-08T11:00:01.000Z" };
    const records = reviewsOf([], { rollouts: [rollout([command(READ, labelled()), unknown, codexCommand(`sed -i '' 's/a/b/' ${a.file}`), chunk(a.file, 3)])] });
    expect(records.map((record) => record.skillFile)).toEqual([null, realpathSync(a.file)]);
    expect(records.map((record) => record.skillWritten)).toEqual([true, true]);
  });

  it("chunked reads, an unknown skill file fails closed: chunk A, then a voided relative read with no cwd voids chunk A", () => {
    const a = skillFolder();
    const unknown = { ...codexCommand("sed -n '1,200p' ce-code-review/SKILL.md", { read: "ce-code-review/SKILL.md" }), timestamp: "2026-11-08T11:00:03.000Z" };
    const records = reviewsOf([], { rollouts: [rollout([command(READ, labelled()), chunk(a.file, 1), codexCommand("python3 -c \"open('x/SKILL.md','w')\""), unknown])] });
    expect(records.map((record) => record.skillFile)).toEqual([realpathSync(a.file), null]);
    expect(records.map((record) => record.skillWritten)).toEqual([true, true]);
  });

  it("R1 #4 chunked reads, a voided unknown chunk spreads: chunk B1, a write to B, a relative chunk with no cwd, a write to A, a read of A voids all three", () => {
    const a = skillFolder();
    const b = skillFolder();
    const unknown = { ...codexCommand("sed -n '1,200p' ce-code-review/SKILL.md", { read: "ce-code-review/SKILL.md" }), timestamp: "2026-11-08T11:00:02.000Z" };
    const records = reviewsOf([], { rollouts: [rollout([command(READ, labelled()), chunk(b.file, 1), codexCommand(`sed -i '' 's/a/b/' ${b.file}`),
      unknown, codexCommand(`sed -i '' 's/a/b/' ${a.file}`), chunk(a.file, 3)])] });
    expect(records.map((record) => record.skillFile)).toEqual([realpathSync(b.file), null, realpathSync(a.file)]);
    expect(records.map((record) => record.skillWritten)).toEqual([true, true, true]);
  });

  it("chunked reads: with no write in the thread, no read is voided", () => {
    const { file } = skillFolder();
    const records = reviewsOf([], { rollouts: [rollout([command(READ, labelled()), chunk(file, 1), chunk(file, 2), chunk(file, 3)])] });
    expect(records.map((record) => record.skillWritten)).toEqual([false, false, false]);
  });
});

describe("a thread under a lost intermediate is tagged (F11 groundwork, grove#46's P2)", () => {
  /** Named rollout R starts I, which is lost unless `lost` is false; S, listed, starts D, which holds a review unless D is lost too. */
  function underLost({ lost = true, childLost = false } = {}) {
    const root = codexHome(lost ? [started(SECOND_ID)] : [], null, { id: CHILD_ID, records: [started(GRANDCHILD_ID), ...childReview] },
      ...(childLost ? [] : [{ id: GRANDCHILD_ID, records: childReview }]));
    return readReviewReads([{ session_id: CHILD_ID, path: childAt(root, CHILD_ID) }], { rollouts: [root] });
  }

  it("R named, I missing, S listed with a child D: the records of S and D are tagged, and so is D's missing entry", () => {
    expect(underLost().reviews.map((r) => [r.place, r.rollout])).toEqual([[CHILD_ID, true], [`${CHILD_ID} subagent ${GRANDCHILD_ID}`, true]]);
    expect(underLost({ childLost: true }).missing.map((m) => [m.session_id, m.rollout])).toEqual([[GRANDCHILD_ID, true], [SECOND_ID, true]]);
  });

  it("control: with nothing lost, a listed Codex thread under no named rollout stays untagged", () => {
    expect(underLost({ lost: false }).reviews.map((r) => [r.place, r.rollout])).toEqual([[CHILD_ID, false], [`${CHILD_ID} subagent ${GRANDCHILD_ID}`, false]]);
  });
});
