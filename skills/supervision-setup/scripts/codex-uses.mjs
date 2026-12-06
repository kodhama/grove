/**
 * MQ-377 — read what a Codex rollout shows was used, whether each call ran,
 * and which child threads it started.
 *
 * In plain words: a Codex rollout is one JSON record per line. A call is a
 * `function_call` or `custom_tool_call` record, answered later by an output
 * record with the same `call_id`. Some calls also leave a record of their own:
 * a command (`CommandExecution`), an MCP call (`McpToolCall`), a patch
 * (`FileChange`) or a child thread's activity (`SubAgentActivity`). This file
 * turns those records into uses, each tagged with whether its call ran:
 *
 *   { kind: "tool", name: "mcp__codex_apps__linear_save_comment", outcome: "failed" }
 *
 * - a skill: a command whose `parsed_cmd` reads `<skill>/SKILL.md`, carrying
 *   that file, resolved through links, as `file`;
 * - a cli or a skill-script: what a command's shell line runs (`shell-uses.mjs`);
 * - a tool: a call by name, a namespaced one as `<namespace>.<name>`
 *   (`collaboration.spawn_agent`); an MCP call as `mcp__<server>__<tool>`;
 *   and a patch as `apply_patch`.
 *
 * Whether it ran:
 * - a command `ran` when its status is `completed` and its output does not
 *   start with zsh's own error, or `failed` with an exit code other
 *   than 126 or 127 (it ran and exited non-zero) and no line of its output
 *   starting with that error (a parse error: `zsh:1: parse error`, `zsh:1:
 *   unmatched "`, `zsh:2: closing brace expected`, `zsh:3: condition
 *   expected`; or `zsh:1: unknown condition`, a runtime error that stops the
 *   rest of its list; or any of the five after a bare `zsh:`: zsh did not
 *   run the line, or not all of it;
 *   Codex writes it to `stdout`, leaving `stderr` empty); else `failed`. A
 *   `completed` command can start with the error: its line exits 0 when the
 *   part zsh could not parse, or an `unknown condition`, sits in an early
 *   stage of a pipeline.
 *   A SKILL.md read in it `ran` only when its status is `completed` and its
 *   output does not start with that error: the read shows the skill was
 *   loaded, not that a command ran, so it fails closed;
 * - an MCP call or a patch `ran` when its status is `completed`; any other
 *   status, such as a refused post's `failed`, is `failed`;
 * - a `collaboration.spawn_agent` call `ran` when a `started` activity carries
 *   its `call_id`, and `failed` when its output came back without one;
 * - any other call `ran` once its output came back, unless that output starts
 *   "aborted" (`aborted by user after 60.5s`), when it `failed`. An output is
 *   a string or a list of `input_text` blocks;
 * - a call with no output yet is `pending`.
 *
 * Its limits. A code-mode script's text gives no credit: in code mode every
 * call record is named `exec`, which reads as a use of `exec`, and a tool the
 * script calls counts only from that tool's own record (a command, an MCP
 * call or a patch). So a tool with no record of its own, such as
 * `write_stdin`, cannot be credited from a script. A call refused at an
 * approval prompt still writes its output, so the last kind of call above
 * reads `ran`. And every command a shell line runs shares that line's outcome:
 * in `cd x && <cli> …` a failed `cd` still credits the CLI, and a line whose
 * last command could not run (exit 127) reads `failed` for every command in it.
 * Only the first line of a `completed` command's output is read, which cuts
 * both ways: one that starts with zsh's own error reads `failed` for the
 * stages that did run too, and one that shows the error only on a later line
 * keeps the credit of the commands the error stopped. A `failed` command
 * that shows `unknown condition` reads `failed` for the commands that ran
 * before it too.
 *
 * Child threads: only a `started` activity names one; an `interacted` one
 * can name the parent. Its rollout sits in `sessions/`, in whatever date
 * folder it started in, or in the flat `archived_sessions/` beside it once
 * archived. A started child found in neither is reported missing.
 *
 * Plan: docs/plans/2026-10-04-0734-feat-receipt-check-credits-calls-that-ran-plan.md,
 * KTD1, KTD2, KTD7 and U2.
 */
import { globSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SHELL_COULD_NOT_RUN, SHELL_OWN_ERROR, shellUses } from "./shell-uses.mjs";

/** zsh's own error as the first thing a command's output holds. */
const OWN_ERROR_FIRST = new RegExp(SHELL_OWN_ERROR.codex.source);
/** The tool that starts a child thread; a `started` activity, not its output, shows it ran. */
const SPAWN = "collaboration.spawn_agent";
/** A call record's type, as against its output record (`function_call_output`). */
const CALL = /function_call$|custom_tool_call$/;
/** An output record's type. */
const OUTPUT = /_call_output$/;
/** A rollout's file name less `.jsonl`; group 1 is its thread id, a uuid. */
export const ROLLOUT_NAME = /^rollout-.*-(\w{8}-\w{4}-\w{4}-\w{4}-\w{12})$/;

/** The item a Codex `item_completed` record carries, or null. */
export function codexItem(record) {
  return record?.payload?.type === "item_completed" ? record.payload.item : null;
}

/** The shell line a Codex command ran: `["/bin/zsh", "-lc", "<line>"]` gives the line. */
export function codexShellLine(command) {
  if (!Array.isArray(command)) return typeof command === "string" ? command : "";
  return ["-c", "-lc"].includes(command[1]) ? String(command[2] ?? "") : command.join(" ");
}

/**
 * What a command printed, as its item holds it: `stdout`, then `stderr`. An
 * empty one is left out, so the newline that joins them never comes first
 * and an error held in `stderr` alone starts the text.
 */
export function commandOutput(item) {
  return [item.stdout, item.stderr].filter((text) => typeof text === "string" && text !== "").join("\n");
}

/** Whether a command's output starts with zsh's own error. */
function startsWithOwnError(item) {
  return OWN_ERROR_FIRST.test(commandOutput(item));
}

/** A command's working folder: its `cwd`, a `file://` URL or a plain path; null when it has none. */
export function commandCwd(item) {
  const cwd = item?.cwd;
  if (typeof cwd !== "string" || cwd === "") return null;
  try {
    return cwd.startsWith("file:") ? fileURLToPath(cwd) : cwd;
  } catch {
    return null;
  }
}

/**
 * A path a command names, resolved against its working folder and then
 * through symbolic links where it exists, in the case the filesystem stores
 * it (`realpathSync.native`), so a name typed in another case on a
 * case-insensitive volume gives the same path; null when it is relative and
 * the command has no working folder. A path that does not exist, such as a
 * new file, resolves as its nearest existing folder does, with the rest
 * appended, so a new file under a linked folder resolves through the link.
 */
export function resolvedFile(path, cwd) {
  if (!isAbsolute(path) && cwd === null) return null;
  const resolved = resolve(cwd ?? "/", path);
  for (let above = resolved; ; above = dirname(above)) {
    try {
      return join(realpathSync.native(above), relative(above, resolved));
    } catch {
      if (above === dirname(above)) return resolved;
    }
  }
}

/**
 * What one Codex command execution shows was used. A SKILL.md read carries
 * its own outcome: it shows the skill was loaded only when the command
 * completed and its output does not start with zsh's own error (zsh
 * did not run the line, or not all of it, though it exited 0), so that
 * output and any other status read `failed`.
 */
export function commandUses(item) {
  const outcome = item.status === "completed" && !startsWithOwnError(item) ? "ran" : "failed";
  const reads = (Array.isArray(item.parsed_cmd) ? item.parsed_cmd : [])
    .filter((part) => part?.type === "read" && /\/SKILL\.md$/.test(part.path ?? ""))
    .map((part) => ({ kind: "skill", name: basename(dirname(part.path)), outcome, file: resolvedFile(part.path, commandCwd(item)) }));
  return [...reads, ...shellUses(codexShellLine(item.command))];
}

/**
 * What one Codex MCP call shows was used, under the id setup records for an
 * MCP tool: server `codex_apps` and tool `linear.save_comment` give
 * `mcp__codex_apps__linear_save_comment`.
 */
function mcpUses(item) {
  if (typeof item.server !== "string" || typeof item.tool !== "string") return [];
  return [{ kind: "tool", name: `mcp__${item.server}__${item.tool.replaceAll(".", "_")}` }];
}

/** What one item a call left shows was used: a command, an MCP call or a patch. */
function itemUses(item) {
  switch (item?.type) {
    case "CommandExecution":
      return commandUses(item);
    case "McpToolCall":
      return mcpUses(item);
    case "FileChange":
      return [{ kind: "tool", name: "apply_patch" }];
    default:
      return [];
  }
}

/**
 * Whether an item's call ran, from its own status and, for a command, its exit
 * code and whether its output shows zsh's own error: on
 * any line of a `failed` command, and as the first line of a `completed` one,
 * where an error on a later line mostly follows the output of commands that ran.
 */
function itemOutcome(item) {
  const command = item.type === "CommandExecution";
  if (item.status === "completed") return command && startsWithOwnError(item) ? "failed" : "ran";
  const exit = command && item.status === "failed" ? item.exit_code : null;
  const output = commandOutput(item);
  const ran =
    Number.isInteger(exit) && !SHELL_COULD_NOT_RUN.has(exit) && !SHELL_OWN_ERROR.codex.test(output);
  return ran ? "ran" : "failed";
}

/** An output's text: a string, or a list of `input_text` blocks. */
function outputText(output) {
  if (typeof output === "string") return output;
  if (!Array.isArray(output)) return "";
  return output.map((block) => (typeof block?.text === "string" ? block.text : "")).join("");
}

/**
 * What answered each call in a rollout, by `call_id`: the text of its output
 * record, and whether a `started` activity answered it (a spawn).
 */
function answers(recorded) {
  const outputs = new Map();
  const started = new Set();
  for (const record of recorded) {
    const payload = record?.type === "response_item" ? record.payload : null;
    if (OUTPUT.test(payload?.type ?? "")) outputs.set(payload.call_id, outputText(payload.output));
    const item = codexItem(record);
    if (item?.type === "SubAgentActivity" && item.kind === "started") started.add(item.id);
  }
  return { outputs, started };
}

/** Whether a function or custom tool call ran, from what answered it. */
function callOutcome(name, callId, answered) {
  if (name === SPAWN && answered.started.has(callId)) return "ran";
  const output = answered.outputs.get(callId);
  if (output === undefined) return "pending";
  if (name === SPAWN) return "failed";
  return output.startsWith("aborted") ? "failed" : "ran";
}

/** A record's top-level `timestamp`, which Claude Code and Codex both write, or null. */
export function timeOf(record) {
  return typeof record?.timestamp === "string" ? record.timestamp : null;
}

/**
 * What one Codex rollout record shows was used, each use tagged with whether
 * it ran (its item's outcome, unless the use carries its own: a SKILL.md
 * read) and when (`at`, the record's time).
 */
function recordUses(record, answered) {
  const at = timeOf(record);
  const payload = record?.type === "response_item" ? record.payload : null;
  if (CALL.test(payload?.type ?? "")) {
    const name = payload.namespace ? `${payload.namespace}.${payload.name}` : payload.name;
    return [{ kind: "tool", name, outcome: callOutcome(name, payload.call_id, answered), at }];
  }
  const item = codexItem(record);
  const uses = itemUses(item);
  if (uses.length === 0) return uses;
  const outcome = itemOutcome(item);
  return uses.map((use) => ({ outcome, ...use, at }));
}

/** Every use one Codex rollout's records show, in order, each tagged with whether it ran and when (`at`). */
export function codexUses(recorded) {
  const answered = answers(recorded);
  return recorded.flatMap((record) => recordUses(record, answered));
}

/** Where a rollout's Codex home keeps rollouts: `sessions/` by date, and `archived_sessions/` flat. */
function rolloutFolders(path) {
  const folder = dirname(path);
  if (basename(folder) === "archived_sessions") {
    return { sessions: join(dirname(folder), "sessions"), archived: folder };
  }
  const sessions = dirname(dirname(dirname(folder)));
  return { sessions, archived: join(dirname(sessions), "archived_sessions") };
}

/** The thread id a started child's activity names, or none. */
function startedThread(record) {
  const item = codexItem(record);
  if (item?.type !== "SubAgentActivity" || item.kind !== "started") return [];
  return item.agent_thread_id ? [item.agent_thread_id] : [];
}

/** Each rollout `pattern` finds under `folder`, by its thread id; the first one found wins. */
function rolloutsById(folder, pattern) {
  const byId = new Map();
  for (const file of globSync(pattern, { cwd: folder })) {
    const id = ROLLOUT_NAME.exec(basename(file, ".jsonl"))?.[1];
    if (id && !byId.has(id)) byId.set(id, join(folder, file));
  }
  return byId;
}

/**
 * The child threads a rollout's `started` activities name: the rollout of
 * each one found, and the thread id and the place looked of each one not.
 * `sessions/` is searched first, and `archived_sessions/` only for the rest.
 */
export function codexChildren(path, recorded) {
  const ids = [...new Set(recorded.flatMap(startedThread))];
  if (ids.length === 0) return { found: [], missing: [] };
  const { sessions, archived } = rolloutFolders(path);
  const active = rolloutsById(sessions, "*/*/*/rollout-*.jsonl");
  const rest = ids.filter((id) => !active.has(id));
  const archivedById = rest.length > 0 ? rolloutsById(archived, "rollout-*.jsonl") : new Map();
  const found = [];
  const missing = [];
  for (const id of ids) {
    const rollout = active.get(id) ?? archivedById.get(id);
    if (rollout) found.push(rollout);
    else missing.push({ id, path: join(sessions, "*", "*", "*", `rollout-*-${id}.jsonl`) });
  }
  return { found, missing };
}
