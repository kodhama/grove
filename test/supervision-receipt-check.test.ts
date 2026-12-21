/**
 * MQ-353 — the receipt check proves from transcripts, not from a worker's
 * say-so, that each bound performer whose step ran was used.
 *
 * In plain words: a bindings file says which skill, tool, agent or command
 * should do each step of a story. `scripts/supervision/receipt-check.mjs`
 * reads every transcript the file lists (and the subagent transcripts beside
 * them) and reports, for each operation, whether its bound performer was
 * actually called.
 *
 * The fixtures under `test/fixtures/supervision/receipt-check/` are synthetic,
 * trimmed to the record shapes the script reads: Claude Code transcripts
 * (one with a subagent file, two across a restart, one negative control where
 * the build was done by hand) and a Codex rollout. Each Claude Code call has
 * its `tool_result`, and each Codex call its output or item record, as real
 * transcripts do; `claude-outcomes/` holds calls that were refused, ran with a
 * non-zero exit, or have no result yet, and `codex-outcomes/` holds a Codex
 * home (`sessions/`, `archived_sessions/`) with refused, failed and aborted
 * calls and lost or archived children, trimmed from real records. Each Claude
 * Code subagent has its `agent-<id>.meta.json` sidecar, which says whether it
 * is a fork; `claude-fresh-context/` holds a subagent in each context, and
 * `codex-fresh/` a Codex child forked from its parent and a fork of a fresh
 * child. The bindings are U4's `bindings.example.json`, with its transcript
 * list pointed at the fixtures; its routing table is the repo's own, which
 * marks the review operations `fresh_context`.
 *
 * Plan: docs/plans/2026-09-25-0105-feat-supervision-operating-model-plan.md,
 * U8 and KTD12; outcomes and fresh-context review, MQ-377:
 * docs/plans/2026-10-04-0734-feat-receipt-check-credits-calls-that-ran-plan.md, U1-U4.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error -- no type declarations for this .mjs script
import * as receiptCheck from "../skills/supervision-setup/scripts/receipt-check.mjs";
// @ts-expect-error -- no type declarations for this .mjs script
import * as transcriptUses from "../skills/supervision-setup/scripts/transcript-uses.mjs";
// @ts-expect-error -- no type declarations for this .mjs script
import { shellUses } from "../skills/supervision-setup/scripts/shell-uses.mjs";
// @ts-expect-error -- no type declarations for this .mjs script
import { matches } from "../skills/supervision-setup/scripts/operation-state.mjs";
// @ts-expect-error -- no type declarations for this .mjs script
import { readRoutingTable } from "../skills/supervision-setup/scripts/routing-table.mjs";
// @ts-expect-error -- no type declarations for this .mjs script
import { readEarlierCheck } from "../skills/supervision-setup/scripts/handoff-receipt.mjs";

const SCRIPT = "skills/supervision-setup/scripts/receipt-check.mjs";

const EXAMPLE = "test/fixtures/supervision/bindings.example.json";
const FIXTURES = "test/fixtures/supervision/receipt-check";
const BEFORE = "aaaa1111-0000-4000-8000-000000000001";
const AFTER = "bbbb2222-0000-4000-8000-000000000002";
const BY_HAND = "cccc3333-0000-4000-8000-000000000003";
const CODEX = "019a0000-0000-7000-8000-00000000c0de";
/** The Codex rollout fixture, as a bindings file lists it. */
const ROLLOUT = {
  session_id: CODEX,
  path: `${FIXTURES}/codex-sessions/2026/09/29/rollout-2026-09-29T13-26-58-${CODEX}.jsonl`,
};
const HANDOFF = `${FIXTURES}/handoff-with-receipt.md`;
/** The routing table the example bindings name, which marks the review operations. */
const TABLE = "skills/story-worker/routing.toml";
/** The table's sha256 as setup would record it now. */
const TABLE_SHA256 = createHash("sha256").update(readFileSync(TABLE)).digest("hex");
/** The repo override the example bindings name, and its sha256 as setup would record it now. */
const OVERRIDE = "test/fixtures/supervision/routing-overrides/story-worker.toml";
const OVERRIDE_SHA256 = createHash("sha256").update(readFileSync(OVERRIDE)).digest("hex");
/** A sha256 setup recorded for some earlier version of the table. */
const STALE_SHA256 = "4d5275bed367a1eb6d5f23d6de6280d194c8afb2297cb7d0a810829438ba0b4d";

type Row = {
  table: string;
  id: string;
  performer: string | null;
  state: string;
  where?: string;
  note?: string;
};
type Result = {
  transcripts: {
    session_id: string;
    path: string;
    status: string;
    subagents: number;
    listed?: string;
  }[];
  operations: Row[];
  unbound: { name: string; where: string }[];
  handoff: { path: string; merged: number } | null;
};
interface ReceiptCheckModule {
  checkReceipts(options: { bindings: unknown; notRun?: string[]; handoff?: string | null }): Result;
}
const { checkReceipts } = receiptCheck as unknown as ReceiptCheckModule;

type Use = { kind: string; name: string; where: string; outcome: string };
interface TranscriptUsesModule {
  readTranscripts(listed: { session_id: string; path: string }[]): { uses: Use[] };
}
const { readTranscripts } = transcriptUses as unknown as TranscriptUsesModule;

type Bindings = {
  transcripts: { session_id: string; path: string }[];
  operations: Record<string, unknown>[];
  [key: string]: unknown;
};

function bindingsReading(...transcripts: [string, string][]): Bindings {
  const file = JSON.parse(readFileSync(EXAMPLE, "utf8")) as Bindings;
  // Setup records the sha256 of the table it read; a stale one fails the check (GRO-12).
  Object.assign(file.table as object, { sha256: TABLE_SHA256, override_sha256: OVERRIDE_SHA256 });
  file.transcripts = transcripts.map(([sessionId, dir]) => ({
    session_id: sessionId,
    path: `${FIXTURES}/${dir}/${sessionId}.jsonl`,
  }));
  return file;
}

/** The example bindings, reading one transcript or rollout. */
function reading(transcript: { session_id: string; path: string }): Bindings {
  const file = bindingsReading();
  file.transcripts = [transcript];
  return file;
}

/** The outcome of each use of one kind and name in these transcripts, in order. */
function outcomesOf(listed: { session_id: string; path: string }[], kind: string, name: string) {
  const { uses } = readTranscripts(listed);
  return uses.filter((u) => u.kind === kind && u.name === name).map((u) => u.outcome);
}

/**
 * A Claude Code transcript holding one call and, unless `result` is null, the
 * `tool_result` record that answers it, in the shape real transcripts carry.
 */
function transcriptOf(
  session: string,
  call: Record<string, unknown>,
  result: Record<string, unknown> | null = { content: "ok", is_error: false },
) {
  const id = `toolu_${Math.random().toString(36).slice(2)}`;
  const lines: unknown[] = [
    { type: "assistant", sessionId: session, message: { content: [{ ...call, id }] } },
  ];
  if (result) {
    const answer = { type: "tool_result", tool_use_id: id, ...result };
    lines.push({ type: "user", sessionId: session, message: { content: [answer] } });
  }
  return lines.map((line) => `${JSON.stringify(line)}\n`).join("");
}

type Call = [Record<string, unknown>, Record<string, unknown> | null];
/** A result refusing a call, in the shape a real Claude Code refusal carries (T1:155). */
const REFUSED = {
  content: "<tool_use_error>Permission for this action was denied</tool_use_error>",
  is_error: true,
};
/** The hand-back's bound performer, called. */
const SEND = { type: "tool_use", name: "SendMessage", input: { to: "lead", message: "done" } };

/**
 * The example bindings reading one transcript, written under `dir`, holding
 * these calls in order, each with its result, or none yet when null.
 */
function bindingsOfCalls(dir: string, ...calls: Call[]): Bindings {
  const session = "12120012-0000-4000-8000-000000000012";
  const path = join(dir, `${session}.jsonl`);
  writeFileSync(path, calls.map(([call, result]) => transcriptOf(session, call, result)).join(""));
  const file = bindingsReading();
  file.transcripts = [{ session_id: session, path }];
  return file;
}

/**
 * Give the session a bindings file reads a subagent transcript holding these
 * calls, with this sidecar, or none when null. Use a fresh `dir` for it.
 */
function withSubagent(
  file: Bindings,
  id: string,
  sidecar: Record<string, unknown> | null,
  ...calls: Call[]
): Bindings {
  const [main] = file.transcripts;
  if (!main) throw new Error("no transcript");
  const dir = join(main.path.replace(/\.jsonl$/, ""), "subagents");
  mkdirSync(dir, { recursive: true });
  const lines = calls.map(([call, result]) => transcriptOf(main.session_id, call, result));
  writeFileSync(join(dir, `agent-${id}.jsonl`), lines.join(""));
  if (sidecar) writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify(sidecar));
  return file;
}

/** The Codex threads `codexBindingsOf` writes: the one listed, and the child it starts. */
const CODEX_PARENT = "01a30000-0000-7000-8000-0000000000e0";
const CODEX_CHILD = "01a30000-0000-7000-8000-0000000000e1";

/**
 * A Codex `CommandExecution` record running this shell line, with no
 * `exit_code` when it is null; with `skill`, its `parsed_cmd` reads that
 * skill's SKILL.md; with `output`, it carries that `stdout` and `stderr`, each
 * "" when not given, as a real rollout does.
 */
function commandRecord(
  line: string,
  status: string,
  exitCode: number | null,
  skill?: string,
  output?: { stdout?: string; stderr?: string },
) {
  const part = skill
    ? { type: "read", cmd: line, name: "SKILL.md", path: `/codex/skills/${skill}/SKILL.md` }
    : { type: "unknown", cmd: line };
  const item = {
    type: "CommandExecution",
    id: `cmd-${Math.random().toString(36).slice(2)}`,
    command: ["/bin/zsh", "-lc", line],
    parsed_cmd: [part],
    status,
    ...(exitCode === null ? {} : { exit_code: exitCode }),
    ...(output === undefined ? {} : { stdout: output.stdout ?? "", stderr: output.stderr ?? "" }),
  };
  return { type: "event_msg", payload: { type: "item_completed", item } };
}

/**
 * The example bindings reading one Codex rollout holding `records`, written in
 * a Codex home under `dir`. With `child`, it also starts a fresh child thread
 * whose rollout holds those records, or whose rollout is gone ("missing").
 */
function codexBindingsOf(
  dir: string,
  records: unknown[],
  child: unknown[] | "missing" | null = null,
): Bindings {
  const day = join(dir, "sessions", "2026", "10", "04");
  mkdirSync(day, { recursive: true });
  const jsonl = (lines: unknown[]) => lines.map((line) => `${JSON.stringify(line)}\n`).join("");
  const meta = (id: string) => ({ type: "session_meta", payload: { id } });
  const started = { type: "SubAgentActivity", id: "call_s1", kind: "started" };
  const start = {
    type: "event_msg",
    payload: { type: "item_completed", item: { ...started, agent_thread_id: CODEX_CHILD } },
  };
  const path = join(day, `rollout-2026-10-04T10-00-00-${CODEX_PARENT}.jsonl`);
  writeFileSync(path, jsonl([meta(CODEX_PARENT), ...records, ...(child ? [start] : [])]));
  if (Array.isArray(child)) {
    const childPath = join(day, `rollout-2026-10-04T10-00-01-${CODEX_CHILD}.jsonl`);
    writeFileSync(childPath, jsonl([meta(CODEX_CHILD), ...child]));
  }
  return reading({ session_id: CODEX_PARENT, path });
}

function stateOf(result: Result, id: string) {
  const [table, operation] = id.split("/");
  const row = result.operations.find((o) => o.table === table && o.id === operation);
  if (!row) throw new Error(`no row for ${id}`);
  return row.state;
}

describe("MQ-353 · the negative control", () => {
  it("reports build as bound-but-unused when the build was done by hand", () => {
    const result = checkReceipts({ bindings: bindingsReading([BY_HAND, "claude-built-by-hand"]) });
    expect(stateOf(result, "story-worker/build")).toBe("bound-but-unused");
  });
});

describe("MQ-353 · a skill bound on Claude Code (AE1)", () => {
  it("marks build used by a Skill call to compound-engineering:ce-work", () => {
    const result = checkReceipts({ bindings: bindingsReading([AFTER, "claude-after-restart"]) });
    expect(stateOf(result, "story-worker/build")).toBe("used");
  });
});

/** The example bindings with one operation rebound to another performer. */
function rebound(file: Bindings, id: string, kind: string, nativeId: string): Bindings {
  const [table, operation] = id.split("/");
  const binding = file.operations.find((o) => o.table === table && o.id === operation);
  if (!binding) throw new Error(`no binding ${id}`);
  Object.assign(binding, { kind, native_id: nativeId });
  return file;
}

describe("MQ-353 · where a use is found", () => {
  it("counts a Skill call found only in a subagent transcript", () => {
    const result = checkReceipts({ bindings: bindingsReading([BEFORE, "claude-before-restart"]) });
    expect(stateOf(result, "story-worker/review")).toBe("used");
    const review = result.operations.find((o) => o.id === "review");
    expect(review?.where).toContain("subagent");
    expect(result.transcripts[0]).toMatchObject({ status: "read", subagents: 1 });
  });

  it("marks build used on Codex when parsed_cmd reads the bound skill's SKILL.md", () => {
    const file = reading(ROLLOUT);
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/build")).toBe("used");
  });

  it("reads every transcript the bindings file lists, across a restart", () => {
    const result = checkReceipts({
      bindings: bindingsReading([BEFORE, "claude-before-restart"], [AFTER, "claude-after-restart"]),
    });
    expect(stateOf(result, "story-worker/plan")).toBe("used");
    expect(stateOf(result, "story-worker/build")).toBe("used");
    expect(result.transcripts.map((t) => t.status)).toEqual(["read", "read"]);
  });

  it("does not count a half-written last line", () => {
    const result = checkReceipts({ bindings: bindingsReading([BY_HAND, "claude-built-by-hand"]) });
    expect(stateOf(result, "story-worker/build")).toBe("bound-but-unused");
    expect(result.unbound).toEqual([]);
  });
});

describe("MQ-353 · text that only mentions a command", () => {
  it("does not read quoted text or a heredoc body as commands", () => {
    const quoted: [string, string] = ["ffff6666-0000-4000-8000-000000000006", "claude-quoted-text"];
    const file = rebound(
      bindingsReading(quoted),
      "story-worker/browser-test",
      "cli",
      "/usr/bin/gh",
    );
    const result = checkReceipts({ bindings: file });
    expect(stateOf(result, "session-restart/read-pane")).toBe("bound-but-unused");
    expect(stateOf(result, "story-worker/browser-test")).toBe("bound-but-unused");
  });
});

describe("MQ-353 · a Codex subagent", () => {
  it("reads the child rollout a SubAgentActivity names, in another date folder", () => {
    const result = checkReceipts({ bindings: reading(ROLLOUT) });
    const docReview = result.operations.find((o) => o.id === "doc-review");
    expect(docReview).toMatchObject({ state: "used" });
    expect(docReview?.where).toContain("subagent 019a0000-0000-7000-8000-0000000c41d0");
    expect(result.transcripts[0]).toMatchObject({ status: "read", subagents: 1 });
  });
});

describe("MQ-353 · each kind of performer", () => {
  it("marks a CLI binding used by a Bash call whose command starts with it, after a cd", () => {
    const file = rebound(
      bindingsReading([BEFORE, "claude-before-restart"]),
      "story-worker/browser-test",
      "cli",
      "/opt/homebrew/bin/gh",
    );
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/browser-test")).toBe("used");
  });

  it("marks herdr used by a Bash call that sets a variable first", () => {
    const result = checkReceipts({ bindings: bindingsReading([BEFORE, "claude-before-restart"]) });
    expect(stateOf(result, "session-restart/read-pane")).toBe("used");
  });

  it("marks a CLI used when a command starts inside $( or a subshell's (", () => {
    for (const command of [
      "PR=$(gh pr view 1 --json url)",
      "(gh pr view 1)",
      "PR=$( gh pr view )",
    ]) {
      const dir = mkdtempSync(join(tmpdir(), "receipt-check-subshell-"));
      const session = "ffff6666-0000-4000-8000-000000000006";
      const call = { type: "tool_use", name: "Bash", input: { command } };
      writeFileSync(join(dir, `${session}.jsonl`), transcriptOf(session, call));
      const file = rebound(
        bindingsReading(),
        "story-worker/browser-test",
        "cli",
        "/opt/homebrew/bin/gh",
      );
      file.transcripts = [{ session_id: session, path: join(dir, `${session}.jsonl`) }];
      const state = stateOf(checkReceipts({ bindings: file }), "story-worker/browser-test");
      rmSync(dir, { recursive: true });
      expect(state, command).toBe("used");
    }
  });

  it("does not mark a CLI used by a command that only mentions it", () => {
    const file = rebound(
      bindingsReading([AFTER, "claude-after-restart"]),
      "story-worker/browser-test",
      "cli",
      "/usr/local/bin/test",
    );
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/browser-test")).toBe(
      "bound-but-unused",
    );
  });

  it("marks a CLI binding used by a Codex exec command", () => {
    const file = rebound(
      reading(ROLLOUT),
      "story-worker/browser-test",
      "cli",
      "/opt/homebrew/bin/gh",
    );
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/browser-test")).toBe("used");
  });

  it("marks a Codex MCP tool binding used by the McpToolCall item that ran it", () => {
    const file = rebound(
      reading(ROLLOUT),
      "story-worker/hand-back",
      "tool",
      "mcp__codex_apps__linear_save_comment",
    );
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/hand-back")).toBe("used");
  });

  it("marks a namespaced Codex tool binding used by the function call that ran it", () => {
    // A non-review operation: a review never counts from the author's own spawn (MQ-377).
    const file = rebound(
      reading(ROLLOUT),
      "story-worker/simplify",
      "tool",
      "collaboration.spawn_agent",
    );
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/simplify")).toBe("used");
  });

  it("marks apply_patch used by the FileChange a code-mode exec call's patch records", () => {
    const file = rebound(reading(ROLLOUT), "story-worker/hand-back", "tool", "apply_patch");
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/hand-back")).toBe("used");
  });

  it("marks an agent binding used by an Agent call with the bound type", () => {
    const file = rebound(
      bindingsReading([BEFORE, "claude-before-restart"]),
      "story-worker/simplify",
      "agent",
      "Explore",
    );
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/simplify")).toBe("used");
  });

  it("reads an Agent call with no type as general-purpose, the tool's default", () => {
    const file = rebound(
      bindingsReading([BEFORE, "claude-before-restart"]),
      "story-worker/simplify",
      "agent",
      "general-purpose",
    );
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/simplify")).toBe("used");
  });

  it("marks a tool binding used by a call to that tool", () => {
    const result = checkReceipts({ bindings: bindingsReading([BEFORE, "claude-before-restart"]) });
    expect(stateOf(result, "story-worker/hand-back")).toBe("used");
  });

  it("reports a fallback or unavailable binding as such, with nothing to detect", () => {
    const file = bindingsReading([BEFORE, "claude-before-restart"]);
    const [plan, build] = file.operations;
    Object.assign(plan ?? {}, { how_bound: "fallback", kind: "instructions", native_id: null });
    Object.assign(build ?? {}, { how_bound: "unavailable", kind: "none", native_id: null });
    const result = checkReceipts({ bindings: file });
    expect(stateOf(result, "story-worker/plan")).toBe("by fallback");
    expect(stateOf(result, "story-worker/build")).toBe("unavailable");
  });
});

describe("MQ-353 · a skill used through its own script", () => {
  it("counts a run of a file under the bound skill's own scripts folder as using the skill", () => {
    const result = checkReceipts({
      bindings: bindingsReading(["dddd4444-0000-4000-8000-000000000004", "claude-skill-script"]),
    });
    expect(stateOf(result, "story-worker/measure-context")).toBe("used");
    expect(stateOf(result, "session-restart/measure-context")).toBe("used");
  });

  it("does not count a script from another skill's folder, or a read of the bound one", () => {
    const result = checkReceipts({
      bindings: bindingsReading([
        "eeee5555-0000-4000-8000-000000000005",
        "claude-other-skill-script",
      ]),
    });
    expect(stateOf(result, "story-worker/measure-context")).toBe("bound-but-unused");
    expect(result.unbound).toEqual([]);
  });
});

describe("the checker runs from a plugin install, with no npm install", () => {
  it("reads a routing table's marked operations from a copy of supervision-setup with no node_modules", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-no-modules-"));
    try {
      cpSync("skills/supervision-setup", join(dir, "supervision-setup"), { recursive: true });
      const table = resolve(TABLE);
      const script = `import { readRoutingTable } from "./supervision-setup/scripts/routing-table.mjs";
        const read = readRoutingTable({ skill: "story-worker", table: { path: ${JSON.stringify(table)} } });
        process.stdout.write(JSON.stringify(read.marked ?? read));`;
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(run.stderr).toBe("");
      const here = readRoutingTable({ skill: "story-worker", table: { path: table } });
      expect(JSON.parse(run.stdout)).toEqual(here.marked);
      expect(here.marked.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads every supervision-setup script, and runs the checker, from a copy with no node_modules", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-no-modules-"));
    try {
      cpSync("skills/supervision-setup", join(dir, "supervision-setup"), { recursive: true });
      const scripts = readdirSync(join(dir, "supervision-setup", "scripts")).filter((f) =>
        f.endsWith(".mjs"),
      );
      expect(scripts).toContain("receipt-check.mjs");
      const imports = scripts.filter((f) => f !== "merge-gate.mjs").map((f) => `await import("./supervision-setup/scripts/${f}");`);
      const load = spawnSync(process.execPath, ["--input-type=module", "-e", imports.join("\n")], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(load.status).toBe(0);
      expect(load.stdout).toBe("");
      expect(load.stderr).toBe("");
      const gate = spawnSync(process.execPath, ["supervision-setup/scripts/merge-gate.mjs"], { cwd: dir, encoding: "utf8" });
      expect(gate.status).toBe(2);
      expect(gate.stdout).toBe("");
      expect(gate.stderr).toMatch(/^merge-gate: .*\nUsage: merge-gate\.mjs /);
      const run = spawnSync(process.execPath, ["supervision-setup/scripts/receipt-check.mjs"], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(run.stderr).toMatch(/^receipt-check: .*\nUsage: receipt-check\.mjs --bindings/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("package.json lists no runtime dependency", () => {
    const manifest = JSON.parse(readFileSync("package.json", "utf8"));
    expect(manifest.dependencies ?? {}).toEqual({});
  });
});

/**
 * GRO-11 — a plugin update or move takes away the table a bindings file
 * names. Codex deletes an old version's folder as soon as an update installs,
 * and Claude Code deletes it 14 days later, so a recorded path can name a
 * file that is gone. The checker then reads the table by skill name, beside
 * its own skill, and says it did.
 */
describe("GRO-11 · a routing table that moved", () => {
  /** A versioned plugin path that no longer exists, as an update leaves it. */
  const GONE = "/Users/maintainer/.claude/plugins/cache/grove/grove/0.0.1/skills/story-worker/routing.toml";

  it("reads the skill's table beside the checker when the recorded path is gone", () => {
    const read = readRoutingTable({ skill: "story-worker", table: { path: GONE } });
    expect(read.error).toBeUndefined();
    expect(read.path).toBe(resolve(TABLE));
    expect(read.moved).toBe(GONE);
    expect(read.marked).toEqual(["review", "doc-review"]);
  });

  it("GRO-12 · reports a relative recorded path that is gone as the path it resolved", () => {
    const relative = "nowhere/skills/story-worker/routing.toml";
    const read = readRoutingTable({ skill: "story-worker", table: { path: relative } });
    expect(read.path).toBe(resolve(TABLE));
    expect(read.moved).toBe(resolve(relative));
  });

  it("keeps the recorded path while it exists, and sets no moved", () => {
    const read = readRoutingTable({ skill: "story-worker", table: { path: resolve(TABLE) } });
    expect(read.path).toBe(resolve(TABLE));
    expect(read.moved).toBeUndefined();
  });

  it("resolves beside a copy of the skills, not beside the repo", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-moved-"));
    try {
      for (const skill of ["supervision-setup", "story-worker"]) {
        cpSync(join("skills", skill), join(dir, "skills", skill), { recursive: true });
      }
      const script = `import { readRoutingTable } from "./skills/supervision-setup/scripts/routing-table.mjs";
        const read = readRoutingTable({ skill: "story-worker", table: { path: ${JSON.stringify(GONE)} } });
        process.stdout.write(JSON.stringify(read));`;
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(run.stderr).toBe("");
      const read = JSON.parse(run.stdout);
      expect(read.path).toBe(join(realpathSync(dir), "skills", "story-worker", "routing.toml"));
      expect(read.moved).toBe(GONE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is an error naming both paths when the skill has no table beside the checker either", () => {
    const read = readRoutingTable({
      skill: "no-such-skill",
      table: { path: GONE.replace("story-worker", "no-such-skill") },
    });
    expect(read.error).toContain(GONE.replace("story-worker", "no-such-skill"));
    expect(read.error).toContain(resolve("skills", "no-such-skill", "routing.toml"));
  });

  it("never falls back for a skill name that is a path step", () => {
    for (const skill of [".", ".."]) {
      const read = readRoutingTable({ skill, table: { path: GONE } });
      expect(read.error, skill).toBe(`cannot read the routing table ${GONE}: ENOENT: no such file or directory, open '${GONE}'`);
    }
  });

  it("says in the report that the recorded table is gone and which one it read", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-moved-"));
    try {
      const file = bindingsReading([AFTER, "claude-after-restart"]);
      file.operations = file.operations.filter((o) => o.id === "build" || o.id === "plan");
      Object.assign(file.table as object, { path: GONE });
      const path = join(dir, "bindings.json");
      const check = () => spawnSync("node", [SCRIPT, "--bindings", path, "--not-run", "story-worker/plan"], { encoding: "utf8" });
      writeFileSync(path, JSON.stringify(file));
      const result = check();
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`table ${GONE}: gone; read ${resolve(TABLE)} instead`);
      // A move that keeps the table's content is not a change (GRO-12).
      expect(result.stdout).not.toContain("changed since setup read it");
      expect(result.stdout).not.toMatch(/^summary: .*the table changed/m);
      expect(result.stdout).toContain("fresh_context on review, doc-review");
      // Moved and changed: the table read in its place is not the one setup bound.
      Object.assign(file.table as object, { sha256: STALE_SHA256 });
      writeFileSync(path, JSON.stringify(file));
      const changed = check();
      expect(changed.status).toBe(1);
      expect(changed.stdout).toContain(`table ${GONE}: gone; read ${resolve(TABLE)} instead`);
      expect(changed.stdout).toContain(`table ${resolve(TABLE)}: changed since setup read it`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** The names of the uses of one kind that a shell line reads as. */
const usesOf = (line: string, kind: string) =>
  (shellUses(line) as { kind: string; name: string }[])
    .filter((use) => use.kind === kind)
    .map((use) => use.name);
const clisOf = (line: string) => usesOf(line, "cli");
const scriptOf = (line: string) => usesOf(line, "skill-script");

describe("a line that is only a substitution", () => {
  it("names only the substitution's own command as a use", () => {
    expect(clisOf("$(cat /tmp/cmd)")).toEqual(["cat"]);
  });
});

describe("a heredoc with CRLF line ends (S4b-2b-ii-b1h1 #3)", () => {
  it("names no line of the body as a use, though the line voids for the write guard (a pin)", () => {
    expect(clisOf("cat <<EOF\r\ngh pr view 12\r\nEOF\r")).toEqual(["cat"]);
  });
});

describe("zsh's =( ) after an escaped redirect (S4b-2b-ii-b1h1 R1 #3)", () => {
  it.each([
    ["\\>", "noglob echo \\>=(gh)", ["noglob"]],
    ["\\<", "echo \\<=(gh pr view)", ["echo"]],
    ["\\>!", "echo \\>!=(gh)", ["echo"]],
    ["\\&!", "echo \\&!=(gh)", ["echo"]],
    ["three backslashes", "echo \\\\\\>=(gh)", ["echo"]],
    ["\\< in an array", "a=(\\<=(gh)); true", ["true"]],
  ])("names no command of its own: %s", (_what, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["an escaped backslash", "echo \\\\>=(gh)"],
    ["an escaped backslash, >!", "echo \\\\>!=(gh)"],
    ["an escaped >, then a >", "echo \\>>=(gh)"],
  ])("still names it where the redirect is not escaped (a pin): %s", (_what, line) => {
    expect(clisOf(line)).toEqual(["echo", "gh"]);
  });
});

describe("a <<- with no word after it (S4b-2b-ii-b1h1 R1 #4)", () => {
  it.each(["cat <<-;", "cat f # <<-"])("names its command once: %s", (line) => {
    expect(clisOf(line)).toEqual(["cat"]);
  });

  it("is not read twice at each level of nested heredocs", () => {
    let line = "hi";
    for (let level = 8; level > 0; level--) line = `$(cat <<E${level} <<-\n${line}\nE${level}\n)`;
    expect(clisOf(line)).toHaveLength(71);
  });
});

describe("zsh's short for and select (S4b-2b-ii-b2 rows)", () => {
  it("names the body after the ( list as a use, though the list voids the line for the write guard", () => {
    expect(clisOf("for i (1) git status")).toEqual(["git"]);
    expect(clisOf("select x (a b) gh pr view")).toEqual(["gh"]);
  });
});

describe("a skill's script run from wherever the skill is installed", () => {
  const CLAUDE_CACHE = "/Users/maintainer/.claude/plugins/cache";
  const CODEX_CACHE = "/Users/maintainer/.codex/plugins/cache";

  it.each([
    ["a repo's .agents/skills folder", ".agents/skills/context-gauge/scripts/measure-context.sh", "context-gauge"],
    ["a repo's .claude/skills folder", ".claude/skills/context-gauge/scripts/measure-context.sh", "context-gauge"],
    [
      "Claude Code's plugin cache",
      `${CLAUDE_CACHE}/grove/grove/0.1.0/skills/context-gauge/scripts/measure-context.sh`,
      "grove:context-gauge",
    ],
    [
      "Codex's plugin cache",
      `${CODEX_CACHE}/grove/grove/0.1.0/skills/context-gauge/scripts/measure-context.sh`,
      "grove:context-gauge",
    ],
  ])("credits a script in %s to its skill, named by its plugin when it has one", (_where, path, skill) => {
    expect(scriptOf(`${path} --harness claude-code`)).toEqual([skill]);
    expect(scriptOf(`bash ${path}`)).toEqual([skill]);
  });

  it.each([
    ["double quotes", `"/Users/Jane Doe/.claude/plugins/cache/grove/grove/0.1.0/skills/context-gauge/scripts/x.mjs"`],
    ["single quotes", `'/Users/Jane Doe/.claude/plugins/cache/grove/grove/0.1.0/skills/context-gauge/scripts/x.mjs'`],
    ["a backslash", String.raw`/Users/Jane\ Doe/.claude/plugins/cache/grove/grove/0.1.0/skills/context-gauge/scripts/x.mjs`],
  ])("credits a script whose path holds a space, kept whole by %s", (_how, path) => {
    expect(scriptOf(`node ${path} --bindings "/Users/Jane Doe/b.json"`)).toEqual(["grove:context-gauge"]);
    expect(scriptOf(`${path} --harness claude-code`)).toEqual(["grove:context-gauge"]);
    expect((shellUses(`node ${path}`) as { kind: string; name: string }[])[0]).toEqual({ kind: "cli", name: "node" });
    expect(scriptOf(`OUT="$(${path} --harness x)"`)).toEqual(["grove:context-gauge"]);
  });

  it.each([
    ["inside double quotes", `PR="$(gh pr view --json url)"`, ["gh"]],
    ["unquoted", "PR=$(gh pr view)", ["gh"]],
    ["after another command", "echo $(date) && herdr agent list", ["echo", "date", "herdr"]],
  ])("reads a $( command substitution %s as its own command", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["in double quotes", String.raw`echo "\$(gh pr view)"`, ["echo"]],
    ["unquoted", String.raw`echo \$(gh pr view)`, ["echo"]],
    ["after an escaped backslash, which leaves it a real one", String.raw`echo "\\$(gh pr view)"`, ["echo", "gh"]],
  ])("never reads an escaped $( as a command: %s", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it("reads single-quoted $( as text, and keeps a backslash in double quotes as the shell does", () => {
    expect(clisOf(`echo '$(gh pr view)'`)).toEqual(["echo"]);
    expect(clisOf(String.raw`"/opt/my\tools/herdr" agent list`)).toEqual([String.raw`/opt/my\tools/herdr`]);
    expect(clisOf(String.raw`"/opt/my\"tools/herdr" agent list`)).toEqual([`/opt/my"tools/herdr`]);
  });

  /** Whether running `path` counts as using the skill a binding names. */
  const credits = (nativeId: string, path: string) =>
    (shellUses(`node ${path}`) as { kind: string; name: string }[])
      .filter((use) => use.kind === "skill-script")
      .some((use) => matches({ kind: "skill", native_id: nativeId }, use));

  it("never credits another plugin's same-named skill to a plugin-qualified binding", () => {
    const other = `${CLAUDE_CACHE}/other/otherplug/1.0/skills/context-gauge/scripts/gauge.mjs`;
    expect(credits("grove:context-gauge", other)).toBe(false);
    expect(credits("otherplug:context-gauge", other)).toBe(true);
  });

  it.each([
    ["a plugin's script, a bare binding (as Codex may list it)", "context-gauge", `${CODEX_CACHE}/grove/grove/0.1.0/skills/context-gauge/scripts/x.sh`],
    ["a repo's script, a plugin-qualified binding", "grove:context-gauge", ".agents/skills/context-gauge/scripts/x.sh"],
    ["a repo's script, a bare binding", "context-gauge", ".claude/skills/context-gauge/scripts/x.sh"],
  ])("credits %s by the skill's name alone", (_case, nativeId, path) => {
    expect(credits(nativeId, path)).toBe(true);
  });

  it("credits nothing for a plugin skill's file outside its scripts folder", () => {
    expect(
      scriptOf("cat /Users/maintainer/.claude/plugins/cache/grove/grove/0.1.0/skills/context-gauge/SKILL.md"),
    ).toEqual([]);
    expect(
      scriptOf("/Users/maintainer/.claude/plugins/cache/grove/grove/0.1.0/skills/context-gauge/run.sh"),
    ).toEqual([]);
  });
});

describe("a shell line's commands, read past quoted text, $( and comments", () => {
  const PLUGIN_SCRIPT = ".claude/plugins/cache/grove/grove/0.1.0/skills/context-gauge/scripts/x.mjs";
  const REPO_SCRIPT = ".agents/skills/context-gauge/scripts/x.mjs";

  it.each([
    ["an & in double quotes", `node "/Users/A&B/${PLUGIN_SCRIPT}"`],
    ["a ; and a | in single quotes", `node '/p/a;b|c/${PLUGIN_SCRIPT}'`],
    ["a ; in double quotes", `node "/p/a;b/${PLUGIN_SCRIPT}"`],
  ])("credits a script whose quoted path holds %s, and its interpreter", (_how, line) => {
    expect(clisOf(line)).toEqual(["node"]);
    expect(scriptOf(line)).toEqual(["grove:context-gauge"]);
  });

  it.each([
    ["after a separator", `echo "a; $(gh pr view)"`, ["echo", "gh"]],
    ["before a separator", `echo "$(date) and; more"`, ["echo", "date"]],
    ["holding its own separator", `echo "$(printf 'a'; gh pr view)"`, ["echo", "printf", "gh"]],
  ])("reads a $( in double quotes %s as a command", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["unquoted", `OUT=$(node "/p/a;b/${REPO_SCRIPT}")`],
    ["in double quotes", `OUT="$(node "/p/a;b/${REPO_SCRIPT}")"`],
  ])("reads a quoted path inside a $( %s as one word", (_where, line) => {
    expect(clisOf(line)).toEqual(["node"]);
    expect(scriptOf(line)).toEqual(["context-gauge"]);
  });

  it("reads a $( nested in a $(, and a subshell inside a $( whose ) does not close it", () => {
    expect(clisOf("X=$(echo $(gh pr view))")).toEqual(["echo", "gh"]);
    expect(clisOf("X=$( (cd /r && gh pr view) )")).toEqual(["cd", "gh"]);
  });

  it.each([
    ["a commit message", `git commit -m "fix: a; rm -rf x | tee"`, ["git"]],
    ["a string with an escaped quote", String.raw`echo "a \" ; gh"`, ["echo"]],
    ["an unclosed quote, which runs to the end of the line", `echo "abc; gh`, ["echo"]],
  ])("never reads quoted text as a command: %s", (_what, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it("joins a line continued by a backslash, and skips a comment", () => {
    expect(clisOf("cd /r && \\\n  gh pr view")).toEqual(["cd", "gh"]);
    const continued = `node \\\n  /r/${REPO_SCRIPT}`;
    expect(clisOf(continued)).toEqual(["node"]);
    expect(scriptOf(continued)).toEqual(["context-gauge"]);
    expect(clisOf("# Check the PR's state\ngh pr view 12")).toEqual(["gh"]);
  });

  it.each([
    ["a heredoc whose delimiter holds a dash", "cat <<END-OF-BODY > f\nit's here\nEND-OF-BODY\ngh pr create --body-file f", ["cat", "gh"]],
    ["a heredoc whose delimiter is escaped", "cat <<\\EOF > f\nit's here\nEOF\ngh pr view", ["cat", "gh"]],
    ["an ANSI-C quote holding an escaped quote", String.raw`echo $'it\'s'; gh pr view`, ["echo", "gh"]],
    ["a comment after a continued line", "gh pr view 1 \\\n# it's a note\ngh pr merge", ["gh", "gh"]],
  ])("never lets an apostrophe in %s hide the commands after it", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it("reads a $( inside $(( arithmetic as a command, and the arithmetic as none", () => {
    expect(clisOf("echo $(( $(wc -l < f) + 1 ))")).toEqual(["echo", "wc"]);
    expect(clisOf("i=$(( i + 1 )) && gh pr view")).toEqual(["gh"]);
  });

  it("reads a ) or a separator inside a ${ parameter expansion as text, and a $( inside it as a command", () => {
    expect(clisOf("X=$(echo ${x%)} gh pr view)")).toEqual(["echo"]);
    expect(clisOf("echo ${x#*;}; gh pr view")).toEqual(["echo", "gh"]);
    expect(clisOf("echo ${a:-${b%)}} && gh pr view")).toEqual(["echo", "gh"]);
    expect(clisOf("echo ${a:-$(gh pr view)}")).toEqual(["echo", "gh"]);
  });

  it.each([
    ["a case", "X=$(case no in yes) gh pr view;; esac)", ["gh"]],
    ["a case nested in a case", "X=$(case a in x) case b in y) echo;; esac;; esac) && gh pr view", ["echo", "gh"]],
    ["a pattern opened by its own (", "X=$(case a in (x) echo;; esac) && gh pr view", ["echo", "gh"]],
    ["a pattern with alternatives", "X=$(case a in x|y) echo;; esac) && gh pr view", ["echo", "gh"]],
    ["a case in a subshell", 'X="$( (case a in x) echo;; esac); gh pr view )"', ["echo", "gh"]],
  ])("never lets a pattern's ) in %s close the $( around it", (_what, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["on lines of their own", 'case "$1" in\n gh) echo pick ;;\n herdr) echo ok ;;\nesac', ["echo", "echo"]],
    ["quoted", 'case "$1" in "gh pr") echo pick ;; esac', ["echo"]],
  ])("never reads a case pattern %s as a command", (_how, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["an argument in a body", 'X="$(case x in a) echo esac;; b) gh pr view;; esac)"', ["echo", "gh"]],
    ["a pattern's second alternative", "case x in a | esac) echo hi;; esac; gh pr view", ["echo", "gh"]],
    ["the word a case tests", "case esac in a) echo;; esac; gh pr view", ["echo", "gh"]],
    ["an argument a later pattern follows", "case x in a) git log --grep esac;; b) gh pr merge;; esac", ["git", "gh"]],
    ["a pattern in its own (", "case x in a) echo;; (esac) gh pr merge;; esac", ["echo", "gh"]],
  ])("closes a case only on an esac where one can stand, never on %s", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["right after its in", "case x in esac; gh pr view", ["gh"]],
    ["after a body with no ;;", "case x in a) echo\nesac; gh pr view", ["echo", "gh"]],
    ["after a ;& fall-through", "case x in a) echo;& esac; gh pr view", ["echo", "gh"]],
    ["after a ;;& that tests on", "case x in a) echo;;& esac; gh pr view", ["echo", "gh"]],
  ])("closes a case on an esac %s", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it("never opens a case on a pattern named case", () => {
    expect(clisOf("case x in a) echo;; case) gh pr merge;; esac; herdr x")).toEqual(["echo", "gh", "herdr"]);
  });

  it.each([
    ["after a ${", "echo ${n} case in point; gh pr merge 1", ["echo", "gh"]],
    ["after a $( )", "echo $(date) case in a b; gh pr view", ["echo", "date", "gh"]],
    ["after a word that opens a body", "echo what to do case by case; for x in a b; do :; done; gh pr view", ["echo", ":", "gh"]],
    ["before an && in its word", "echo do case x && gh pr view", ["echo", "gh"]],
  ])("drops a case that a separator shows was only a word %s", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["!", 'X="$(! case x in a) gh pr view;; esac)"', ["gh"]],
    ["if", "X=$(if case x in a) true;; esac; then :; fi); gh pr view", ["true", ":", "gh"]],
    ["a lone &", 'X="$(sleep 1 & case x in a) echo;; esac)"; gh pr view', ["sleep", "echo", "gh"]],
  ])("opens a case after %s, so its pattern's ) never closes the $( around it", (_after, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["f() { … }", "f() { case $1 in a) echo;; merge) gh pr merge;; esac; }; f a", ["echo", "gh", "f"]],
    ["function f { … }", "function f { case $1 in a) gh pr view;; esac; }", ["gh"]],
    ["f() ( … )", "f() ( case $1 in a) gh pr view;; esac )", ["gh"]],
  ])("opens a case at the start of a function body, %s", (_shape, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  // zsh reads every word before an unquoted `()` as one more function name,
  // past a command's first word too: `gh pr view 12 name() more words` defines
  // five functions, exits 0, prints nothing and runs no command, so `gh` earns
  // no credit. The body is credited as any function's is, called or not.
  it.each([
    ["alone on the line", "gh pr view 12 name() more words", ["more"]],
    ["with a space before the ()", "gh pr view 12 name () more words", ["more"]],
    ["with a braced body", "gh pr view 12 name() { more words }", ["more"]],
    ["with the body right after the ()", "gh pr view 12 name(){ more words }", ["more"]],
    ["after a ;", "cd /repo; gh pr view 12 name() more words", ["cd", "more"]],
    ["after an &&", "cd /repo && gh pr view 12 name() more words", ["cd", "more"]],
    ["after a |", "echo a | gh pr view 12 name() more words", ["echo", "more"]],
    ["after a newline", "cd /repo\ngh pr view 12 name() more words", ["cd", "more"]],
    ["inside a $( )", 'echo "$(gh pr view 12 name() more words)"', ["echo", "more"]],
    ["with a redirect among them", "touch e21 > /dev/null x() y", ["y"]],
    ["after command", "command touch e25 x() y", ["y"]],
    ["inside an if", "if true; then touch e16 x() y; fi", ["true", "y"]],
    ["inside braces", "{ touch e17 x() y }", ["y"]],
    ["inside a subshell", "( touch e18 x() y )", ["y"]],
    ["after a declaration word, with no = before the ()", "local x() y", ["y"]],
  ])("credits none of the words before a function's (), %s", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  // A `name=()` past a command's first word is to zsh the array a
  // declaration word is given or a function's definition, and in neither
  // does the command's first word or the word after the `()` run. No line
  // below runs its `gh` or `b`: the one with a `$( )` and the last four
  // define functions, and the others declare.
  it.each([
    ["on a line continued after an &&", "cd /repo && \\\n  local arr=() gh", ["cd"]],
    ["on a line continued after its first word", "local\\\n arr=() gh pr view 1", []],
    ["after a += setting", "X+=1 local arr=() gh pr view 1", []],
    ["after a subscript's setting", "a[1]=x local arr=() gh pr view 1", []],
    ["after a setting's own array", "X=() local arr=() gh pr view 1", []],
    ["after a redirect", "2>/dev/null local arr=() gh pr view 1", []],
    ["after nocorrect", "nocorrect local arr=() gh pr view 1", []],
    ["after a setting and a continued line", "FOO=1 \\\nlocal arr=() gh", []],
    ["after a $( ), which still runs", "$(true) local arr=() gh pr view 1", ["true"]],
    ["after a declaration word", "local arr=() gh", []],
    ["after a declaration word and a setting", "X=1 local arr=() gh", []],
    ["after a declaration word, a setting and more words", "FOO=1 export arr=() gh pr view", []],
    ["after a declaration word and a setting whose quoted value holds a space", 'X="a b" local arr=() gh', []],
    ["after a declaration word that is not the first word", "echo local arr=() b", []],
    ["after a word that only starts with a declaration word", "localx arr=() b", []],
    ["after any other first word", "touch e13 a=() b", []],
    ["after a +=", "touch k5 arr+=() b", []],
  ])("credits no word around a name=() past a command's first word, %s", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["before a ;", "local arr=(); gh pr view 1", ["gh"]],
    ["with an option, before a newline", "typeset -a brr=()\ngh pr view 1", ["gh"]],
    ["twice on a line", "declare -a files=() names=()\ngh pr view 1", ["gh"]],
    ["in a function's body", "f() { local arr=(); gh pr view 1; }; f", ["gh", "f"]],
  ])("still credits the command after a name=() past a command's first word, %s", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["inside single quotes", "gh api graphql -f query='query() { viewer { login } }'", ["gh"]],
    ["inside double quotes", 'gh api graphql -f query="query() { viewer { login } }"', ["gh"]],
    ["in a $( ) that defines and calls a function", "echo e5 $(f() { echo inner }; f)", ["echo", "echo", "f"]],
    ["escaped", String.raw`touch e14 x\(\) y`, ["touch"]],
    ["as an empty array a setting holds", "a=() touch x", ["touch"]],
    ["as an empty array a second setting holds, after a plain one", "a=1 b=() touch x", ["touch"]],
    ["as a glob qualifier", "echo x *(N)", ["echo"]],
    ["after a function's name, which is then called", "f() { gh pr view 1; }; f", ["gh", "f"]],
  ])("still credits a command whose line holds a ( ) %s", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it("still credits a $( ) among the words before a function's (), since zsh runs it", () => {
    expect(clisOf("gh pr view $(cat f) name() body")).toEqual(["body", "cat"]);
  });

  // zsh rejects each line with a parse error and runs nothing, and the call
  // reads as not run from its result. The parser reads no definition there,
  // so the rest of the line reads as it did.
  it.each([
    ["in a for list", "for f in a () case; do gh; done", ["gh"]],
    ["inside a glob's group", "echo a(b()c) w1", ["echo"]],
  ])("reads no definition at a () zsh rejects, %s", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  // Known limits: what the parser reads where zsh does otherwise. zsh runs no
  // `touch` in the first two lines and no `gh` in the seventh, runs `cmd` in
  // the two anonymous functions and `touch` in the last two, and defines
  // both `a` and `b` in the other two. The last line sets two arrays and
  // defines nothing (`rc=0 fns=[]`, the file made).
  it.each([
    ["a name the line defines, then called as the CLI", "touch x() true; touch e2", ["true", "touch"]],
    ["a blank inside the ( ), which zsh rejects", "touch e1c name( ) more words", ["more"]],
    ["an anonymous function with a braced body", "() { cmd }", []],
    ["an anonymous function with a bare body", "() cmd", []],
    ["a function given two names", "function a b { touch e11; }", ["b"]],
    ["a function given two names, the second then called", "function a b { touch e11; }; b", ["b", "b"]],
    ["a body that is the next line's command, never called", "gh pr view 12 name()\ngh pr list", ["gh"]],
    ["a body after a name=() that another of the names then calls", "x a=() { touch p4 }; x", ["x"]],
    ["a second leading array setting, whose command zsh runs", "a=() b=() touch x", []],
  ])("reads, as a known limit, %s", (_what, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it("does not count a Bash call whose line only defined functions, and counts the body's command", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-functions-"));
    const call = { type: "tool_use", name: "Bash", input: { command: "gh pr view 12 name() more words" } };
    const file = bindingsOfCalls(dir, [call, { content: "", is_error: false }]);
    const outcomes = ["gh", "more"].map((cli) => outcomesOf(file.transcripts, "cli", cli));
    rmSync(dir, { recursive: true });
    expect(outcomes).toEqual([[], ["ran"]]);
  });

  it("does not count a Codex command whose line only defined functions, and counts the body's command", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-codex-functions-"));
    const record = commandRecord("gh pr view 12 name() more words", "completed", 0, undefined, { stdout: "" });
    const file = codexBindingsOf(dir, [record]);
    const outcomes = ["gh", "more"].map((cli) => outcomesOf(file.transcripts, "cli", cli));
    rmSync(dir, { recursive: true });
    expect(outcomes).toEqual([[], ["ran"]]);
  });

  it("never credits a pattern after a lone & as a command", () => {
    expect(clisOf("sleep 1 & case x in a) echo;; gh) jq;; esac")).toEqual(["sleep", "echo", "jq"]);
  });

  it("ends a body at a ;; only at its case's own depth, never inside a (( ))", () => {
    expect(clisOf("X=$(case a in (x) for ((;;)); do break; done; gh pr view;; esac); jq .")).toEqual(["break", "gh", "jq"]);
  });

  it("reads the command right after a pattern's )", () => {
    expect(clisOf('case "$s" in OPEN) gh pr merge 12;; esac')).toEqual(["gh"]);
  });

  it("ends a comment at the newline, never at a ; inside it", () => {
    expect(clisOf("echo a # x; gh pr merge")).toEqual(["echo"]);
  });

  it.each([
    ["if and then", "if gh pr view 12; then gh pr merge 12; fi", ["gh", "gh"]],
    ["elif and else", "if test -f a; then :; elif gh pr view; then :; else jq .; fi", ["test", ":", "gh", ":", "jq"]],
    ["while and do", "while true; do gh pr checks 12; done", ["true", "gh"]],
    ["until", "until gh pr checks 12; do sleep 5; done", ["gh", "sleep"]],
    ["a brace group", "test -f x || { gh pr comment 1 -b y; }", ["test", "gh"]],
    ["!", "! gh pr view 12", ["gh"]],
    ["time -p", "time -p gh pr view", ["gh"]],
    ["a for loop", "for pr in 1 2; do gh pr view $pr; done", ["gh"]],
    ["an arithmetic for loop", "for ((i=0; i<3; i++)); do gh pr view; done", ["gh"]],
    ["an arithmetic command", "(( n > 1 )) && gh pr view", ["gh"]],
    ["a subshell in a subshell", "X=$( ( (echo a) ) )", ["echo"]],
    ["a redirect after a closing keyword", "if true; then gh pr view; fi > out; jq . out", ["true", "gh", "jq"]],
  ])("reads the real command after a shell keyword: %s", (_shape, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["with a setting", "env GH_TOKEN=x gh pr view", ["env", "gh"]],
    ["with options", "env -i -u HOME PATH=/bin gh pr view", ["env", "gh"]],
    ["alone", "env", ["env"]],
  ])("reads the command env runs, %s", (_how, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it("reads a skill's script that env runs", () => {
    expect(scriptOf(`env X=1 node /r/${REPO_SCRIPT}`)).toEqual(["context-gauge"]);
  });

  it.each([
    ["a lone &", "sleep 5 & gh pr checks 12", ["sleep", "gh"]],
    ["a |&", "make |& gh pr comment 1 -F -", ["make", "gh"]],
    ["a comment right after a &", "sleep 5 &# wait\ngh pr checks 12", ["sleep", "gh"]],
  ])("splits commands at %s", (_at, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["2>&1", "gh pr view 2>&1 | jq .", ["gh", "jq"]],
    ["&>", "gh pr view &> out; jq . out", ["gh", "jq"]],
    [">& before a word named case", "gh pr view >& case in x\njq .", ["gh", "jq"]],
  ])("never splits a command at the & in the redirect %s", (_redirect, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["unquoted", "PR=`gh pr view --json url`", ["gh"]],
    ["in double quotes", 'echo "url: `gh pr view --json url`"; jq .', ["echo", "gh", "jq"]],
    ["after a command", "cd `git rev-parse --show-toplevel` && gh pr view", ["cd", "git", "gh"]],
  ])("reads a command in backticks %s", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it("never reads an escaped backtick as a command", () => {
    expect(clisOf("echo \\`gh pr view\\`; jq .")).toEqual(["echo", "jq"]);
  });

  it.each([
    ["a $(", "cat <<EOF > f\n$(gh pr view)\nEOF\njq . f", ["cat", "gh", "jq"]],
    ["backticks", "cat <<EOF\n`gh pr view`\nEOF", ["cat", "gh"]],
    ["a quote and a backslash", 'cat <<EOF\nsay \\"hi"; $(gh pr view)\nEOF', ["cat", "gh"]],
  ])("reads %s in an unquoted heredoc's body as a command", (_what, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["a quoted heredoc", "cat <<'EOF'\n$(gh pr view)\nEOF", ["cat"]],
    ["an escaped heredoc", "cat <<\\EOF\n$(gh pr view)\nEOF", ["cat"]],
    ["an escaped $( in an unquoted heredoc", "cat <<EOF\n\\$(gh pr view)\nEOF", ["cat"]],
  ])("never reads text the shell does not run as a command: %s", (_what, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["a function body that is a case", 'X="$(f() case $1 in a) echo;; esac; f a; gh pr view)"; jq .', ["echo", "f", "gh", "jq"]],
    ["an escaped ; before it", "echo \\; case x in foo\ngh pr merge 1", ["echo", "gh"]],
    ["time -p before it", "time -p case x in a) gh pr view;; esac", ["gh"]],
  ])("opens a case only where a command starts: %s", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it("never reads a later pattern of a function's case as a command", () => {
    expect(clisOf("f() case $1 in a) echo;; merge) gh pr merge;; esac")).toEqual(["echo", "gh"]);
  });

  it.each([
    ["an unmatched backtick", "cat <<EOF\nunclosed `tick\nEOF\ngh pr view", ["cat", "gh"]],
    ["an unclosed $(", "cat <<EOF\n$(oops\nEOF\ngh pr view", ["cat", "gh"]],
  ])("never lets %s in a heredoc's body hide the commands after it", (_what, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["two heredocs in two commands", "cat <<A; cat <<B\nhello\nA\naa\nB\nbb", ["cat", "cat", "bb"]],
    ["two heredocs in one command", "cat <<A <<'B'\nx\nA\n$(gh pr view)\nB\nbb", ["cat", "bb"]],
    ["a terminator indented under <<", "cat <<'EOF'\nline\n  EOF\naa\nEOF\nbb", ["cat", "bb"]],
  ])("never reads a heredoc's body as commands: %s", (_shape, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["the second of two", "cat <<A <<B\nx\nA\n$(gh pr view)\nB\njq .", ["cat", "gh", "jq"]],
    ["one whose <<- strips tabs", "cat <<-EOF\n\t$(gh pr view)\n\tEOF\njq .", ["cat", "gh", "jq"]],
  ])("reads the commands an unquoted heredoc expands: %s", (_shape, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it("reads quotes inside a $( in an unquoted heredoc's body as quotes", () => {
    expect(clisOf('cat <<EOF\n$(echo "x; gh pr view")\nEOF')).toEqual(["cat", "echo"]);
    expect(scriptOf('cat <<EOF\n$(node "/a b/.claude/skills/foo/scripts/x.mjs")\nEOF')).toEqual(["foo"]);
  });

  it.each([
    ["a << inside quotes", "echo \"a<<b\" && cat <<'EOF'\ngh pr merge 1\nEOF", ["echo", "cat"]],
    ["a shift in arithmetic", "echo $((1<<n)) && cat <<'EOF'\ngh pr merge 1\nEOF", ["echo", "cat"]],
  ])("still reads the heredocs after %s, which has no terminator", (_what, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["a quoted one", "if true; then\n  cat <<'EOF'\n  gh pr merge 1\n  EOF\nfi", ["true", "cat"]],
    // Outside a compound bash runs this body to the end and gh does run: a
    // miss, the safe direction, kept so a body like the one above never credits.
    ["an unquoted one", "  cat <<EOF\n  $(gh pr merge 1)\n  EOF", ["cat"]],
    ["the lines after it", "cat <<'EOF'\nx\n  EOF\ngh pr view", ["cat"]],
    ["a command after the compound", "if true; then\n  cat <<'EOF'\n  x\n  EOF\nfi\ngh x", ["true", "cat"]],
  ])("drops to the end the body of a heredoc whose terminator is only indented under <<: %s", (_what, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["as the last word", "echo x >| gh", ["echo"]],
    ["before a pipe", "echo x >| f | jq .", ["echo", "jq"]],
    ["after an escaped backslash", "echo a \\\\>| gh", ["echo"]],
  ])("never splits a command at the | of a >| redirect, %s", (_where, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it("never reads a here-string's <<< as a heredoc", () => {
    expect(clisOf("grep x <<< EOF\ngh pr merge 1\nEOF")).toEqual(["grep", "gh", "EOF"]);
  });

  it.each([
    ["holding two commands", "((gh pr view 1; gh pr view 2) 2>&1) | jq .", ["gh", "gh", "jq"]],
    ["closed apart", "((echo a) )", ["echo"]],
  ])("reads a (( whose parens close apart as subshells, %s", (_how, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["grouped options", "env -iu HOME gh pr view", ["env", "gh"]],
    ["-S, whose value is a command line", "env -S 'gh pr view'", ["env"]],
    ["called by its path", "/usr/bin/env gh pr view", ["/usr/bin/env", "gh"]],
  ])("reads the command env runs past %s", (_how, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["on one line", "a=(x y z); gh pr view", ["gh"]],
    ["across lines", "cmd=(\n gh pr merge 12\n)", []],
  ])("never reads an array's words as commands, %s", (_how, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["a < <(", "while read -r n; do echo $n; done < <(gh pr list)", ["read", "echo", "gh"]],
    ["two <(", "diff <(gh pr view 1) <(gh pr view 2)", ["diff", "gh", "gh"]],
    ["a >(", "gh pr view > >(tee out)", ["gh", "tee"]],
  ])("reads a command in a process substitution, %s", (_what, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["a $(", "$(gh pr view --json url) jq", ["jq", "gh"]],
    ["backticks", "`gh pr view --json url` jq", ["jq", "gh"]],
  ])("reads the word after a leading %s as a command, which bash runs when the substitution expands to nothing", (_what, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it.each([
    ["an extglob", "[[ $x == @(a|gh) ]] && jq .", ["jq"]],
    ["an && and an -f", "[[ -n $x && -f y ]] && gh pr view", ["gh"]],
    ["a regex alternative", "[[ $x =~ a|gh ]] && jq .", ["jq"]],
    ["a grouped test after if", "if [[ ( -f a ) || -f b ]]; then gh pr view; fi", ["gh"]],
  ])("never reads the words of a [[ test as commands: %s", (_what, line, clis) => {
    expect(clisOf(line)).toEqual(clis);
  });

  it("reads a $( inside a [[ test as a command", () => {
    expect(clisOf("[[ -n $(gh pr view --json url) ]] && jq .")).toEqual(["gh", "jq"]);
  });

  it("drops a closing keyword right before a backtick", () => {
    expect(clisOf("X=`if true; then gh pr view; fi`; jq .")).toEqual(["true", "gh", "jq"]);
  });

  it("never lets an extglob's ) end a case pattern", () => {
    expect(clisOf("case x in @(a|b)) gh pr view;; esac; jq .")).toEqual(["gh", "jq"]);
  });
});

describe("MQ-377 · a Claude Code call counts only when it ran", () => {
  const REFUSED: [string, string] = ["77770007-0000-4000-8000-000000000007", "claude-outcomes"];
  const RAN: [string, string] = ["88880008-0000-4000-8000-000000000008", "claude-outcomes"];

  /** One fixture transcript, as `readTranscripts` takes the list of them. */
  const listed = ([sessionId, dir]: [string, string]) => [
    { session_id: sessionId, path: `${FIXTURES}/${dir}/${sessionId}.jsonl` },
  ];

  it("does not count a Skill call whose result refused it (is_error, a tool_use_error)", () => {
    const result = checkReceipts({ bindings: bindingsReading(REFUSED) });
    expect(stateOf(result, "story-worker/plan")).not.toBe("used");
    expect(outcomesOf(listed(REFUSED), "skill", "compound-engineering:ce-plan")).toEqual([
      "failed",
    ]);
    expect(outcomesOf(listed(REFUSED), "cli", "gh")).toEqual(["failed"]);
  });

  it("counts a Bash call that ran and exited non-zero as a use of its CLI", () => {
    const result = checkReceipts({ bindings: bindingsReading(RAN) });
    expect(stateOf(result, "session-restart/read-pane")).toBe("used");
    expect(outcomesOf(listed(RAN), "cli", "herdr")).toEqual(["ran"]);
  });

  it("does not count a Bash call whose shell could not run the command (exit 127)", () => {
    const result = checkReceipts({ bindings: bindingsReading(REFUSED) });
    expect(stateOf(result, "session-restart/read-pane")).not.toBe("used");
    expect(outcomesOf(listed(REFUSED), "cli", "herdr")).toEqual(["failed"]);
  });

  it("counts an MCP call whose result text reads as an error but carries no is_error", () => {
    const result = checkReceipts({ bindings: bindingsReading(RAN) });
    expect(stateOf(result, "session-restart/read-work-notes")).toBe("used");
  });

  it("counts a performer used when a refused call of it is followed by one that ran", () => {
    const result = checkReceipts({ bindings: bindingsReading(RAN) });
    expect(stateOf(result, "story-worker/build")).toBe("used");
    expect(outcomesOf(listed(RAN), "skill", "compound-engineering:ce-work")).toEqual([
      "failed",
      "ran",
    ]);
  });

  it("reads a call with no result yet as pending, neither used nor failed", () => {
    const result = checkReceipts({ bindings: bindingsReading(REFUSED) });
    expect(stateOf(result, "story-worker/capture-learning")).not.toBe("used");
    expect(outcomesOf(listed(REFUSED), "skill", "compound-engineering:ce-compound")).toEqual([
      "pending",
    ]);
  });

  it("reads a result whose content is an array of text blocks as it reads a string", () => {
    const session = "99990009-0000-4000-8000-000000000009";
    const call = { type: "tool_use", name: "Bash", input: { command: "herdr agent list" } };
    const states = ["Exit code 1\nno such pane", "Exit code 127\ncommand not found"].map((text) => {
      const dir = mkdtempSync(join(tmpdir(), "receipt-check-blocks-"));
      const result = { content: [{ type: "text", text }], is_error: true };
      writeFileSync(join(dir, `${session}.jsonl`), transcriptOf(session, call, result));
      const file = bindingsReading();
      file.transcripts = [{ session_id: session, path: join(dir, `${session}.jsonl`) }];
      const state = stateOf(checkReceipts({ bindings: file }), "session-restart/read-pane");
      rmSync(dir, { recursive: true });
      return state;
    });
    // Exit code 1: the command ran. Exit code 127: the shell could not run it.
    expect(states.map((state) => state === "used")).toEqual([true, false]);
  });

  it("does not count a Bash call whose command was not executable (exit 126)", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-126-"));
    const call = { type: "tool_use", name: "Bash", input: { command: "herdr agent list" } };
    const file = bindingsOfCalls(dir, [
      call,
      { content: "Exit code 126\npermission denied: herdr", is_error: true },
    ]);
    const state = stateOf(checkReceipts({ bindings: file }), "session-restart/read-pane");
    const outcomes = outcomesOf(file.transcripts, "cli", "herdr");
    rmSync(dir, { recursive: true });
    expect(state).toBe("attempted-failed");
    expect(outcomes).toEqual(["failed"]);
  });

  it.each([
    ["zsh's parse error", "failed", "Exit code 1\n(eval):5: parse error near `\\n'"],
    ["bash's syntax error", "failed", "Exit code 1\nbash: eval: line 11: syntax error: unexpected end of file"],
    ["the syntax error of a bash started by path", "failed", "Exit code 1\n/bin/bash: eval: line 1: syntax error: unexpected end of file"],
    ["a newer bash's unmatched quote", "failed", "Exit code 2\n/bin/bash: eval: line 1: unexpected EOF while looking for matching `\"'"],
    ["zsh's unmatched quote", "failed", 'Exit code 1\n(eval):1: unmatched "'],
    ["zsh's unclosed brace", "failed", "Exit code 1\n(eval):2: closing brace expected"],
    ["a malformed `[[` in zsh", "failed", "Exit code 1\n(eval):3: condition expected: a"],
    ["zsh's parse error with no line number", "failed", "Exit code 1\n(eval): parse error near `()'"],
    ["zsh's unmatched quote with no line number", "failed", 'Exit code 1\n(eval): unmatched "'],
    ["zsh's unclosed brace with no line number", "failed", "Exit code 1\n(eval): closing brace expected"],
    ["zsh's unknown condition, which stops the rest of its list as it runs", "failed", "Exit code 2\n(eval):1: unknown condition: -z"],
    ["zsh's unknown condition with no line number", "failed", "Exit code 2\n(eval): unknown condition: -z"],
    ["an unknown condition from zsh's `[`, which carries on", "ran", "Exit code 1\n(eval):[:1: unknown condition: -z"],
    ["an unknown condition zsh names a function in, a known limit", "ran", "Exit code 2\nf: unknown condition: -z"],
    ["zsh's parse error with no line number after another line", "failed", "Exit code 1\na\n(eval): parse error near `()'"],
    ["a nested zsh's parse error", "ran", "Exit code 1\nzsh:1: parse error near `)'"],
    ["a nested bash's syntax error", "ran", "Exit code 2\nbash: -c: line 1: syntax error near unexpected token `)'"],
    ["the syntax error of a nested bash started by path", "ran", "Exit code 2\n/bin/bash: -c: line 1: syntax error: unexpected end of file"],
    ["a nested bash's unmatched quote", "ran", "Exit code 2\nbash: -c: line 1: unexpected EOF while looking for matching `\"'"],
    ["a tool's own parse error", "ran", "Exit code 2\nrg: regex parse error:\n    (?:a\n    ^\nerror: unclosed group"],
    ["a parse error not at a line's start", "ran", "Exit code 1\nlog: (eval):5: parse error"],
  ])("reads a Bash call whose result shows %s as %s", (_what, outcome, text) => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-parse-"));
    const call = { type: "tool_use", name: "Bash", input: { command: "herdr agent list\nif true; then" } };
    const file = bindingsOfCalls(dir, [call, { content: text, is_error: true }]);
    const state = stateOf(checkReceipts({ bindings: file }), "session-restart/read-pane");
    const outcomes = outcomesOf(file.transcripts, "cli", "herdr");
    rmSync(dir, { recursive: true });
    expect(state).toBe(outcome === "ran" ? "used" : "attempted-failed");
    expect(outcomes).toEqual([outcome]);
  });

  // The strings above are typed by hand; these come from a real bash, whose
  // error names it by the path it was started with and whose exit code and
  // wording differ by version. `eval` is how Claude Code runs a call's line.
  it.each([
    ["an unclosed `if`", "failed", ["-c", "eval 'herdr agent list\nif true; then'"]],
    ["an unclosed quote", "failed", ["-c", `eval 'herdr agent list "x'`]],
    ["an unclosed `if` in a nested shell", "ran", ["-c", "if true; then"]],
  ])("reads what a real /bin/bash prints for %s as %s", (_what, outcome, args) => {
    const shell = spawnSync("/bin/bash", args, { encoding: "utf8", env: { PATH: "/nonexistent" } });
    const text = `Exit code ${shell.status}\n${shell.stdout}${shell.stderr}`;
    expect(shell.status, text).toBeGreaterThan(0);
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-real-bash-"));
    const call = { type: "tool_use", name: "Bash", input: { command: "herdr agent list" } };
    const file = bindingsOfCalls(dir, [call, { content: text, is_error: true }]);
    const outcomes = outcomesOf(file.transcripts, "cli", "herdr");
    rmSync(dir, { recursive: true });
    expect(outcomes, text).toEqual([outcome]);
  });

  it("reads a result as a shell's only for a Bash call", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-parse-tool-"));
    const file = bindingsOfCalls(dir, [SEND, { content: "(eval):1: parse error near `)'" }]);
    const outcomes = outcomesOf(file.transcripts, "tool", "SendMessage");
    rmSync(dir, { recursive: true });
    expect(outcomes).toEqual(["ran"]);
  });

  // Claude Code clears `is_error` when it reads an exit as benign, as for a
  // grep's exit 1, so zsh's error can come back bare and unflagged. Only the
  // first line of such a result is read, and the last three rows pin the two
  // limits that come with it: a complaint zsh's `[` words as a parse error
  // loses the credit of a call that carried on, and a parse error that comes
  // after earlier output, with a line number or without, keeps the credit of
  // the commands it stopped.
  it.each([
    ["starts with zsh's unmatched quote", "failed", '(eval):1: unmatched "'],
    ["starts with zsh's unclosed brace", "failed", "(eval):2: closing brace expected"],
    ["starts with zsh's parse error", "failed", "(eval):5: parse error near `\\n'"],
    ["starts with zsh's parse error with no line number", "failed", "(eval): parse error near `()'"],
    ["starts with zsh's unknown condition", "failed", "(eval):1: unknown condition: -z\ncarried"],
    ["starts with an unknown condition from zsh's `[`", "ran", "(eval):[:1: unknown condition: -z\ncarried"],
    ["starts with a complaint from zsh's `[`", "failed", "(eval):1: parse error: condition expected: =\nok"],
    ["shows one only on a later line", "ran", "ok\n(eval):1: parse error near `x'"],
    ["shows one with no line number only on a later line", "ran", "ok\n(eval): parse error near `()'"],
  ])("reads an unflagged Bash result that %s as %s", (_what, outcome, text) => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-parse-bare-"));
    const call = { type: "tool_use", name: "Bash", input: { command: 'herdr agent list "x' } };
    const file = bindingsOfCalls(dir, [call, { content: text }]);
    const outcomes = outcomesOf(file.transcripts, "cli", "herdr");
    rmSync(dir, { recursive: true });
    expect(outcomes).toEqual([outcome]);
  });
});

describe("MQ-377 · a Codex call counts only when it ran", () => {
  const OUT = `${FIXTURES}/codex-outcomes`;
  const thread = (n: string) => `01a10000-0000-7000-8000-0000000000${n}`;
  const rolloutOf = (n: string, time: string) => ({
    session_id: thread(n),
    path: `${OUT}/sessions/2026/10/03/rollout-2026-10-03T${time}-${thread(n)}.jsonl`,
  });
  // MIXED: a refused post, commands, a patch, a started spawn, an interacted
  // thread, a script naming web_fetch, an aborted wait. LATER: the refused
  // post, then one that completed. FAILED: a spawn that failed. CHILDREN: one
  // started child archived, one whose rollout is gone.
  const MIXED = rolloutOf("a1", "09-00-00");
  const LATER = rolloutOf("a2", "09-10-00");
  const FAILED = rolloutOf("a3", "11-17-00");
  const CHILDREN = rolloutOf("a4", "12-00-00");

  const POST = "mcp__codex_apps__linear_save_comment";

  it("does not count a refused McpToolCall, and counts one that completed later", () => {
    const refused = rebound(reading(MIXED), "story-worker/post-work-note", "tool", POST);
    expect(stateOf(checkReceipts({ bindings: refused }), "story-worker/post-work-note")).not.toBe(
      "used",
    );
    expect(outcomesOf([MIXED], "tool", POST)).toEqual(["failed"]);
    const later = rebound(reading(LATER), "story-worker/post-work-note", "tool", POST);
    expect(stateOf(checkReceipts({ bindings: later }), "story-worker/post-work-note")).toBe("used");
    expect(outcomesOf([LATER], "tool", POST)).toEqual(["failed", "ran"]);
  });

  it("counts a CommandExecution that failed with exit code 1 as a use of its CLI", () => {
    const file = rebound(reading(MIXED), "story-worker/browser-test", "cli", "/usr/local/bin/npm");
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/browser-test")).toBe("used");
    expect(outcomesOf([MIXED], "cli", "npm")).toEqual(["ran"]);
  });

  it("does not count a CommandExecution with exit code 127 or a status it does not know", () => {
    const result = checkReceipts({ bindings: reading(MIXED) });
    expect(stateOf(result, "session-restart/read-pane")).not.toBe("used");
    expect(outcomesOf([MIXED], "cli", "herdr")).toEqual(["failed"]);
    const file = rebound(
      reading(MIXED),
      "story-worker/browser-test",
      "cli",
      "/opt/homebrew/bin/gh",
    );
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/browser-test")).not.toBe(
      "used",
    );
    expect(outcomesOf([MIXED], "cli", "gh")).toEqual(["failed"]);
  });

  it("does not count a CommandExecution with exit code 126, or failed with no exit code", () => {
    for (const exitCode of [126, null]) {
      const dir = mkdtempSync(join(tmpdir(), "receipt-check-codex-exit-"));
      const file = codexBindingsOf(dir, [commandRecord("herdr agent list", "failed", exitCode)]);
      const state = stateOf(checkReceipts({ bindings: file }), "session-restart/read-pane");
      const outcomes = outcomesOf(file.transcripts, "cli", "herdr");
      rmSync(dir, { recursive: true });
      expect(state, String(exitCode)).toBe("attempted-failed");
      expect(outcomes, String(exitCode)).toEqual(["failed"]);
    }
  });

  // Codex writes the shell's own error to the item's `stdout`, with `stderr`
  // left "", as every local rollout read on 2026-10-10 does.
  it.each([
    ["zsh's parse error in stdout", "failed", 1, { stdout: "zsh:1: parse error near `)'\n" }],
    ["zsh's parse error in stderr", "failed", 1, { stderr: "zsh:1: parse error near `)'" }],
    ["zsh's unmatched quote", "failed", 1, { stdout: 'zsh:1: unmatched "\n' }],
    ["zsh's unclosed brace", "failed", 1, { stdout: "zsh:2: closing brace expected\n" }],
    ["a malformed `[[` in zsh", "failed", 1, { stdout: "zsh:3: condition expected: a\n" }],
    ["zsh's parse error with no line number", "failed", 1, { stdout: "zsh: parse error near `()'\n" }],
    ["zsh's unmatched quote with no line number", "failed", 1, { stdout: 'zsh: unmatched "\n' }],
    ["zsh's unclosed brace with no line number", "failed", 1, { stdout: "zsh: closing brace expected\n" }],
    ["zsh's unknown condition, which stops the rest of its list as it runs", "failed", 2, { stdout: "zsh:1: unknown condition: -z\n" }],
    ["zsh's unknown condition with no line number", "failed", 2, { stdout: "zsh: unknown condition: -z\n" }],
    ["an unknown condition from zsh's `[`, which carries on", "ran", 1, { stdout: "zsh:[:1: unknown condition: -z\n" }],
    ["zsh's parse error after another line", "failed", 1, { stdout: "warning: x\nzsh:1: parse error near `)'\n" }],
    ["zsh's parse error not at a line's start", "ran", 1, { stdout: "log: zsh:1: parse error near `)'\n" }],
    ["a nested eval's parse error", "ran", 1, { stdout: "(eval):1: parse error near `)'\n" }],
    ["a tool's own parse error", "ran", 2, { stdout: "rg: regex parse error:\n    (?:a\nerror: unclosed group" }],
  ])("reads a failed CommandExecution whose output shows %s as %s", (_what, outcome, exitCode, output) => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-codex-parse-"));
    const record = commandRecord("herdr agent list", "failed", exitCode, undefined, output);
    const file = codexBindingsOf(dir, [record]);
    const state = stateOf(checkReceipts({ bindings: file }), "session-restart/read-pane");
    const outcomes = outcomesOf(file.transcripts, "cli", "herdr");
    rmSync(dir, { recursive: true });
    expect(state).toBe(outcome === "ran" ? "used" : "attempted-failed");
    expect(outcomes).toEqual([outcome]);
  });

  // A line can exit 0 though zsh could not parse part of it, as when the span
  // sits in an early stage of a pipeline, or stopped part of it at an
  // `unknown condition`, as in a subshell: the item is then `completed`, and
  // its `stdout` starts with zsh's error. Only the first line is read, and the
  // last row pins the limit that comes with it.
  it.each([
    ["starts with zsh's unmatched quote", "failed", { stdout: 'zsh:1: unmatched "\nzsh:1: parse error in command substitution\n' }],
    ["starts with zsh's parse error", "failed", { stdout: "zsh:1: parse error near `if'\nzsh:1: parse error in command substitution\npost\n" }],
    ["starts with zsh's parse error with no line number", "failed", { stdout: "zsh: parse error near `()'\nzsh:1: parse error in command substitution\n\ncarried\n" }],
    ["starts with zsh's parse error in stderr, its stdout empty", "failed", { stdout: "", stderr: "zsh:1: parse error near `if'\n" }],
    ["starts with zsh's unknown condition", "failed", { stdout: "zsh:1: unknown condition: -z\ncarried\n" }],
    ["starts with an unknown condition from zsh's `[`", "ran", { stdout: "zsh:[:1: unknown condition: -z\ncarried\n" }],
    ["shows one only on a later line", "ran", { stdout: "ok\nzsh:1: parse error near `x'\n" }],
  ])("reads a completed CommandExecution whose output %s as %s", (_what, outcome, output) => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-codex-parse-completed-"));
    const record = commandRecord("herdr agent list", "completed", 0, undefined, output);
    const file = codexBindingsOf(dir, [record]);
    const state = stateOf(checkReceipts({ bindings: file }), "session-restart/read-pane");
    const outcomes = outcomesOf(file.transcripts, "cli", "herdr");
    rmSync(dir, { recursive: true });
    expect(state).toBe(outcome === "ran" ? "used" : "attempted-failed");
    expect(outcomes).toEqual([outcome]);
  });

  // Only a command's output is the shell's: a patch that completed ran,
  // whatever text its item holds.
  it("reads a completed item that is not a command as ran, whatever its output starts with", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-codex-parse-patch-"));
    const item = { type: "FileChange", id: "patch-1", status: "completed", stdout: "zsh:1: parse error near `)'\n" };
    const file = codexBindingsOf(dir, [{ type: "event_msg", payload: { type: "item_completed", item } }]);
    const outcomes = outcomesOf(file.transcripts, "tool", "apply_patch");
    rmSync(dir, { recursive: true });
    expect(outcomes).toEqual(["ran"]);
  });

  it("marks apply_patch used by a completed FileChange", () => {
    const file = rebound(reading(MIXED), "story-worker/hand-back", "tool", "apply_patch");
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/hand-back")).toBe("used");
    expect(outcomesOf([MIXED], "tool", "apply_patch")).toEqual(["ran"]);
  });

  it("counts a spawn only when a started activity answers its call_id", () => {
    const spawn = "collaboration.spawn_agent";
    const started = rebound(reading(MIXED), "story-worker/simplify", "tool", spawn);
    expect(stateOf(checkReceipts({ bindings: started }), "story-worker/simplify")).toBe("used");
    const failed = rebound(reading(FAILED), "story-worker/simplify", "tool", spawn);
    expect(stateOf(checkReceipts({ bindings: failed }), "story-worker/simplify")).not.toBe("used");
    expect(outcomesOf([FAILED], "tool", spawn)).toEqual(["failed"]);
  });

  it("gives no credit to a tool an exec script names, in live code or a dead branch", () => {
    const file = rebound(reading(MIXED), "story-worker/hand-back", "tool", "web_fetch");
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/hand-back")).toBe(
      "bound-but-unused",
    );
    expect(outcomesOf([MIXED], "tool", "web_fetch")).toEqual([]);
    // The exec calls themselves ran: one script's post was refused, but the script completed.
    expect(outcomesOf([MIXED], "tool", "exec")).toEqual(["ran", "ran"]);
  });

  it("does not read a thread an interacted activity names as a child", () => {
    const result = checkReceipts({ bindings: reading(MIXED) });
    expect(result.transcripts[0]).toMatchObject({ status: "read", subagents: 1 });
    const { uses } = readTranscripts([MIXED]);
    expect(uses.some((u) => u.where.includes(thread("e1")))).toBe(false);
    expect(uses.some((u) => u.where.includes(thread("c1")))).toBe(true);
  });

  it("reads a function call whose output starts 'aborted' as failed", () => {
    expect(outcomesOf([MIXED], "tool", "collaboration.wait_agent")).toEqual(["failed"]);
  });

  it("reports a started child it cannot find as missing, and reads one only archived", () => {
    const result = checkReceipts({ bindings: reading(CHILDREN) });
    expect(result.transcripts[0]).toMatchObject({ status: "read", subagents: 1 });
    expect(result.transcripts).toContainEqual(
      expect.objectContaining({ session_id: thread("d4"), status: "missing" }),
    );
    expect(stateOf(result, "story-worker/plan")).toBe("no evidence");
    const docReview = result.operations.find((o) => o.id === "doc-review");
    expect(docReview).toMatchObject({ state: "used" });
    expect(docReview?.where).toContain(`subagent ${thread("c4")}`);
  });
});

describe("MQ-377 · a review counts only from a fresh-context subagent", () => {
  // One session whose subagents sit in every context: a fork of the session, a
  // fresh subagent that fork started, a forked-skill subagent, one with no
  // sidecar, a fork of a fresh subagent, a fork whose parent has no sidecar, and
  // two forks naming each other. Each runs a skill named for its context. No
  // Claude fork of a fork exists on this machine, so those shapes are synthetic.
  const SESSION: [string, string] = [
    "abab0010-0000-4000-8000-000000000010",
    "claude-fresh-context",
  ];

  function reviewRow(file: Bindings, id = "story-worker/review") {
    const [table, operation] = id.split("/");
    const row = checkReceipts({ bindings: file }).operations.find(
      (o) => o.table === table && o.id === operation,
    );
    if (!row) throw new Error(`no row for ${id}`);
    return row;
  }
  const reviewBy = (skill: string) =>
    rebound(bindingsReading(SESSION), "story-worker/review", "skill", skill);

  it("does not count a review run in a fork of the author's context, and says so", () => {
    const row = reviewRow(reviewBy("forked-review"));
    expect(row.state).toBe("bound-but-unused");
    expect(row.note).toBe("called only outside a fresh-context subagent: in a fork");
  });

  it("reads a sidecar whose agentType is fork as a fork, even with no isFork", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-agent-type-"));
    const call = { type: "tool_use", name: "Skill", input: { skill: "code-review" } };
    const review: Call = [call, { content: "Launching skill: code-review", is_error: false }];
    const fork = { agentType: "fork", toolUseId: "toolu_none" };
    const file = withSubagent(bindingsOfCalls(dir), "aforktype09", fork, review);
    const row = reviewRow(file);
    rmSync(dir, { recursive: true });
    expect(row).toMatchObject({
      state: "bound-but-unused",
      note: "called only outside a fresh-context subagent: in a fork",
    });
  });

  it("does not claim only outside when a fresh subagent's call is still pending", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-pending-fresh-"));
    const call = { type: "tool_use", name: "Skill", input: { skill: "code-review" } };
    const fresh = { agentType: "general-purpose", toolUseId: "toolu_none" };
    const file = withSubagent(bindingsOfCalls(dir, [call, REFUSED]), "afresh10", fresh, [
      call,
      null,
    ]);
    const row = reviewRow(file);
    rmSync(dir, { recursive: true });
    expect(row).toMatchObject({
      state: "bound-but-unused",
      note: "1 call still pending in a fresh-context subagent",
    });
  });

  it("credits a Codex skill read only when its command completed", () => {
    const read = "cat /codex/skills/ce-doc-review/SKILL.md";
    const states = ["failed", "completed"].map((status) => {
      const dir = mkdtempSync(join(tmpdir(), "receipt-check-codex-read-"));
      const child = [commandRecord(read, status, 1, "ce-doc-review")];
      const file = codexBindingsOf(dir, [], child);
      const row = reviewRow(file, "story-worker/doc-review");
      const skill = outcomesOf(file.transcripts, "skill", "ce-doc-review");
      const cli = outcomesOf(file.transcripts, "cli", "cat");
      rmSync(dir, { recursive: true });
      return { status, state: row.state, skill, cli };
    });
    // The CLI ran either way (R3); only a completed read shows the skill was loaded.
    expect(states).toEqual([
      { status: "failed", state: "attempted-failed", skill: ["failed"], cli: ["ran"] },
      { status: "completed", state: "used", skill: ["ran"], cli: ["ran"] },
    ]);
  });

  // A completed command is not always one that ran: with the part zsh could
  // not parse before a pipe, the line exits 0 and the file was never read.
  it("does not credit a Codex skill read whose completed command starts with zsh's parse error", () => {
    const read = 'cat /codex/skills/ce-doc-review/SKILL.md "$(if)" | head -5';
    const stdout = "zsh:1: parse error near `if'\nzsh:1: parse error in command substitution\n";
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-codex-read-parse-"));
    const child = [commandRecord(read, "completed", 0, "ce-doc-review", { stdout })];
    const file = codexBindingsOf(dir, [], child);
    const row = reviewRow(file, "story-worker/doc-review");
    const skill = outcomesOf(file.transcripts, "skill", "ce-doc-review");
    const cat = outcomesOf(file.transcripts, "cli", "cat");
    const head = outcomesOf(file.transcripts, "cli", "head");
    rmSync(dir, { recursive: true });
    expect({ state: row.state, skill, cat, head }).toEqual({
      state: "attempted-failed",
      skill: ["failed"],
      cat: ["failed"],
      head: ["failed"],
    });
  });

  // Only the first line is read, as for the command itself: an error on a
  // later line follows the output of a read that ran.
  it("credits a Codex skill read whose completed command shows zsh's parse error only on a later line", () => {
    const read = "cat /codex/skills/ce-doc-review/SKILL.md";
    const stdout = "# The skill's text\nzsh:1: parse error near `x'\n";
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-codex-read-later-"));
    const child = [commandRecord(read, "completed", 0, "ce-doc-review", { stdout })];
    const file = codexBindingsOf(dir, [], child);
    const row = reviewRow(file, "story-worker/doc-review");
    const skill = outcomesOf(file.transcripts, "skill", "ce-doc-review");
    const cat = outcomesOf(file.transcripts, "cli", "cat");
    rmSync(dir, { recursive: true });
    expect({ state: row.state, skill, cat }).toEqual({ state: "used", skill: ["ran"], cat: ["ran"] });
  });

  it("notes where a marked performer was called on a no evidence line", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-no-evidence-"));
    const read = "cat /codex/skills/ce-doc-review/SKILL.md";
    const main = [commandRecord(read, "completed", 0, "ce-doc-review")];
    const row = reviewRow(codexBindingsOf(dir, main, "missing"), "story-worker/doc-review");
    rmSync(dir, { recursive: true });
    expect(row).toMatchObject({
      state: "no evidence",
      note: "called outside a fresh-context subagent in the transcripts read: in the main session",
    });
  });

  it("does not count a review the author ran in the main session, and says so", () => {
    const row = reviewRow(reviewBy("main-only-review"));
    expect(row.state).toBe("bound-but-unused");
    expect(row.note).toContain("main session");
  });

  it("counts a forked-skill subagent: general-purpose, no isFork, a parentAgentId", () => {
    expect(reviewRow(reviewBy("forked-skill-review")).state).toBe("used");
  });

  it("does not count a subagent with no sidecar, and says so", () => {
    const row = reviewRow(reviewBy("no-sidecar-review"));
    expect(row.state).toBe("bound-but-unused");
    expect(row.note).toContain("no sidecar");
  });

  it("counts a fresh subagent a fork started, and not a fork whose parent has no sidecar", () => {
    expect(reviewRow(reviewBy("fresh-under-fork-review")).state).toBe("used");
    const orphan = reviewRow(reviewBy("orphan-fork-review"));
    expect(orphan.state).toBe("bound-but-unused");
    expect(orphan.note).toContain("fork");
  });

  it("counts a fork of a fresh subagent, and stops at forks that name each other", () => {
    expect(reviewRow(reviewBy("fork-of-fresh-review")).state).toBe("used");
    expect(reviewRow(reviewBy("cycle-review")).state).toBe("bound-but-unused");
  });

  it("still counts an operation the table does not mark from any context", () => {
    for (const skill of ["main-only-review", "forked-review", "no-sidecar-review"]) {
      const file = rebound(bindingsReading(SESSION), "story-worker/simplify", "skill", skill);
      expect(reviewRow(file, "story-worker/simplify").state, skill).toBe("used");
    }
  });

  it("does not count a fork's replay of its parent's Agent call as an agent use", () => {
    const [sessionId, dir] = SESSION;
    const { uses } = readTranscripts([
      { session_id: sessionId, path: `${FIXTURES}/${dir}/${sessionId}.jsonl` },
    ]);
    expect(uses.filter((u) => u.kind === "agent").map((u) => u.where)).toEqual([sessionId]);
  });

  const CODEX_HOME = `${FIXTURES}/codex-fresh/sessions/2026/10/04`;
  const codexThread = (n: string) => `01a20000-0000-7000-8000-0000000000${n}`;
  const codexReading = (n: string, time: string): Bindings => {
    const file = bindingsReading();
    const id = codexThread(n);
    file.transcripts = [
      { session_id: id, path: `${CODEX_HOME}/rollout-2026-10-04T${time}-${id}.jsonl` },
    ];
    return file;
  };

  it("does not credit doc-review from a Codex child forked from the author", () => {
    // The fork's second session_meta, a copy of its parent's, names no fork: only the first counts.
    const row = reviewRow(codexReading("b1", "09-00-00"), "story-worker/doc-review");
    expect(row.state).toBe("bound-but-unused");
    expect(row.note).toContain("fork");
  });

  it("credits doc-review from a fork of a fresh Codex child", () => {
    const row = reviewRow(codexReading("b2", "10-00-00"), "story-worker/doc-review");
    expect(row).toMatchObject({ state: "used" });
    expect(row.where).toContain(`subagent ${codexThread("a8")}`);
  });

  it("does not count review bound to collaboration.spawn_agent: the spawn is the author's", () => {
    const file = rebound(
      reading(ROLLOUT),
      "story-worker/review",
      "tool",
      "collaboration.spawn_agent",
    );
    const row = reviewRow(file);
    expect(row.state).toBe("bound-but-unused");
    expect(row.note).toContain("main session");
  });
});

describe("MQ-377 · a call made but not run reads attempted-failed", () => {
  const dir = mkdtempSync(join(tmpdir(), "receipt-check-failed-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const HERDR_GONE: Call = [
    { type: "tool_use", name: "Bash", input: { command: "herdr agent list" } },
    { content: "Exit code 127\ncommand not found: herdr", is_error: true },
  ];

  function rowOf(result: Result, id: string) {
    const row = result.operations.find((o) => `${o.table}/${o.id}` === id);
    if (!row) throw new Error(`no row for ${id}`);
    return row;
  }

  it("notes the calls still pending beside a failed one", () => {
    const file = bindingsOfCalls(dir, [SEND, REFUSED], [SEND, null]);
    expect(rowOf(checkReceipts({ bindings: file }), "story-worker/hand-back")).toMatchObject({
      state: "attempted-failed",
      note: "1 call still pending",
    });
  });

  it("reads only failed calls plus a missing transcript as no evidence", () => {
    const file = bindingsOfCalls(dir, [SEND, REFUSED]);
    file.transcripts.push({ session_id: "gone", path: `${FIXTURES}/gone.jsonl` });
    expect(stateOf(checkReceipts({ bindings: file }), "story-worker/hand-back")).toBe(
      "no evidence",
    );
  });

  it("keeps a declared not run operation not reached when its shared performer failed", () => {
    const file = bindingsOfCalls(dir, HERDR_GONE, HERDR_GONE);
    const result = checkReceipts({ bindings: file, notRun: ["session-restart/type-into-pane"] });
    expect(rowOf(result, "session-restart/type-into-pane")).toMatchObject({
      state: "not reached",
      note: "2 failed calls seen",
    });
    expect(stateOf(result, "session-restart/read-pane")).toBe("attempted-failed");
  });

  it("reads a marked operation failed only in the main session as bound-but-unused", () => {
    const review = { type: "tool_use", name: "Skill", input: { skill: "code-review" } };
    const row = rowOf(
      checkReceipts({ bindings: bindingsOfCalls(dir, [review, REFUSED]) }),
      "story-worker/review",
    );
    expect(row).toMatchObject({
      state: "bound-but-unused",
      note: "called only outside a fresh-context subagent: in the main session",
    });
  });

  it("carries a review line only when its place names a subagent", () => {
    const handoff = join(dir, "handoff-review.md");
    writeFileSync(
      handoff,
      "## Receipt check\n\n" +
        "story-worker/review: used code-review in s-old\n" +
        "story-worker/doc-review: used compound-engineering:ce-doc-review in s-old subagent agent-a1\n",
    );
    const result = checkReceipts({
      bindings: bindingsReading([BY_HAND, "claude-built-by-hand"]),
      handoff,
    });
    expect(stateOf(result, "story-worker/review")).toBe("bound-but-unused");
    expect(rowOf(result, "story-worker/doc-review")).toMatchObject({
      state: "used",
      where: "s-old subagent agent-a1 (carried from handoff)",
    });
  });

  it("keeps a carried subagent use when its parent is read but its child rollout is not", () => {
    const home = mkdtempSync(join(tmpdir(), "receipt-check-carried-child-"));
    const file = codexBindingsOf(home, [], "missing");
    const handoff = join(home, "handoff.md");
    // As the check writes it: the parent's transcript line, and no line for a
    // child thread it read.
    writeFileSync(
      handoff,
      "## Receipt check\n\n" +
        `transcript ${CODEX_PARENT}: read /elsewhere/${CODEX_PARENT}.jsonl (1 subagent files)\n` +
        "story-worker/doc-review: used compound-engineering:ce-doc-review " +
        `in ${CODEX_PARENT} subagent ${CODEX_CHILD}\n`,
    );
    const result = checkReceipts({ bindings: file, handoff });
    rmSync(home, { recursive: true });
    expect(result.transcripts).toContainEqual(
      expect.objectContaining({ session_id: CODEX_CHILD, status: "covered" }),
    );
    expect(rowOf(result, "story-worker/doc-review")).toMatchObject({
      state: "used",
      where: `${CODEX_PARENT} subagent ${CODEX_CHILD} (carried from handoff)`,
    });
    expect(result.operations.filter((row) => row.state === "no evidence")).toEqual([]);
  });
});

describe("MQ-353 · used-but-unbound", () => {
  it("reports a Skill call to a performer no binding names", () => {
    const result = checkReceipts({ bindings: bindingsReading([BEFORE, "claude-before-restart"]) });
    expect(result.unbound.map((u) => u.name)).toEqual(["compound-engineering:ce-ideate"]);
  });

  it("reports a Codex read of an unbound skill's SKILL.md", () => {
    const file = reading(ROLLOUT);
    expect(checkReceipts({ bindings: file }).unbound.map((u) => u.name)).toEqual(["ce-ideate"]);
  });

  it("leaves out the level skill and setup, which ran the bindings themselves", () => {
    const result = checkReceipts({ bindings: bindingsReading([AFTER, "claude-after-restart"]) });
    expect(result.unbound).toEqual([]);
  });
});

describe("MQ-353 · what the check cannot see", () => {
  it("reports a missing transcript as missing evidence, not as unused", () => {
    const file = bindingsReading([AFTER, "claude-after-restart"]);
    file.transcripts.push({ session_id: "gone", path: `${FIXTURES}/gone.jsonl` });
    const result = checkReceipts({ bindings: file });
    expect(result.transcripts[1]).toMatchObject({ session_id: "gone", status: "missing" });
    expect(stateOf(result, "story-worker/build")).toBe("used");
    expect(stateOf(result, "story-worker/plan")).toBe("no evidence");
  });

  it("reports an operation the caller declares not run as not reached", () => {
    const result = checkReceipts({
      bindings: bindingsReading([BY_HAND, "claude-built-by-hand"]),
      notRun: ["story-worker/browser-test"],
    });
    expect(stateOf(result, "story-worker/browser-test")).toBe("not reached");
    expect(stateOf(result, "story-worker/build")).toBe("bound-but-unused");
  });

  it("keeps a use the caller declared not run as used", () => {
    const result = checkReceipts({
      bindings: bindingsReading([AFTER, "claude-after-restart"]),
      notRun: ["story-worker/build"],
    });
    expect(stateOf(result, "story-worker/build")).toBe("used");
  });
});

describe("MQ-353 · a handoff carrying an earlier result", () => {
  it("merges an operation used before a cross-machine restart as used", () => {
    const result = checkReceipts({
      bindings: bindingsReading([AFTER, "claude-after-restart"]),
      handoff: HANDOFF,
    });
    const docReview = result.operations.find((o) => o.id === "doc-review");
    expect(docReview).toMatchObject({ state: "used" });
    // A marked operation carries only from a line whose place names a subagent (MQ-377).
    expect(docReview?.where).toBe(
      "dddd4444-0000-4000-8000-000000000004 subagent agent-a7c1 (carried from handoff)",
    );
    expect(result.handoff).toMatchObject({ path: HANDOFF, merged: 1 });
  });

  it("treats a missing transcript the handoff read as covered, not as missing evidence", () => {
    const file = bindingsReading([AFTER, "claude-after-restart"]);
    const earlier = "dddd4444-0000-4000-8000-000000000004";
    file.transcripts.unshift({ session_id: earlier, path: `/elsewhere/${earlier}.jsonl` });
    const result = checkReceipts({ bindings: file, handoff: HANDOFF });
    expect(result.transcripts[0]).toMatchObject({ session_id: earlier, status: "covered" });
    expect(stateOf(result, "story-worker/plan")).toBe("bound-but-unused");
  });

  it("ignores a carried line about a transcript this run read itself", () => {
    const handoff = join(tmpdir(), `receipt-check-handoff-${process.pid}.md`);
    writeFileSync(
      handoff,
      `## Receipt check\n\nstory-worker/build: used compound-engineering:ce-work in ${BY_HAND}\n`,
    );
    const result = checkReceipts({
      bindings: bindingsReading([BY_HAND, "claude-built-by-hand"]),
      handoff,
    });
    rmSync(handoff);
    expect(stateOf(result, "story-worker/build")).toBe("bound-but-unused");
  });

  it("ignores a carried line naming a performer other than the one bound", () => {
    const handoff = join(tmpdir(), `receipt-check-handoff-other-${process.pid}.md`);
    writeFileSync(
      handoff,
      "## Receipt check\n\nstory-worker/review: used something-else in s-old\n",
    );
    const result = checkReceipts({
      bindings: bindingsReading([BY_HAND, "claude-built-by-hand"]),
      handoff,
    });
    rmSync(handoff);
    expect(stateOf(result, "story-worker/review")).toBe("bound-but-unused");
    expect(result.handoff).toMatchObject({ merged: 0 });
  });

  it("merges a carried CLI use whose path setup resolved differently on this machine", () => {
    const handoff = join(tmpdir(), `receipt-check-handoff-moved-${process.pid}.md`);
    writeFileSync(
      handoff,
      "## Receipt check\n\nsession-restart/read-pane: used /usr/local/bin/herdr in s-old\n",
    );
    const result = checkReceipts({
      bindings: bindingsReading([BY_HAND, "claude-built-by-hand"]),
      handoff,
    });
    rmSync(handoff);
    expect(stateOf(result, "session-restart/read-pane")).toBe("used");
  });

  it("does not count another plugin's skill of the same name, called or carried", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-namesake-"));
    const session = "eeee5555-0000-4000-8000-000000000005";
    const call = { type: "tool_use", name: "Skill", input: { skill: "other-framework:ce-work" } };
    writeFileSync(join(dir, `${session}.jsonl`), transcriptOf(session, call));
    const handoff = join(dir, "handoff.md");
    writeFileSync(
      handoff,
      "## Receipt check\n\nstory-worker/plan: used other-framework:ce-plan in s-old\n",
    );
    const file = bindingsReading();
    file.transcripts = [{ session_id: session, path: join(dir, `${session}.jsonl`) }];
    const result = checkReceipts({ bindings: file, handoff });
    rmSync(dir, { recursive: true });
    expect(stateOf(result, "story-worker/build")).toBe("bound-but-unused");
    expect(stateOf(result, "story-worker/plan")).toBe("bound-but-unused");
    expect(result.unbound.map((u) => u.name)).toContain("other-framework:ce-work");
  });

  it("merges only used lines, and only from the receipt-check section", () => {
    const result = checkReceipts({
      bindings: bindingsReading([BY_HAND, "claude-built-by-hand"]),
      handoff: HANDOFF,
    });
    expect(stateOf(result, "story-worker/build")).toBe("bound-but-unused");
    expect(stateOf(result, "story-worker/commit-and-pr")).toBe("bound-but-unused");
  });
});

describe("GRO-85 · reading an earlier hand-back's check", () => {
  // The check's output as a worker pastes it, under the heading the check reads.
  const earlier = (...lines: string[]) =>
    readEarlierCheck(`# Earlier hand-back\n\n## Receipt check\n\n${lines.join("\n")}\n\n## Notes\n`) as {
      failing: Map<string, string>;
      operations: number;
    };

  it("takes each failing state, and a moved line, as failing, with the state it failed in", () => {
    const { failing, operations } = earlier(
      "story-worker/plan: bound-but-unused compound-engineering:ce-plan",
      "story-worker/hand-back: attempted-failed SendMessage (1 still pending)",
      "story-worker/review: no evidence code-review (a transcript is missing)",
      "story-worker/build: moved off failing: was attempted-failed, now not reached (declared by caller) compound-engineering:ce-work",
      "story-worker/simplify: moved off failing: was no evidence, now by fallback (no performer to find)",
    );
    expect([...failing]).toEqual([
      ["story-worker/plan", "bound-but-unused"],
      ["story-worker/hand-back", "attempted-failed"],
      ["story-worker/review", "no evidence"],
      ["story-worker/build", "attempted-failed"],
      ["story-worker/simplify", "no evidence"],
    ]);
    expect(operations).toBe(5);
  });

  it("ignores used, shared, review, not reached and setup's states, and counts them as operation lines", () => {
    const { failing, operations } = earlier(
      "story-worker/build: used compound-engineering:ce-work in s-old",
      "session-restart/read-pane: used (shared): herdr in s-old; also bound to session-restart/send-keys; the check cannot tell which ran",
      'story-worker/review: used code-review in s-old subagent agent-a1; read: none recorded; args "base:abc"',
      "story-worker/hand-back: not reached (declared by caller) SendMessage",
      "story-worker/simplify: by fallback (no performer to find)",
      "story-worker/doc-review: unavailable (no performer to find)",
    );
    expect(failing.size).toBe(0);
    expect(operations).toBe(6);
  });

  it("takes no table, override, pr-body, transcript or summary line for an operation", () => {
    const { failing, operations } = earlier(
      "receipt-check: .context/bindings.json (story-worker, session s-old)",
      "table skills/story-worker/routing.toml: changed since setup read it (sha256 a, setup recorded b); rerun setup",
      "override .grove/story-worker.toml: changed since setup read it (gone, setup recorded b); rerun setup",
      "transcript s-old: read /Users/maintainer/s-old.jsonl (0 subagent files)",
      'pr-body /Users/maintainer/body.md: missing "Docs:": no line starts with it',
      "used-but-unbound: other:skill in s-old",
      "summary: 0 used, 0 used (shared), 1 bound-but-unused, 0 attempted-failed, 0 not reached, 0 no evidence, 0 used-but-unbound",
    );
    expect(failing.size).toBe(0);
    expect(operations).toBe(0);
  });

  it("takes an operation line whose state the check never prints as unreadable, and reads no state from it", () => {
    const lines = [
      "story-worker/plan: bound-but-",
      "story-worker/build: gibberish",
      "story-worker/review: used",
      "story-worker/hand-back: not in the bindings",
      "story-worker/simplify: moved off failing: was bound-but-unused",
      "story-worker/doc-review: moved off failing: was gibberish, now not reached (declared by caller) x",
      "story-worker/capture: moved off failing: was no evidence, now used x in s-old",
      "story-worker/restart:",
    ];
    const { failing, operations, unreadable } = earlier(
      "story-worker/compound: bound-but-unused compound-engineering:ce-compound",
      ...lines,
    ) as ReturnType<typeof earlier> & { unreadable: string[] };
    expect(unreadable).toEqual(lines);
    expect([...failing]).toEqual([["story-worker/compound", "bound-but-unused"]]);
    expect(operations).toBe(1);
  });

  it("reads only the receipt-check section, and only lines from their start", () => {
    const text = [
      "story-worker/plan: bound-but-unused compound-engineering:ce-plan",
      "## Receipt check",
      "  story-worker/build: bound-but-unused compound-engineering:ce-work",
      "- story-worker/review: bound-but-unused code-review",
      "story-worker/hand-back: bound-but-unused SendMessage",
      "## After",
      "story-worker/simplify: bound-but-unused compound-engineering:ce-simplify-code",
    ].join("\n");
    const { failing, operations } = readEarlierCheck(text) as { failing: Map<string, string>; operations: number };
    expect([...failing.keys()]).toEqual(["story-worker/hand-back"]);
    expect(operations).toBe(1);
    expect(readEarlierCheck("story-worker/plan: bound-but-unused x\n")).toMatchObject({ operations: 0 });
  });
});

describe("MQ-353 · the command line", () => {
  const dir = mkdtempSync(join(tmpdir(), "receipt-check-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function run(file: unknown, ...args: string[]) {
    const path = join(dir, `bindings-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(path, JSON.stringify(file));
    return spawnSync("node", [SCRIPT, "--bindings", path, ...args], { encoding: "utf8" });
  }

  it("prints the negative control's build as bound-but-unused and exits 1", () => {
    const result = run(bindingsReading([BY_HAND, "claude-built-by-hand"]));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      "story-worker/build: bound-but-unused compound-engineering:ce-work",
    );
    expect(result.stdout).toContain(`transcript ${BY_HAND}: read `);
  });

  it("exits 0 when every operation is used or declared not run", () => {
    const file = bindingsReading([AFTER, "claude-after-restart"]);
    file.operations = file.operations.filter((o) => o.id === "build" || o.id === "plan");
    const result = run(file, "--not-run", "story-worker/plan");
    expect(result.stdout).toContain(
      `story-worker/build: used compound-engineering:ce-work in ${AFTER}`,
    );
    expect(result.stdout).toContain("story-worker/plan: not reached (declared by caller)");
    expect(result.status).toBe(0);
  });

  it("GRO-12 · exits 1 when the table changed since setup, naming the remedy, with every operation clean", () => {
    const file = bindingsReading([AFTER, "claude-after-restart"]);
    file.operations = file.operations.filter((o) => o.id === "build" || o.id === "plan");
    expect(run(file, "--not-run", "story-worker/plan").status).toBe(0);
    Object.assign(file.table as object, { sha256: STALE_SHA256 });
    const result = run(file, "--not-run", "story-worker/plan");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      `changed since setup read it (sha256 ${TABLE_SHA256}, setup recorded ${STALE_SHA256}); ` +
        "rerun setup (seeded with the handoff when this session restarted), then this check",
    );
    expect(result.stdout).toMatch(/^summary: .*; the table changed since setup$/m);
  });

  it("GRO-12 · exits 1 when the override changed since setup, naming the remedy", () => {
    const file = bindingsReading([AFTER, "claude-after-restart"]);
    file.operations = file.operations.filter((o) => o.id === "build" || o.id === "plan");
    Object.assign(file.table as object, { override_sha256: STALE_SHA256 });
    const result = run(file, "--not-run", "story-worker/plan");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      `override ${resolve(OVERRIDE)}: changed since setup read it (sha256 ${OVERRIDE_SHA256}, setup recorded ${STALE_SHA256}); ` +
        "rerun setup (seeded with the handoff when this session restarted), then this check",
    );
    expect(result.stdout).toMatch(/^summary: .*; the override changed since setup$/m);
    expect(result.stdout).not.toContain("the table changed since setup");
  });

  it("GRO-12 · exits 1 when the override setup read is gone", () => {
    const file = bindingsReading([AFTER, "claude-after-restart"]);
    file.operations = file.operations.filter((o) => o.id === "build" || o.id === "plan");
    const gone = OVERRIDE.replace("story-worker.toml", "no-such-override.toml");
    Object.assign(file.table as object, { override: gone });
    const result = run(file, "--not-run", "story-worker/plan");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      `override ${resolve(gone)}: changed since setup read it (gone, setup recorded ${OVERRIDE_SHA256})`,
    );
  });

  it("GRO-12 · exits 2 on a bindings file that recorded no sha256 for its table or its override", () => {
    const noTable = bindingsReading([AFTER, "claude-after-restart"]);
    delete (noTable.table as Record<string, unknown>).sha256;
    const table = run(noTable);
    expect(table.status).toBe(2);
    expect(table.stderr).toContain("records no table.sha256");
    const noOverride = bindingsReading([AFTER, "claude-after-restart"]);
    Object.assign(noOverride.table as object, { override_sha256: null });
    const override = run(noOverride);
    expect(override.status).toBe(2);
    expect(override.stderr).toContain("records no table.override_sha256");
  });

  it("prints attempted-failed, counts it apart in the summary, and exits 1 on it alone", () => {
    const file = bindingsOfCalls(dir, [SEND, REFUSED]);
    file.operations = file.operations.filter((o) => o.id === "hand-back");
    const result = run(file);
    expect(result.stdout).toMatch(/^story-worker\/hand-back: attempted-failed SendMessage$/m);
    expect(result.stdout).toMatch(
      /^summary: 0 used, 0 used \(shared\), 0 bound-but-unused, 1 attempted-failed, 0 not reached, 0 no evidence, /m,
    );
    expect(result.status).toBe(1);
  });

  // The failing lines as story-worker's "Ready needs a passing check" names them:
  // an operation's bound-but-unused, attempted-failed, no evidence or moved off
  // failing line; a table or override changed since setup; a saved body's line
  // missing, malformed or repeated. The summary line repeats them and is never counted.
  const failingLines = (stdout: string) =>
    stdout
      .split("\n")
      .filter(
        (line) =>
          /^[a-z][\w-]*\/[\w-]+: (bound-but-unused|attempted-failed|no evidence|moved off failing)\b/.test(line) ||
          /^(table|override) .*: changed since setup read it/.test(line) ||
          /^pr-body .*\b(missing|malformed|repeated)\b/.test(line),
      );

  describe("GRO-80 · what the lead's rerun can show", () => {
    const byHand = () => {
      const file = bindingsReading([BY_HAND, "claude-built-by-hand"]);
      file.operations = file.operations.filter((o) => o.id === "build" || o.id === "plan");
      return file;
    };

    it("pin: one operation's line failing alone exits 1 with that line the only failing one, so it can be excepted, and a declared not-run operation beside it reads not reached", () => {
      const result = run(byHand(), "--not-run", "story-worker/plan");
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/^story-worker\/plan: not reached \(declared by caller\) compound-engineering:ce-plan$/m);
      expect(failingLines(result.stdout)).toEqual([
        "story-worker/build: bound-but-unused compound-engineering:ce-work",
      ]);
      expect(result.stdout).toMatch(
        /^summary: 0 used, 0 used \(shared\), 1 bound-but-unused, 0 attempted-failed, 1 not reached, 0 no evidence, /m,
      );
    });

    it("pin: two operations' lines failing are two failing lines", () => {
      const result = run(byHand());
      expect(result.status).toBe(1);
      expect(failingLines(result.stdout)).toEqual([
        "story-worker/plan: bound-but-unused compound-engineering:ce-plan",
        "story-worker/build: bound-but-unused compound-engineering:ce-work",
      ]);
    });

    it("pin: a table-changed line shows among the failing lines, beside the operation's", () => {
      const file = byHand();
      Object.assign(file.table as object, { sha256: STALE_SHA256 });
      const result = run(file, "--not-run", "story-worker/plan");
      expect(result.status).toBe(1);
      const failing = failingLines(result.stdout);
      expect(failing).toHaveLength(2);
      expect(failing[0]).toMatch(/^table .*: changed since setup read it \(sha256 /);
      expect(failing[1]).toBe("story-worker/build: bound-but-unused compound-engineering:ce-work");
    });
  });

  it("never carries an attempted-failed line from its own report in a handoff", () => {
    const before = run(bindingsOfCalls(dir, [SEND, REFUSED])).stdout;
    expect(before).toContain("story-worker/hand-back: attempted-failed SendMessage");
    const handoff = join(dir, "handoff-failed.md");
    writeFileSync(handoff, `# Handoff\n\n## Receipt check\n\n${before}\n## What I am doing\n`);
    const after = run(
      bindingsReading([BY_HAND, "claude-built-by-hand"]),
      "--handoff",
      handoff,
    ).stdout;
    expect(after).toContain("handoff: ");
    expect(after).toContain("(0 earlier uses carried)");
    expect(after).toMatch(/^story-worker\/hand-back: bound-but-unused SendMessage$/m);
  });

  it("reads its own report back from a handoff, so a restart carries it", () => {
    const before = run(bindingsReading([BEFORE, "claude-before-restart"])).stdout;
    const handoff = join(dir, "handoff.md");
    writeFileSync(
      handoff,
      `# Handoff\n\n## Receipt check\n\n${before}\n## What I am doing\n\nBuilding.\n`,
    );
    const after = run(
      bindingsReading([BY_HAND, "claude-built-by-hand"]),
      "--handoff",
      handoff,
    ).stdout;
    expect(after).toContain(
      `story-worker/plan: used compound-engineering:ce-plan in ${BEFORE} (carried from handoff)`,
    );
    // The whole place carries, so a marked review keeps the subagent it ran in.
    expect(after).toContain(
      `story-worker/review: used code-review in ${BEFORE} subagent agent-a1b2c3 (carried from handoff)`,
    );
    expect(after).toContain("story-worker/build: bound-but-unused");
  });

  describe("GRO-31 · a new worker hands the check an earlier worker's result", () => {
    // The earlier worker's report, saved under the heading with each line as `line` leaves it.
    const savedAs = (name: string, line = (printed: string) => printed) => {
      const before = run(bindingsReading([BEFORE, "claude-before-restart"])).stdout;
      const handoff = join(dir, name);
      const lines = before.split("\n").map(line).join("\n");
      writeFileSync(handoff, `## Receipt check\n\n${lines}\n`);
      return handoff;
    };
    const newWorker = (handoff: string, ...args: string[]) => {
      const file = bindingsReading([BY_HAND, "claude-built-by-hand"]);
      file.operations = file.operations.filter((o) => o.id === "build" || o.id === "plan");
      return run(file, "--handoff", handoff, ...args);
    };

    it("carries the uses and takes --not-run for the rest, and exits 0 only with both", () => {
      const handoff = savedAs("handoff-new-worker.md");
      const result = newWorker(handoff, "--not-run", "story-worker/build");
      expect(result.stdout).toContain(
        `story-worker/plan: used compound-engineering:ce-plan in ${BEFORE} (carried from handoff)`,
      );
      expect(result.stdout).toContain("story-worker/build: not reached (declared by caller)");
      expect(result.status).toBe(0);
      // A carried report's own lines for the rest do not carry: without the flag the check fails.
      const alone = newWorker(handoff);
      expect(alone.stdout).toContain("story-worker/build: bound-but-unused");
      expect(alone.status).toBe(1);
    });

    it.each([
      ["indented", (printed: string) => `  ${printed}`],
      ["bulleted", (printed: string) => `- ${printed}`],
      ["quoted", (printed: string) => `> ${printed}`],
    ])("carries nothing from lines the note %s", (what, line) => {
      const result = newWorker(savedAs(`handoff-${what}.md`, line));
      expect(result.stdout).toContain("(0 earlier uses carried)");
      expect(result.stdout).toMatch(/^story-worker\/plan: bound-but-unused /m);
    });
  });

  describe("GRO-15 · a handoff written for another story's --since carries nothing", () => {
    const A_SINCE = "2026-10-01T09:00:00Z";
    const B_SINCE = "2026-10-08T11:00:00Z";
    // Story A's report, pasted into its handoff; `edit` stands in for a since line changed on the way.
    const handoffOf = (since: string[], name: string, edit = (report: string) => report) => {
      const report = run(bindingsReading([BEFORE, "claude-before-restart"]), ...since).stdout;
      const path = join(dir, name);
      writeFileSync(path, `# Handoff\n\n## Receipt check\n\n${edit(report)}\n## What I am doing\n`);
      return path;
    };
    const storyB = (handoff: string, ...since: string[]) =>
      run(bindingsReading([BY_HAND, "claude-built-by-hand"]), "--handoff", handoff, ...since);
    const PLAN = `story-worker/plan: used compound-engineering:ce-plan in ${BEFORE} (carried from handoff)`;
    // How many uses a handoff's section reports, each of which a drop must name.
    const usedIn = (handoff: string) => readFileSync(handoff, "utf8").match(/^\S+: used /gm)?.length ?? 0;

    it.each([
      ["a different time", ["--since", A_SINCE], ["--since", B_SINCE], `carried since ${A_SINCE}, this run's ${B_SINCE}`],
      ["a since this run lacks", ["--since", A_SINCE], [], `carried since ${A_SINCE}, this run's none`],
      ["no since where this run has one", [], ["--since", B_SINCE], `carried since none, this run's ${B_SINCE}`],
    ])("drops every carried use when the handoff's since is %s, and says how many", (_what, a, b, why) => {
      const handoff = handoffOf(a, `handoff-${Math.random().toString(36).slice(2)}.md`);
      const after = storyB(handoff, ...b).stdout;
      expect(after).not.toContain(PLAN);
      expect(after).toMatch(/^story-worker\/plan: bound-but-unused /m);
      expect(usedIn(handoff)).toBeGreaterThan(0);
      expect(after).toContain(`(0 earlier uses carried, ${usedIn(handoff)} dropped: ${why})`);
    });

    it("keeps the carried uses when the two since times are one instant in two zones", () => {
      const after = storyB(handoffOf(["--since", A_SINCE], "handoff-same.md"), "--since", "2026-10-01T10:00:00+01:00").stdout;
      expect(after).toContain(PLAN);
      expect(after).not.toContain("dropped:");
    });

    it("drops the carried uses, and still runs, when the handoff's since does not read as a time", () => {
      const handoff = handoffOf(["--since", A_SINCE], "handoff-garbled.md", (report) =>
        report.replace(`since ${A_SINCE}:`, "since yesterday:"),
      );
      const result = storyB(handoff, "--since", B_SINCE);
      expect(result.status).toBe(1);
      // Only the carried use credits plan, so its state shows the drop alone.
      expect(result.stdout).not.toContain(PLAN);
      expect(result.stdout).toMatch(/^story-worker\/plan: bound-but-unused /m);
      expect(result.stdout).toContain(`${usedIn(handoff)} dropped: carried since yesterday, this run's ${B_SINCE}`);
    });

    it("drops the carried uses when the handoff's section holds two since lines, even when one matches", () => {
      const handoff = handoffOf(["--since", A_SINCE], "handoff-two-since.md", (report) =>
        report.replace(
          `since ${A_SINCE}: calls before it are not counted`,
          `since ${A_SINCE}: calls before it are not counted\nsince ${B_SINCE}: calls before it are not counted`,
        ),
      );
      const after = storyB(handoff, "--since", A_SINCE).stdout;
      expect(after).not.toContain(PLAN);
      expect(after).toMatch(/^story-worker\/plan: bound-but-unused /m);
      expect(after).toContain(`${usedIn(handoff)} dropped: carried since ${A_SINCE} and ${B_SINCE}, this run's ${A_SINCE}`);
    });

    it("keeps the carried uses through a chain of two restarts under one --since", () => {
      const first = handoffOf(["--since", A_SINCE], "handoff-chain-1.md");
      const second = join(dir, "handoff-chain-2.md");
      const report = storyB(first, "--since", A_SINCE).stdout;
      writeFileSync(second, `# Handoff\n\n## Receipt check\n\n${report}\n## What I am doing\n`);
      const after = storyB(second, "--since", A_SINCE).stdout;
      expect(report).toContain(PLAN);
      expect(after).toContain(PLAN);
      expect(after).not.toContain("dropped:");
    });
  });

  it("carries a use from a transcript left on another machine through every later restart", () => {
    const elsewhere = { session_id: BEFORE, path: `/elsewhere/${BEFORE}.jsonl` };
    const handoffOf = (report: string, name: string) => {
      const path = join(dir, name);
      writeFileSync(path, `# Handoff\n\n## Receipt check\n\n${report}\n## What I am doing\n`);
      return path;
    };
    // A, on the first machine; B, its successor on another; C, B's same-machine restart.
    const a = run(bindingsReading([BEFORE, "claude-before-restart"])).stdout;
    const bFile = bindingsReading([BY_HAND, "claude-built-by-hand"]);
    bFile.transcripts.unshift(elsewhere);
    const b = run(bFile, "--handoff", handoffOf(a, "handoff-a.md")).stdout;
    const cFile = bindingsReading(
      [BY_HAND, "claude-built-by-hand"],
      [AFTER, "claude-after-restart"],
    );
    cFile.transcripts.unshift(elsewhere);
    const c = run(cFile, "--handoff", handoffOf(b, "handoff-b.md")).stdout;
    expect(c).toContain(`transcript ${BEFORE}: covered by handoff`);
    expect(c).toContain(
      `story-worker/plan: used compound-engineering:ce-plan in ${BEFORE} (carried from handoff)`,
    );
    expect(c).not.toContain("no evidence compound");
  });

  it("exits 2 with one line on malformed input, never 1 as if unused", () => {
    const cases: [unknown[], unknown[], string[]][] = [
      [[{ session_id: "s-dir", path: dir }], [], []],
      [[null], [], []],
      [[], [], []],
      [bindingsReading([BY_HAND, "claude-built-by-hand"]).transcripts, [null], []],
      [bindingsReading([BY_HAND, "claude-built-by-hand"]).transcripts, [], ["--handoff", dir]],
      [bindingsReading([BY_HAND, "claude-built-by-hand"]).transcripts, [], ["--pr-body", dir]],
    ];
    for (const [transcripts, extraOperations, args] of cases) {
      const file = bindingsReading();
      file.transcripts = transcripts as Bindings["transcripts"];
      file.operations = [...file.operations, ...(extraOperations as Bindings["operations"])];
      const result = run(file, ...args);
      expect(result.status, JSON.stringify(transcripts) + args.join(" ")).toBe(2);
      expect(result.stderr.trim().split("\n")[0]).toMatch(/^receipt-check: /);
      expect(result.stderr).not.toMatch(/\n\s+at /);
    }
  });

  it("refuses a bindings file setup did not complete, with exit 2", () => {
    const file = bindingsReading([AFTER, "claude-after-restart"]);
    delete file.complete;
    const result = run(file);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("no completion marker");
  });

  it("exits 2 on a bindings file that is not JSON, never 1 as if unused", () => {
    const path = join(dir, "broken.json");
    writeFileSync(path, '{"skill": "story-worker",');
    const result = spawnSync("node", [SCRIPT, "--bindings", path], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("is not valid JSON");
  });

  it("exits 2 on a bindings file that is JSON but not a bindings file", () => {
    for (const text of ["null", '{"complete": {"at": "x"}}']) {
      const path = join(dir, "not-bindings.json");
      writeFileSync(path, text);
      const result = spawnSync("node", [SCRIPT, "--bindings", path], { encoding: "utf8" });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("is not a bindings file");
    }
  });

  it("lists the operations the table marks fresh_context, and says when the table changed", () => {
    const file = bindingsReading([AFTER, "claude-after-restart"]);
    Object.assign(file.table as object, { sha256: STALE_SHA256 });
    const changed = run(file).stdout;
    expect(changed).toContain("fresh_context on review, doc-review");
    expect(changed).toContain("changed since setup read it");
    Object.assign(file.table as object, { sha256: TABLE_SHA256 });
    const same = run(file).stdout;
    expect(same).toContain("fresh_context on review, doc-review");
    expect(same).not.toContain("changed since setup read it");
  });

  it("prints why a marked operation's use did not count on its line", () => {
    const fresh: [string, string] = [
      "abab0010-0000-4000-8000-000000000010",
      "claude-fresh-context",
    ];
    const file = rebound(
      bindingsReading(fresh),
      "story-worker/review",
      "skill",
      "main-only-review",
    );
    expect(run(file).stdout).toMatch(
      /^story-worker\/review: bound-but-unused main-only-review \(called only outside a fresh-context subagent: [^)]*main session\)$/m,
    );
  });

  it("prints the note on a no evidence line too", () => {
    const read = "cat /codex/skills/ce-doc-review/SKILL.md";
    const main = [commandRecord(read, "completed", 0, "ce-doc-review")];
    const file = codexBindingsOf(join(dir, "codex-home"), main, "missing");
    expect(run(file).stdout).toMatch(
      /^story-worker\/doc-review: no evidence compound-engineering:ce-doc-review \(a transcript is missing; called outside a fresh-context subagent in the transcripts read: in the main session\)$/m,
    );
  });

  it("reads the routing table in the bindings file's own checkout, run from elsewhere", () => {
    const checkout = mkdtempSync(join(tmpdir(), "receipt-check-checkout-"));
    const tableDir = join(checkout, "skills", "story-worker");
    mkdirSync(tableDir, { recursive: true });
    writeFileSync(
      join(tableDir, "routing.toml"),
      'skill = "story-worker"\n\n[[operation]]\nid = "plan"\nfresh_context = true\n',
    );
    const folder = join(checkout, ".context", "supervision", "worker");
    mkdirSync(folder, { recursive: true });
    const file = bindingsReading([AFTER, "claude-after-restart"]);
    file.transcripts = file.transcripts.map((t) => ({ ...t, path: resolve(t.path) }));
    writeFileSync(join(folder, "bindings.json"), JSON.stringify(file));
    const elsewhere = mkdtempSync(join(tmpdir(), "receipt-check-cwd-"));
    const result = spawnSync(
      "node",
      [resolve(SCRIPT), "--bindings", join(folder, "bindings.json")],
      { cwd: elsewhere, encoding: "utf8" },
    );
    rmSync(checkout, { recursive: true });
    rmSync(elsewhere, { recursive: true });
    const header = result.stdout.split("\n").find((line) => line.startsWith("table "));
    expect(header).toContain(tableDir);
    expect(header).toContain("fresh_context on plan");
  });

  it("exits 2 with one line when the routing table cannot be read", () => {
    const broken = join(dir, "broken-routing.toml");
    writeFileSync(broken, "[[operation\nid = ");
    // A missing path falls back to the skill's table beside the checker
    // (GRO-11), so the missing case names a skill that has none there either.
    for (const table of [{ path: "nowhere/routing.toml" }, { path: broken }, undefined]) {
      const file = bindingsReading([AFTER, "claude-after-restart"]);
      file.table = table;
      if (table?.path === "nowhere/routing.toml") file.skill = "no-such-skill";
      const result = run(file);
      expect(result.status, JSON.stringify(table)).toBe(2);
      expect(result.stderr.trim().split("\n"), JSON.stringify(table)).toHaveLength(1);
      expect(result.stderr).toMatch(/^receipt-check: .*routing table/);
    }
  });

  it("exits 2 when the routing table belongs to another skill", () => {
    const other = join(dir, "project-lead-routing.toml");
    writeFileSync(
      other,
      'skill = "project-lead"\n\n[[operation]]\nid = "review-before-merge"\nfresh_context = true\n',
    );
    const file = bindingsReading([AFTER, "claude-after-restart"]);
    file.table = { path: other };
    const result = run(file);
    expect(result.status).toBe(2);
    expect(result.stderr.trim().split("\n")).toHaveLength(1);
    expect(result.stderr).toMatch(
      /^receipt-check: the routing table .* is for project-lead, not story-worker/,
    );
  });

  it("reads the table as before when the bindings file names no skill", () => {
    const file = bindingsReading([AFTER, "claude-after-restart"]);
    delete (file as { skill?: string }).skill;
    const result = run(file);
    expect(result.status).not.toBe(2);
    expect(result.stdout).toContain("fresh_context on review, doc-review");
  });

  it("runs when invoked through a symlinked path", () => {
    const link = join(dir, "linked-receipt-check.mjs");
    symlinkSync(resolve(SCRIPT), link);
    const result = spawnSync("node", [link], { encoding: "utf8" });
    expect(result.status).toBe(2);
  });

  it("exits 2 on an unknown argument", () => {
    const result = spawnSync("node", [SCRIPT, "--bindings", "x.json", "--bogus"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
  });

  it("exits 2 with its usage when --bindings is missing", () => {
    const result = spawnSync("node", [SCRIPT], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--bindings <path> is required");
  });

  /**
   * GRO-21 — a story's pull request says, each on a line of its body, whether
   * a lesson was captured and whether its docs changed. The worker saves the
   * body to a file and passes it as `--pr-body`; the check fails a body where
   * either line is missing, malformed or repeated. It reads the file it was
   * given, never the pull request.
   */
  describe("GRO-85 · a re-hand-back's earlier check", () => {
    const PLAN_FAILED = "story-worker/plan: moved off failing: was bound-but-unused";
    // The current bindings of AFTER, which used build and never plan, with only those two operations.
    const afterOf = () => {
      const file = bindingsReading([AFTER, "claude-after-restart"]);
      file.operations = file.operations.filter((o) => o.id === "build" || o.id === "plan");
      return file;
    };
    // The earlier hand-back's check, pasted under the heading, as the new worker or the lead saves it.
    const saved = (report: string) => {
      const path = join(dir, `earlier-${Math.random().toString(36).slice(2)}.md`);
      writeFileSync(path, `# Earlier hand-back\n\n## Receipt check\n\n${report}\n## Receipt\n`);
      return path;
    };
    // The earlier check that failed on plan alone: AFTER's own, run with no --not-run.
    const earlierFailingPlan = () => {
      const report = run(afterOf());
      expect(failingLines(report.stdout)).toEqual(["story-worker/plan: bound-but-unused compound-engineering:ce-plan"]);
      return saved(report.stdout);
    };
    const operationLines = (stdout: string) => stdout.split("\n").filter((line) => /^\S+\/\S+: /.test(line));

    it("route: a failing plan declared not run at the rerun fails as moved off failing, its only failing line", () => {
      const earlier = earlierFailingPlan();
      const result = run(afterOf(), "--not-run", "story-worker/plan", "--earlier-check", earlier);
      expect(result.status).toBe(1);
      expect(failingLines(result.stdout)).toEqual([
        `${PLAN_FAILED}, now not reached (declared by caller) compound-engineering:ce-plan`,
      ]);
      expect(result.stdout).toContain(`earlier-check: ${earlier} (1 failing lines read)`);
      expect(result.stdout).toMatch(/^summary: .*, \d+ used-but-unbound, 1 moved off failing$/m);
    });

    it("P3: a failing plan rebound to its fallback fails as moved off failing", () => {
      const file = afterOf();
      Object.assign(file.operations.find((o) => o.id === "plan") as object, { how_bound: "fallback" });
      const result = run(file, "--earlier-check", earlierFailingPlan());
      expect(result.status).toBe(1);
      expect(failingLines(result.stdout)).toEqual([`${PLAN_FAILED}, now by fallback (no performer to find)`]);
    });

    it("a failing plan marked unavailable fails as moved off failing", () => {
      const file = afterOf();
      Object.assign(file.operations.find((o) => o.id === "plan") as object, { how_bound: "unavailable" });
      const result = run(file, "--earlier-check", earlierFailingPlan());
      expect(result.status).toBe(1);
      expect(failingLines(result.stdout)).toEqual([`${PLAN_FAILED}, now unavailable (no performer to find)`]);
    });

    it("a failing plan gone from the bindings fails as moved off failing", () => {
      const file = afterOf();
      file.operations = file.operations.filter((o) => o.id === "build");
      const result = run(file, "--earlier-check", earlierFailingPlan());
      expect(result.status).toBe(1);
      expect(failingLines(result.stdout)).toEqual([`${PLAN_FAILED}, now not in the bindings`]);
    });

    it("guard: a plan still failing keeps its usual line and no moved one, so it stays one failing line", () => {
      const result = run(afterOf(), "--earlier-check", earlierFailingPlan());
      expect(result.status).toBe(1);
      expect(result.stdout).not.toContain("moved off failing:");
      expect(failingLines(result.stdout)).toEqual(["story-worker/plan: bound-but-unused compound-engineering:ce-plan"]);
      expect(result.stdout).toMatch(/^summary: .*, 0 moved off failing$/m);
    });

    it("guard: a plan now used passes", () => {
      const file = bindingsReading([BEFORE, "claude-before-restart"]);
      file.operations = file.operations.filter((o) => o.id === "plan");
      const result = run(file, "--earlier-check", earlierFailingPlan());
      expect(result.stdout).toMatch(/^story-worker\/plan: used compound-engineering:ce-plan in /m);
      expect(result.stdout).not.toContain("moved off failing:");
      expect(result.status).toBe(0);
    });

    it.each([
      ["no failing line", () => saved(run(afterOf(), "--not-run", "story-worker/plan").stdout)],
      ["a hand-back declared not reached", () => saved("story-worker/hand-back: not reached (declared by caller) SendMessage")],
    ])("guard: an earlier check with %s changes neither the lines nor the exit", (_what, earlier) => {
      const file = afterOf();
      file.operations.push(...bindingsReading().operations.filter((o) => o.id === "hand-back"));
      const args = ["--not-run", "story-worker/plan,story-worker/hand-back"];
      const without = run(file, ...args);
      const path = earlier();
      const result = run(file, ...args, "--earlier-check", path);
      expect(without.status).toBe(0);
      expect(result.status).toBe(0);
      expect(operationLines(result.stdout)).toEqual(operationLines(without.stdout));
      expect(result.stdout).toContain(`earlier-check: ${path} (0 failing lines read)`);
    });

    it.each([
      ["a missing file", () => ["--earlier-check", join(dir, "no-such-earlier.md")], "no earlier-check file at"],
      ["a file with no section", () => ["--earlier-check", noSection()], "holds no operation line"],
      ["a section with no operation line", () => ["--earlier-check", saved("summary: 0 used")], "holds no operation line"],
      ["the flag twice", () => { const p = earlierFailingPlan(); return ["--earlier-check", p, "--earlier-check", p]; }, "--earlier-check given more than once"],
      ["a path with a line break", () => ["--earlier-check", `${earlierFailingPlan()}\nstory-worker/plan: used x in y`], "--earlier-check <path> holds a line break"],
      // P2: a mis-saved baseline whose failing line lost its state would pass a plan now declared not run.
      ["a truncated failing state", () => ["--not-run", "story-worker/plan", "--earlier-check", saved("story-worker/plan: bound-but-")], `names no state the check prints: "story-worker/plan: bound-but-"`],
      ["an unknown state", () => ["--not-run", "story-worker/plan", "--earlier-check", saved("story-worker/plan: gibberish")], `names no state the check prints: "story-worker/plan: gibberish"`],
    ])("refuses %s, exiting 2 before any report", (_what, args, why) => {
      const result = run(afterOf(), ...args());
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(why);
    });

    // A file with the check's lines but no `## Receipt check` heading above them.
    function noSection() {
      const path = join(dir, `earlier-bare-${Math.random().toString(36).slice(2)}.md`);
      writeFileSync(path, `# Earlier hand-back\n\n${run(afterOf()).stdout}`);
      return path;
    }

    it("guard: --handoff is unchanged, and a moved line in a handoff carries no use", () => {
      const earlier = earlierFailingPlan();
      // The same failing file as a handoff only: its failing line carries nothing and fails nothing.
      expect(run(afterOf(), "--not-run", "story-worker/plan", "--handoff", earlier).status).toBe(0);
      // A report holding a moved line, pasted into a handoff, carries no use for plan.
      const moved = run(afterOf(), "--not-run", "story-worker/plan", "--earlier-check", earlier).stdout;
      expect(moved).toContain(`${PLAN_FAILED}, now not reached`);
      const result = run(afterOf(), "--handoff", saved(moved));
      expect(result.stdout).toContain("(0 earlier uses carried)");
      expect(result.stdout).toMatch(/^story-worker\/plan: bound-but-unused /m);
    });
  });

  describe("GRO-21 · the pull request's body, given as --pr-body", () => {
    const CAPTURED = "Capture: captured docs/solutions/a-lesson.md";
    const SKIPPED = "Capture: skipped: the tests already show the lesson";
    const UPDATED = "Docs: updated README.md, docs/guide.md";
    const NONE = "Docs: none needed, because nothing a reader uses changed";
    const NOT_CHECKED = "pr-body: not checked (no --pr-body given)";
    /** The two forms each label accepts, as the report quotes them. */
    const ACCEPTS = {
      Capture: '"Capture: captured <path>" or "Capture: skipped: <reason>"',
      Docs: '"Docs: updated <paths>" or "Docs: none needed, because <why>"',
    };
    type Label = keyof typeof ACCEPTS;
    /** What a malformed line is told to write. */
    const forms = (label: Label) =>
      `write ${ACCEPTS[label]}, with one space after the colon and the value filled in`;
    /** The report's line for a body in which no line starts with `label`. */
    const missing = (body: string, label: Label) =>
      `pr-body ${body}: missing "${label}:": no line starts with it; it takes ${ACCEPTS[label]}`;

    /** A body saved to a file, as the worker saves it. */
    const bodyOf = (text: string) => {
      const path = join(dir, `body-${Math.random().toString(36).slice(2)}.md`);
      writeFileSync(path, text);
      return path;
    };
    /** Every operation used or declared not run, so only the body can fail the check. */
    const clean = (...args: string[]) => {
      const file = bindingsReading([AFTER, "claude-after-restart"]);
      file.operations = file.operations.filter((o) => o.id === "build" || o.id === "plan");
      return run(file, "--not-run", "story-worker/plan", ...args);
    };
    /** Another level skill's bindings, one with no pull request: its own table, and the same session. */
    const leadBindings = () => {
      const other = join(dir, "project-lead-routing-for-body.toml");
      const table = 'skill = "project-lead"\n\n[[operation]]\nid = "review-before-merge"\nfresh_context = true\n';
      writeFileSync(other, table);
      const file = bindingsReading([AFTER, "claude-after-restart"]);
      file.skill = "project-lead";
      file.table = { path: other, sha256: createHash("sha256").update(table).digest("hex") };
      return file;
    };
    /** The build done by hand, so the check exits 1 whatever the body holds. */
    const failing = (...args: string[]) =>
      run(bindingsReading([BY_HAND, "claude-built-by-hand"]), ...args);
    /** The report's lines about the body. */
    const bodyLines = (stdout: string) =>
      stdout.split("\n").filter((line) => line.startsWith("pr-body"));

    it.each([
      [CAPTURED, UPDATED],
      [CAPTURED, NONE],
      [SKIPPED, UPDATED],
      [SKIPPED, NONE],
    ])("exits 0 and quotes both lines for %j with %j", (capture, docs) => {
      const body = bodyOf(`${capture}\n${docs}\n`);
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toEqual([
        `pr-body ${body}: found "${capture}"`,
        `pr-body ${body}: found "${docs}"`,
      ]);
      expect(result.status).toBe(0);
    });

    it("prints its lines after the operations and the unbound skills, before the summary, Capture first", () => {
      const body = bodyOf(`${NONE}\n${SKIPPED}\n`);
      const lines = clean("--pr-body", body).stdout.trimEnd().split("\n");
      const first = lines.findIndex((line) => line.startsWith("pr-body"));
      expect(lines[first - 1]).toMatch(/^used-but-unbound: /);
      expect(lines.slice(first)).toEqual([
        `pr-body ${body}: found "${SKIPPED}"`,
        `pr-body ${body}: found "${NONE}"`,
        expect.stringMatching(/^summary: /),
      ]);
    });

    it("finds both lines among other Markdown, with CRLF endings and trailing spaces", () => {
      const text = ["## What changed", "", "The check reads the body.", "", `${SKIPPED}  `, `${NONE} \t`, "", "Fixes #1", ""];
      const body = bodyOf(text.join("\r\n"));
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toEqual([
        `pr-body ${body}: found "${SKIPPED}"`,
        `pr-body ${body}: found "${NONE}"`,
      ]);
      expect(result.status).toBe(0);
    });

    it("exits 1 on a body with no Capture line, and still finds its Docs line", () => {
      const body = bodyOf(`## What changed\n\n${NONE}\n`);
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toEqual([
        missing(body, "Capture"),
        `pr-body ${body}: found "${NONE}"`,
      ]);
      expect(result.status).toBe(1);
    });

    it("exits 1 on a body with no Docs line", () => {
      const body = bodyOf(`${CAPTURED}\n`);
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toEqual([
        `pr-body ${body}: found "${CAPTURED}"`,
        missing(body, "Docs"),
      ]);
      expect(result.status).toBe(1);
    });

    it("exits 1 on an empty body, with both lines missing", () => {
      const body = bodyOf("");
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toEqual([
        missing(body, "Capture"),
        missing(body, "Docs"),
      ]);
      expect(result.status).toBe(1);
    });

    // Each row: the line as written, and as the report quotes it, less its trailing spaces.
    it.each([
      ["Capture:", "Capture:"],
      ["Capture:    ", "Capture:"],
      ["Capture: captured", "Capture: captured"],
      ["Capture: captured   ", "Capture: captured"],
      ["Capture: skipped", "Capture: skipped"],
      ["Capture: skipped:", "Capture: skipped:"],
      ["Capture: skipped:   ", "Capture: skipped:"],
      ["Capture: yes", "Capture: yes"],
      ["Capture:captured x", "Capture:captured x"],
      ["Capture:  captured x", "Capture:  captured x"],
      ["Capture: Skipped: x", "Capture: Skipped: x"],
      ["Docs:", "Docs:"],
      ["Docs: updated", "Docs: updated"],
      ["Docs: none", "Docs: none"],
      ["Docs: none needed", "Docs: none needed"],
      ["Docs: none needed, because", "Docs: none needed, because"],
      ["Docs: not reached: the story ended early", "Docs: not reached: the story ended early"],
      // A template's placeholder, left unfilled, is not a value.
      ["Capture: captured <path>", "Capture: captured <path>"],
      ["Capture: skipped: <reason>", "Capture: skipped: <reason>"],
      [
        "Capture: captured <path> | skipped: <reason>",
        "Capture: captured <path> | skipped: <reason>",
      ],
      ["Docs: updated <paths>", "Docs: updated <paths>"],
      ["Docs: none needed, because <why>", "Docs: none needed, because <why>"],
      // So is one set off by spaces, or wrapped in backticks, quote marks, asterisks or underscores.
      ["Capture: skipped:  <reason>", "Capture: skipped:  <reason>"],
      ["Capture: captured `<path>` ", "Capture: captured `<path>`"],
      ['Docs: updated "<paths>"', 'Docs: updated "<paths>"'],
      ["Docs: none needed, because '<why>'", "Docs: none needed, because '<why>'"],
      ["Capture: skipped: **<reason>**", "Capture: skipped: **<reason>**"],
      ["Capture: captured _<path>_", "Capture: captured _<path>_"],
      // So is one behind any other run of marks that are no letter or digit, or written as an entity.
      ["Capture: skipped: \\<reason\\>", "Capture: skipped: \\<reason\\>"],
      ["Capture: captured &lt;path&gt;", "Capture: captured &lt;path&gt;"],
      ["Capture: captured `&lt;path&gt;`", "Capture: captured `&lt;path&gt;`"],
      ["Docs: updated (<paths>)", "Docs: updated (<paths>)"],
      ["Docs: updated [<paths>]", "Docs: updated [<paths>]"],
      ["Capture: skipped: \t<reason>", "Capture: skipped: \t<reason>"],
      ["Docs: none needed, because \u201C<why>\u201D", "Docs: none needed, because \u201C<why>\u201D"],
      // A receipt may say a story never reached its capture; a ready pull request's body may not.
      ["Capture: not reached: the story ended early", "Capture: not reached: the story ended early"],
    ])("exits 1 on the malformed line %j, quoting it and naming both forms", (written, quoted) => {
      const label = written.startsWith("Capture") ? "Capture" : "Docs";
      const other = label === "Capture" ? NONE : SKIPPED;
      const body = bodyOf(`${written}\n${other}\n`);
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toContain(
        `pr-body ${body}: malformed "${quoted}": ${forms(label)}`,
      );
      expect(bodyLines(result.stdout)).toContain(`pr-body ${body}: found "${other}"`);
      expect(result.status).toBe(1);
    });

    it.each([
      // A value may open with a mark, and may hold a `<` or an `&` after its first letter or digit.
      "Docs: updated ./README.md",
      "Docs: updated `README.md`",
      "Capture: skipped: a < b comparison in the tests already shows it",
      "Capture: skipped: R&D notes hold it; &lt; is how the docs write the sign",
    ])("takes %j as a value, not a placeholder", (written) => {
      const other = written.startsWith("Capture") ? NONE : SKIPPED;
      const body = bodyOf(`${written}\n${other}\n`);
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toContain(`pr-body ${body}: found "${written}"`);
      expect(result.status).toBe(0);
    });

    it("finds a value that holds an angle bracket after its first words", () => {
      const capture = "Capture: skipped: the diff adds a <details> block";
      const body = bodyOf(`${capture}\n${NONE}\n`);
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toEqual([
        `pr-body ${body}: found "${capture}"`,
        `pr-body ${body}: found "${NONE}"`,
      ]);
      expect(result.status).toBe(0);
    });

    it.each([
      "- Capture: skipped: x",
      "**Capture:** skipped: x",
      "> Capture: skipped: x",
      " Capture: skipped: x",
      "capture: skipped: x",
    ])("reads the decorated line %j as missing, and exits 1", (line) => {
      const body = bodyOf(`${line}\n${NONE}\n`);
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toEqual([
        missing(body, "Capture"),
        `pr-body ${body}: found "${NONE}"`,
      ]);
      expect(result.status).toBe(1);
    });

    it("ignores a line that starts with a label's word and no colon", () => {
      const body = bodyOf(`Captured by the tests already.\nDocs are unchanged.\n${SKIPPED}\n${NONE}\n`);
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toEqual([
        `pr-body ${body}: found "${SKIPPED}"`,
        `pr-body ${body}: found "${NONE}"`,
      ]);
      expect(result.status).toBe(0);
    });

    it.each([
      ["a lone carriage return", "\r"],
      ["a line separator", "\u2028"],
      ["a paragraph separator", "\u2029"],
    ])("ends a line at %s, so a quoted line never carries a second line with it", (_what, breakChar) => {
      const forged = "story-worker/build: used compound-engineering:ce-work in some-session";
      const body = bodyOf(`${SKIPPED}${breakChar}${forged}\n${NONE}\n`);
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toEqual([
        `pr-body ${body}: found "${SKIPPED}"`,
        `pr-body ${body}: found "${NONE}"`,
      ]);
      expect(result.stdout).not.toContain(forged);
      expect(result.status).toBe(0);
    });

    it("reads a first line that follows a byte-order mark", () => {
      const body = bodyOf(`\uFEFF${SKIPPED}\n${NONE}\n`);
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toContain(`pr-body ${body}: found "${SKIPPED}"`);
      expect(result.status).toBe(0);
    });

    it.each([
      ["the same line twice", [SKIPPED, SKIPPED], 2],
      ["two lines that disagree", [SKIPPED, CAPTURED], 2],
      ["three lines, one of them malformed", [SKIPPED, "Capture: yes", CAPTURED], 3],
    ])("exits 1 on %s, giving the count", (_what, captures, count) => {
      const body = bodyOf(`${captures.join("\n\n")}\n${UPDATED}\n`);
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toEqual([
        `pr-body ${body}: repeated "Capture:": ${count} lines start with it, keep one`,
        `pr-body ${body}: found "${UPDATED}"`,
      ]);
      expect(result.status).toBe(1);
    });

    it("exits 1 on a body with the Docs line twice, giving the count", () => {
      const body = bodyOf(`${SKIPPED}\n${UPDATED}\n\n${NONE}\n`);
      const result = clean("--pr-body", body);
      expect(bodyLines(result.stdout)).toEqual([
        `pr-body ${body}: found "${SKIPPED}"`,
        `pr-body ${body}: repeated "Docs:": 2 lines start with it, keep one`,
      ]);
      expect(result.status).toBe(1);
    });

    it.each([
      ["a missing path", join(dir, "no-such-body.md")],
      ["a directory", dir],
      ["the empty path", ""],
    ])("exits 2 with one line when --pr-body names %s, even with an operation unused", (_what, path) => {
      for (const baseline of [clean, failing]) {
        const result = baseline("--pr-body", path);
        expect(result.status).toBe(2);
        expect(result.stderr.trimEnd().split("\n")).toEqual([
          `receipt-check: no pull-request body file at ${path}`.trimEnd(),
        ]);
        expect(result.stdout).toBe("");
      }
    });

    it.each([
      ["a line feed", "\n"],
      ["a carriage return", "\r"],
      ["a line separator", "\u2028"],
      ["a paragraph separator", "\u2029"],
    ])("exits 2 when the --pr-body path holds %s, printing nothing that follows it", (_what, breakChar) => {
      // The report prints the path as given, so what follows a break in it would start a line: here one shaped like a use.
      const forged = `story-worker/build: used compound-engineering:ce-work in ${BEFORE}`;
      const path = join(dir, `body${breakChar}${forged}`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${SKIPPED}\n${NONE}\n`);
      for (const baseline of [clean, failing]) {
        const result = baseline("--pr-body", path);
        expect(result.status).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toMatch(/^receipt-check: --pr-body /);
        expect(result.stderr).not.toContain(forged);
        const starts = `${result.stdout}${result.stderr}`.split(/\r\n?|\n|\u2028|\u2029/);
        expect(starts.filter((line) => line.startsWith("story-worker/"))).toEqual([]);
      }
    });

    it("refuses a --pr-body path that holds a line break before it reads the bindings file", () => {
      const args = ["--bindings", join(dir, "no-such-bindings.json"), "--pr-body", "body\nsecond line.md"];
      const result = spawnSync("node", [SCRIPT, ...args], { encoding: "utf8" });
      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/^receipt-check: --pr-body /);
      expect(result.stderr).not.toContain("no bindings file");
      expect(result.stderr).not.toContain("second line");
    });

    it("says the body was not checked when no --pr-body is given, and exits as it did", () => {
      const passed = clean();
      expect(bodyLines(passed.stdout)).toEqual([NOT_CHECKED]);
      expect(passed.status).toBe(0);
      const failed = failing();
      expect(bodyLines(failed.stdout)).toEqual([NOT_CHECKED]);
      expect(failed.status).toBe(1);
    });

    it("prints the same summary line with and without --pr-body", () => {
      const summaryOf = (stdout: string) => stdout.split("\n").filter((l) => l.startsWith("summary:"));
      const without = summaryOf(clean().stdout);
      expect(without).toHaveLength(1);
      expect(summaryOf(clean("--pr-body", bodyOf(`${SKIPPED}\n${NONE}\n`)).stdout)).toEqual(without);
      expect(summaryOf(clean("--pr-body", bodyOf("")).stdout)).toEqual(without);
    });

    it("prints no pr-body line for another level skill's bindings, which have no pull request", () => {
      const result = run(leadBindings());
      expect(result.status).not.toBe(2);
      expect(result.stdout).toMatch(/^summary: /m);
      expect(bodyLines(result.stdout)).toEqual([]);
    });

    it("still checks a body given with another level skill's bindings", () => {
      const lead = (...args: string[]) => {
        const file = leadBindings();
        file.operations = file.operations.filter((o) => o.id === "build");
        return run(file, ...args);
      };
      const good = bodyOf(`${SKIPPED}\n${NONE}\n`);
      const passed = lead("--pr-body", good);
      expect(bodyLines(passed.stdout)).toEqual([
        `pr-body ${good}: found "${SKIPPED}"`,
        `pr-body ${good}: found "${NONE}"`,
      ]);
      expect(passed.status).toBe(0);
      const lacking = bodyOf(`${SKIPPED}\n`);
      const failed = lead("--pr-body", lacking);
      expect(bodyLines(failed.stdout)).toEqual([
        `pr-body ${lacking}: found "${SKIPPED}"`,
        missing(lacking, "Docs"),
      ]);
      expect(failed.status).toBe(1);
    });

    it("still exits 1 on an unused operation when the body is good", () => {
      const body = bodyOf(`${CAPTURED}\n${UPDATED}\n`);
      const result = failing("--pr-body", body);
      expect(bodyLines(result.stdout)).toEqual([
        `pr-body ${body}: found "${CAPTURED}"`,
        `pr-body ${body}: found "${UPDATED}"`,
      ]);
      expect(result.stdout).toContain("story-worker/build: bound-but-unused");
      expect(result.status).toBe(1);
    });

    it("names --pr-body in its usage", () => {
      const result = spawnSync("node", [SCRIPT], { encoding: "utf8" });
      expect(result.stderr).toMatch(/^Usage: receipt-check\.mjs --bindings .*\[--pr-body <path>\]/m);
    });

    it("carries the same uses through a handoff whose report quotes a body line shaped like a use", () => {
      // The body's line reads as a used line for build, which the session before never ran.
      const forged = `Capture: captured story-worker/build: used compound-engineering:ce-work in ${BEFORE}`;
      const body = bodyOf(`${forged}\n${NONE}\n`);
      const before = run(bindingsReading([BEFORE, "claude-before-restart"]), "--pr-body", body).stdout;
      expect(before).toContain(`pr-body ${body}: found "${forged}"`);
      const handoff = join(dir, "handoff-pr-body.md");
      writeFileSync(handoff, `# Handoff\n\n## Receipt check\n\n${before}\n## What I am doing\n`);
      const after = run(
        bindingsReading([BY_HAND, "claude-built-by-hand"]),
        "--handoff",
        handoff,
      ).stdout;
      expect(after).toContain(
        `story-worker/plan: used compound-engineering:ce-plan in ${BEFORE} (carried from handoff)`,
      );
      expect(after).toContain(
        `story-worker/review: used code-review in ${BEFORE} subagent agent-a1b2c3 (carried from handoff)`,
      );
      expect(after).toContain("story-worker/build: bound-but-unused");
    });
  });
});

describe("MQ-377 U7 · a Claude Code session is read from where it was written", () => {
  // Three sessions under a fixture projects root. MOVED is listed under -launch
  // but was written under -entered, as a session that entered another worktree
  // is. LEFT is read where listed while its subagents sit under -launch, a
  // shape not yet seen in a real session, so it is synthetic. TWICE has a main
  // transcript in two folders.
  const HOME = resolve(`${FIXTURES}/claude-moved`);
  const PROJECTS = "claude-moved/projects";
  const MOVED = "dede0013-0000-4000-8000-000000000013";
  const LEFT = "dede0014-0000-4000-8000-000000000014";
  const TWICE = "dede0015-0000-4000-8000-000000000015";
  beforeEach(() => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", HOME);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const reviewing = (sessionId: string, folder: string, skill: string) =>
    rebound(
      bindingsReading([sessionId, `${PROJECTS}/${folder}`]),
      "story-worker/review",
      "skill",
      skill,
    );

  it("reads a session missing where listed from the one folder that holds it", () => {
    const result = checkReceipts({ bindings: reviewing(MOVED, "-launch", "moved-review") });
    expect(result.transcripts[0]).toMatchObject({
      session_id: MOVED,
      status: "read",
      path: `${FIXTURES}/${PROJECTS}/-entered/${MOVED}.jsonl`,
      listed: `${FIXTURES}/${PROJECTS}/-launch/${MOVED}.jsonl`,
      subagents: 1,
    });
    expect(stateOf(result, "story-worker/review")).toBe("used");
  });

  it("reads subagents another project folder holds for the same session", () => {
    const result = checkReceipts({ bindings: reviewing(LEFT, "-entered", "left-review") });
    expect(result.transcripts[0]).toMatchObject({ status: "read", subagents: 1 });
    expect(result.transcripts[0]).not.toHaveProperty("listed");
    expect(stateOf(result, "story-worker/review")).toBe("used");
  });

  it("reads none and reports missing when two folders hold the main transcript", () => {
    const result = checkReceipts({ bindings: reviewing(TWICE, "-gone", "twice-review") });
    expect(result.transcripts[0]).toMatchObject({ session_id: TWICE, status: "missing" });
  });

  it("reads a transcript present where listed, even when another folder holds a copy", () => {
    const result = checkReceipts({ bindings: reviewing(TWICE, "-first", "twice-review") });
    expect(result.transcripts[0]).toMatchObject({
      status: "read",
      path: `${FIXTURES}/${PROJECTS}/-first/${TWICE}.jsonl`,
    });
    expect(result.transcripts[0]).not.toHaveProperty("listed");
  });

  it("does not search for a session listed outside Claude Code's projects root", () => {
    const result = checkReceipts({ bindings: bindingsReading([MOVED, "claude-moved"]) });
    expect(result.transcripts[0]).toMatchObject({ status: "missing", subagents: 0 });
  });

  it("does not search a projects-shaped path when the projects root is elsewhere", () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(HOME, "elsewhere"));
    const result = checkReceipts({ bindings: reviewing(MOVED, "-launch", "moved-review") });
    expect(result.transcripts[0]).toMatchObject({ status: "missing", subagents: 0 });
  });

  it("prints where a relocated session was read and where it was listed", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-check-moved-"));
    const path = join(dir, "bindings.json");
    writeFileSync(path, JSON.stringify(reviewing(MOVED, "-launch", "moved-review")));
    const env = { ...process.env, CLAUDE_CONFIG_DIR: HOME };
    const result = spawnSync("node", [SCRIPT, "--bindings", path], { encoding: "utf8", env });
    rmSync(dir, { recursive: true });
    expect(result.stdout).toContain(
      `transcript ${MOVED}: read ${FIXTURES}/${PROJECTS}/-entered/${MOVED}.jsonl ` +
        `(1 subagent files; listed at ${FIXTURES}/${PROJECTS}/-launch/${MOVED}.jsonl)`,
    );
  });
});
