/**
 * KOD-44 — read what each review read: for every review performer call a
 * set of transcripts holds, the read record before it (KTD3).
 *
 * In plain words: a reviewer runs the fixed read command,
 * `review-read.mjs --checkout <dir> --from <commit>`, which prints
 * `head <sha>`, `status <n>` and `base <sha>`, and then calls the review
 * performer, naming that base. This file walks the listed sessions'
 * transcripts, the subagent transcripts beside them and the Codex child
 * rollouts they started, as `transcript-uses.mjs` does, plus any Codex
 * rollout the caller names by path. For each review call it returns one
 * record:
 *
 *   { thread: "<resolved transcript path>",
 *     place: "<session id> subagent agent-a1", session: "<session id>",
 *     context: "fresh subagent", fresh: true, model: "claude-opus-5-5",
 *     at: "2026-11-08T10:01:00.000Z", skill: "compound-engineering:ce-code-review",
 *     args: "base:<sha>", outcome: "ran",
 *     head: "<sha>", clean: true, base: "<sha>", baseNamed: true,
 *     read: { script: "<path>/review-read.mjs", checkout: "<dir>", from: "<commit>" },
 *     rollout: false }
 *
 * The read record is the last triple before the review call in the same
 * transcript file, by the order their results land in it; another file's
 * triple never counts, so a reviewer's record is its own. With none before
 * it, `head`, `clean`, `base`, `baseNamed` and `read` are null.
 * A fork starts with no triple and returns no copied review calls. Claude's
 * own records follow the replayed `Agent` call named by its sidecar's
 * `toolUseId`; a fork sidecar with no `toolUseId`, or one no replayed `Agent`
 * call matches, gives no records. A Codex fork keeps only records at or
 * above its first `session_meta.payload.subagent_history_start_ordinal`. A missing or invalid
 * start ordinal, or a record with no valid ordinal, gives no fork records.
 *
 * What counts as the read command, and as its output:
 * - the call's whole command line, trimmed, is one invocation: `node`, or an
 *   absolute path ending in `/node`, or neither; then a path, quoted or not,
 *   whose file name is `review-read.mjs`; then exactly `--checkout <dir>`
 *   and `--from <commit>`, once each, in either order, each value quoted or
 *   not. A line holding any of
 *   `;`, `&`, `|`, `<`, `>`, `(`, `)`, a backtick, `$`, a backslash or a line
 *   break is not it: chaining, a pipe, a redirection, a subshell or any
 *   substitution or expansion could change or fake what it prints. A `~`
 *   or a glob character (`*`, `?`, `[`, `{`) is let through, so a value is
 *   kept as typed, not as the shell expanded it. A hand-typed `printf` of
 *   the same three lines is another command, and is not it either;
 * - the script is recognised by its file name alone, since the install folder
 *   varies: any script so named is accepted here, wherever it sits and
 *   whatever it does. So the record carries the path as typed, with the
 *   `--checkout` and `--from` values, as `read: { script, checkout, from }`
 *   (unquoted; null with no triple), and the gate can require the installed
 *   one;
 * - on Claude Code, a `Bash` call whose result is not an error
 *   (`is_error: true`, which a non-zero exit sets) and whose outcome is `ran`
 *   (`claudeOutcome`); on Codex, a `CommandExecution` whose shell line is
 *   the command and whose status is `completed`, its text `stdout` then
 *   `stderr` (`commandOutput`);
 * - its values come only from the result's labelled lines,
 *   `head <40 hex>`, `status <digits>` and `base <40 hex>`, each exactly
 *   once. A result that lacks one, or repeats one, gives no triple. A failed
 *   read gives none and leaves the last good one standing.
 *
 * A review call:
 * - on Claude Code, a `Skill` call: its `skill` name and its `args` string
 *   (null when it has none); `model` is the `message.model` of the assistant
 *   record holding it, or null; `outcome` is the call's own (`claudeOutcome`);
 * - on Codex, a skill use as `codex-uses.mjs` reads one: a command that
 *   reads `<skill>/SKILL.md`, with that read's outcome. A Codex skill takes
 *   no arguments, so `args` is null and `baseNamed` false; `model` is null,
 *   since its rollout's turn records are not read here. It carries the file
 *   read as `skillFile` and whether its thread may have written it by
 *   then as `skillWritten` (F11);
 * - with `skills` given, only calls whose name after its last `:` matches
 *   one of theirs after its last `:`; with none, every skill call.
 *
 * `clean` is `status` 0. `baseNamed` says whether the call's `args` name the
 * recorded base and no other commit id. A hex token is 7
 * or more hex characters, in any case, bounded by non-word characters. The
 * args must hold at least one, and the base must start with every one: the
 * full sha or a prefix of it, once or more. Any other hex token, a decoy or
 * a second commit, makes it false, since the reviewer may have diffed from
 * that one. A ref such as `origin/main` or `HEAD~2` is not a hex token, so
 * it is not seen: args that name the base and a ref still read true.
 *
 * Context is `transcript-uses.mjs`'s: the main session is never fresh, a
 * Claude Code subagent is fresh only from its sidecar, and a Codex child
 * rollout only when its first `session_meta` names no `forked_from_id`, or
 * when it does and the thread that started it is fresh.
 *
 * A rollout the caller names directly has no known starter, and no
 * `forked_from_id` alone does not make it fresh: an interactive session
 * names none either. It is fresh only as one `codex exec` run: its first
 * record is a `session_meta` whose `source` is the string `exec` (an
 * interactive one shows `vscode` or `cli`, a Codex subagent an object),
 * naming no `forked_from_id`, and the rollout holds exactly one `event_msg`
 * of type `task_started`. `codex exec resume` appends to the same file,
 * keeping its one `session_meta` and adding a `task_started`, so a second
 * one means the run went on with old context. Otherwise it is not fresh: no
 * `session_meta` reads `subagent with no session_meta` and a
 * `forked_from_id` reads `fork`, as for a child, and anything else reads
 * `named rollout not a single exec run`. Its place and session are its
 * thread id. A caller-named rollout reached through a listed transcript,
 * as its root or as a child, is skipped, keeping its listed context; one
 * that another caller-named rollout reaches as a child is read only in that
 * one's walk, keeping the context it has there, in whatever order the caller
 * names them; and one named twice is read once. So which records come back
 * does not depend on the order of `rollouts`. Records are de-duplicated by
 * resolved thread path, time, skill and args, then ordered by `Date.parse(at)`.
 * When duplicates disagree, the not-fresh one survives (fail closed), so two
 * named rollouts that reach each other give the same record in either order.
 * Equal times keep traversal order. Missing or unparseable times remain
 * visible after timed records, for the coverage check to reject as
 * `no time recorded`. A `tool_result` counts only in a `user` record.
 * Paths are compared resolved, through symbolic links.
 *
 * A listed transcript that is not found, a caller-named rollout that does
 * not exist, and a Codex child that was started but whose rollout is not
 * found are returned in `missing`, never skipped. The caller turns any
 * entry there into exit 2: a review it cannot read is not a review it can
 * judge.
 *
 * Plan: docs/plans/2026-11-08-kod-44-merge-gate-plan.md, U1 and KTD3;
 * docs/plans/2026-11-19-kod-44-u4b-s4-plan.md, KTD6 (the rollout tag).
 */
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, posix, resolve } from "node:path";
import { codexChildren, codexItem, codexShellLine, commandCwd, commandOutput, commandUses, resolvedFile, ROLLOUT_NAME, timeOf } from "./codex-uses.mjs";
import { INTERPRETERS, shellCommands } from "./shell-uses.mjs";
import {
  childName,
  claudeContext,
  claudeOutcome,
  claudeResults,
  claudeSidecar,
  claudeSubagents,
  claudeToolCalls,
  codexContext,
  FRESH,
  locate,
  MAIN,
  records,
  resultText,
  subagentPlace,
} from "./transcript-uses.mjs";

/** The read command's file name, matched whatever folder it is installed in. */
const READ_SCRIPT = "review-read.mjs";
/** Anything that chains, pipes, redirects, groups or substitutes in a shell line. */
const NOT_ONE_COMMAND = /[;&|<>()`$\\\n\r]/;
/** The flags the read command takes, each once. */
const READ_FLAGS = ["--checkout", "--from"];
/** A full commit id, as the read command prints it. */
const SHA = "[0-9a-f]{40}";
const LABELS = {
  head: new RegExp(`^head (${SHA})$`),
  status: /^status (\d+)$/,
  base: new RegExp(`^base (${SHA})$`),
};
/** The context of a caller-named rollout that is not one `codex exec` run with a `session_meta`. */
const NOT_ONE_EXEC = "named rollout not a single exec run";
/** A rollout line that may record a turn's start; `records` drops such lines, so they are read apart. */
const TASK_STARTED = /"task_started"/;
/** A hex token in a review's arguments that may name a commit. */
const HEX_TOKEN = /\b[0-9a-f]{7,}\b/gi;

/**
 * A shell line's words, unquoted: blanks separate them, and single or double
 * quotes hold blanks. Null when a quote is not closed. Only called on a line
 * with no `$`, backtick or backslash, so double quotes are literal too.
 */
function words(line) {
  const found = [];
  let word = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === " " || char === "\t") {
      if (word !== null) found.push(word);
      word = null;
    } else if (char === "'" || char === '"') {
      const end = line.indexOf(char, i + 1);
      if (end === -1) return null;
      word = (word ?? "") + line.slice(i + 1, end);
      i = end;
    } else {
      word = (word ?? "") + char;
    }
  }
  if (word !== null) found.push(word);
  return found;
}

/** Whether a word names the node binary: `node`, or an absolute path ending in `/node`. */
function isNode(word) {
  return word === "node" || (word.startsWith("/") && word.endsWith("/node"));
}

/**
 * The read command's arguments when a whole shell line is that command, alone
 * and in its fixed form: `{ script, checkout, from }`, each unquoted; else null.
 */
export function readCommandArgs(line) {
  if (typeof line !== "string") return null;
  const trimmed = line.trim();
  if (trimmed === "" || NOT_ONE_COMMAND.test(trimmed)) return null;
  const all = words(trimmed);
  if (!all) return null;
  const start = isNode(all[0]) ? 1 : 0;
  const script = all[start];
  if (typeof script !== "string" || script.split("/").pop() !== READ_SCRIPT) return null;
  const flags = all.slice(start + 1);
  if (flags.length !== READ_FLAGS.length * 2) return null;
  const values = new Map();
  for (let i = 0; i < flags.length; i += 2) {
    const [flag, value] = [flags[i], flags[i + 1]];
    if (!READ_FLAGS.includes(flag) || values.has(flag) || !value) return null;
    values.set(flag, value);
  }
  return { script, checkout: values.get("--checkout"), from: values.get("--from") };
}

/** Whether a whole shell line is the read command, alone and in its fixed form. */
export function isReadCommand(line) {
  return readCommandArgs(line) !== null;
}

/** The triple a read command's output gives, from its labelled lines, each exactly once; else null. */
export function readTriple(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const values = {};
  for (const [label, pattern] of Object.entries(LABELS)) {
    const hits = lines.flatMap((line) => pattern.exec(line)?.slice(1, 2) ?? []);
    if (hits.length !== 1) return null;
    values[label] = hits[0];
  }
  return { head: values.head, status: Number(values.status), base: values.base };
}

/**
 * Whether a review's arguments name a base and no other commit: they hold at
 * least one word-bounded hex token of at least seven characters, and the base starts
 * with every such token. Null with no base.
 */
export function namesBase(args, base) {
  if (typeof base !== "string") return null;
  if (typeof args !== "string") return false;
  const tokens = args.match(HEX_TOKEN) ?? [];
  return tokens.length > 0 && tokens.every((token) => base.startsWith(token.toLowerCase()));
}

/** A skill's name after its plugin prefix: `compound-engineering:ce-code-review` gives `ce-code-review`. */
function unqualified(name) {
  return name.slice(name.lastIndexOf(":") + 1);
}

/** One review call's record, carrying the triple before it and the read command that gave it, or none. */
function reviewRecord(call, triple) {
  return {
    ...call,
    head: triple?.head ?? null,
    clean: triple ? triple.status === 0 : null,
    base: triple?.base ?? null,
    baseNamed: namesBase(call.args, triple?.base ?? null),
    read: triple?.read ?? null,
  };
}

/** Only a thread's own records: copied fork history supplies neither calls nor reads. */
function ownRecords({ recorded, first }, sidecar = null) {
  if (sidecar?.isFork === true || sidecar?.agentType === "fork") {
    if (typeof sidecar.toolUseId !== "string") return [];
    const point = recorded.findIndex((record) => claudeToolCalls(record)
      .some((call) => call.name === "Agent" && call.id === sidecar.toolUseId));
    return point < 0 ? [] : recorded.slice(point + 1);
  }
  if (first?.type !== "session_meta" || first.payload?.forked_from_id == null) return recorded;
  const start = first.payload.subagent_history_start_ordinal;
  if (!Number.isInteger(start) || start < 0 || recorded.some((record) => !Number.isInteger(record.ordinal) || record.ordinal < 0)) return [];
  return recorded.filter((record) => record.ordinal >= start);
}

/**
 * Commands that only read, when no word of theirs redirects (F11). `cd`,
 * `pushd`, `chdir` and `popd` are not on it: zsh can evaluate a `cd` operand, as in
 * `cd ${(e)x}`, so a move's own words still void as any other command's do,
 * and `shellBases` tracks where a move goes for the commands after it.
 */
const READ_ONLY = new Set(["cat", "head", "tail", "grep", "wc", "ls"]);
/** The only redirects a read-only command may carry, each as one whole word. */
const QUIET = new Set(["2>/dev/null", "2>&1"]);
/** A command's words with its `QUIET` redirects left out. */
const withoutQuiet = (words) => words.filter((word) => !QUIET.has(word));
/** Commands that move the shell to their one operand. */
const MOVES = new Set(["cd", "pushd", "chdir"]);
/** Whether a word names a move, as a path to it does too. */
const isMove = (word) => MOVES.has(basename(word));
/** Whether a word names `eval`, as a path to it does too. */
const isEval = (word) => basename(word) === "eval";
/** The most bases a line's moves may hold before the gate stops resolving them and fails closed. */
const MAX_BASES = 64;
/** A `sed` script that only prints line ranges. */
const SED_PRINTS = /^[0-9,$p;]+$/;
/** A shell word the shell would expand, so the path it names is unknown. */
const EXPANDS = /^~|[$`*?[{]/;
/** Shells whose `-c` code is read as a line of its own. */
const SHELLS = new Set(["bash", "sh", "zsh"]);
/** How many shells deep `-c` code is read before the gate stops and fails closed. */
const MAX_DEPTH = 3;
/** A patch's file lines: the paths it adds, updates, deletes or moves to. */
const PATCH_FILE = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;

/** Whether `sed` with these words only prints line ranges: `-n`, no other flag than `-E`, `-r` or `-e`, and print-only scripts. */
function sedPrints(words) {
  const scripts = [];
  const plain = [];
  let quiet = false;
  for (let i = 0; i < words.length; i += 1) {
    if (words[i] === "-n") quiet = true;
    else if (words[i] === "-e") scripts.push(words[++i] ?? "");
    else if (words[i].startsWith("-") && words[i] !== "-E" && words[i] !== "-r") return false;
    else if (!words[i].startsWith("-")) plain.push(words[i]);
  }
  const used = scripts.length > 0 ? scripts : plain.slice(0, 1);
  return quiet && used.length > 0 && used.every((script) => SED_PRINTS.test(script));
}

/**
 * Whether a command only reads: on the allowlist, with no redirecting word
 * but a whole `2>/dev/null` or `2>&1`; `rg` with `--no-config`, since a
 * config file can add options, and with neither `--pre` nor `--hostname-bin`,
 * which run a program; `sed` printing line ranges. A word holding a `$` or a
 * backtick, quoted or not, makes it not read-only: zsh can evaluate it, as in
 * `cat ${(e)x}`, so it faces the other commands' tests. So does a `$( )` or
 * backtick substitution the scan lifted out of its words (`substituted`),
 * whose output becomes words, as in `sed -n $(cat f) 1p SKILL.md`.
 */
function readsOnly([name, ...words], substituted = false) {
  const rest = withoutQuiet(words);
  if (substituted || rest.some((word) => word.includes(">") || /[$`]/.test(word))) return false;
  if (name === "rg") return rest.includes("--no-config") && !rest.some((word) => word.startsWith("--pre") || word.startsWith("--hostname-bin"));
  return READ_ONLY.has(name) || (name === "sed" && sedPrints(rest));
}

/** A character a short option can be, as tools take them: a letter, a digit (`curl -4`, `-0`) or `#` (`curl -#`). */
const OPTION_CHAR = /[A-Za-z0-9#]/;

/**
 * A word, its text after each `=` in it, as a `key=value`, `--option=value`
 * or `NAME=value` word gives a path, and, for a word of short options, the
 * text after each character of its leading run of option characters
 * (`OPTION_CHAR`), where getopt may start an attached value, after grouped
 * flags too: `-o/abs` gives `/abs`, `-uo/abs` gives `o/abs` and `/abs`,
 * `-4o/abs` gives `o/abs` and `/abs`. `-n5` gives `5`, an accepted
 * over-void. A `/`, `=`, `.` or quote ends the run, so an absolute path's
 * tail is never tested as relative.
 */
const withValues = (word) => {
  const attached = [];
  if (/^-[A-Za-z0-9#]./s.test(word)) {
    for (let k = 2; k < word.length && OPTION_CHAR.test(word[k - 1]); k += 1) attached.push(word.slice(k));
  }
  return [word, ...[...word.matchAll(/=/g)].map(({ index }) => word.slice(index + 1)), ...attached];
};

/** A redirect word: `<`, `>`, `2>`, `&>`, `<<<` and the like, with its target attached or not. */
const REDIRECT = /^(?:\d*|&)[<>]/;

/**
 * Whether a command takes text the scan cannot see (F11): a heredoc on its
 * line or a here-string, given as its input; `xargs`, which runs commands
 * built from its input; or an interpreter given `-` or no script, which runs
 * its input. An interpreter's first word that is neither an option nor a
 * redirect, with its target, is its script, or the code given to `-c` or
 * `-e`, which the scan sees.
 */
function takesHiddenText([name, ...rest], heredoc) {
  if (heredoc || rest.some((word) => word.startsWith("<<")) || basename(name) === "xargs") return true;
  if (!INTERPRETERS.has(basename(name))) return false;
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "-") return true;
    if (REDIRECT.test(rest[i])) {
      if (/^(?:\d*|&)[<>&|]+$/.test(rest[i])) i += 1;
    } else if (!rest[i].startsWith("-")) return false;
  }
  return true;
}

/**
 * Whether a path names anything under `file`'s folder, or that folder or one
 * above it, resolved against `cwd`; a relative one names it too when `file`
 * ends with it, or when its leading segments are the folder's trailing ones
 * (`ce-code-review/references/x.md`), normalized and with its leading `./`
 * and `../` segments dropped, since a `cd` may have moved the shell. A tail
 * left empty, `.` or `..` is only resolved.
 */
function namesFile(path, cwd, file) {
  if (typeof path !== "string" || path === "" || file === null) return false;
  const folder = dirname(file);
  const real = resolvedFile(path, cwd);
  if (real !== null && (real.startsWith(`${folder}/`) || file.startsWith(real.endsWith("/") ? real : `${real}/`))) return true;
  if (isAbsolute(path)) return false;
  const tail = posix.normalize(path).replace(/^(?:\.\.?\/)+/, "");
  if (["", ".", ".."].includes(tail)) return false;
  const lead = tail.split("/");
  const folders = folder.split("/");
  return file.endsWith(`/${tail}`) || lead.some((_, k) => lead.slice(0, k + 1).join("/") === folders.slice(-(k + 1)).join("/"));
}

/**
 * Where a line's relative words may be resolved from (`bases`): the item's
 * `cwd`, and each `cd`, `pushd` or `chdir` operand on the line resolved
 * against every base before it, a union that holds for any order the
 * commands run in. A move is read at any suffix of a command's words, so
 * `builtin cd` and `noglob cd` count, and `echo cd x` adds a base too, an
 * accepted over-void. A `popd` returns only to a base already held.
 * `reaches` says a move may have reached `file`'s folder or one above it,
 * or gone where the gate cannot tell: an operand that expands, starts with
 * `-` or `+`, is missing (HOME) or not alone (zsh's `cd old new`), or is
 * relative with no base; or the moves would hold more than `MAX_BASES`
 * distinct bases, where it stops. `uncounted` says a move may run any
 * number of times, so the bases cannot hold where it went: a move on a line
 * that loops (`loops`, from the scan, or a `repeat` or `foreach` word), or
 * a move or `eval` in the code `eval` runs.
 */
function shellBases(commands, cwd, file, loops = false) {
  const bases = [cwd];
  let reaches = false;
  const movesAt = commands.map((words) => words.flatMap((word, i) => (isMove(word) ? [words.slice(i + 1)] : [])));
  const moves = movesAt.flat();
  // A move in the code `eval` runs, which the gate cannot count.
  const evalMoves = commands.some((words) => words.some((word, i) => isEval(word) && movesIn(words.slice(i + 1).join(" "))));
  const looped = loops || commands.some((words) => words.some((word) => LOOPS.has(basename(word))));
  const uncounted = (looped && moves.length > 0) || evalMoves;
  for (const words of moves) {
    const operands = withoutQuiet(words);
    const [dir] = operands;
    const from = operands.length !== 1 || EXPANDS.test(dir) || /^[-+]/.test(dir) ? []
      : isAbsolute(dir) ? [null] : bases.filter((base) => base !== null);
    if (from.length === 0) reaches = true;
    if (bases.length + from.length > MAX_BASES) return { bases, reaches: true, uncounted };
    for (const base of from) {
      reaches ||= namesFile(dir, base, file);
      const next = resolvedFile(dir, base);
      if (!bases.includes(next)) bases.push(next);
    }
  }
  return { bases, reaches, uncounted };
}

/** Commands that run their body more than once: zsh's `repeat` and `foreach`, as words (`for`, `while` and the like are the scan's). */
const LOOPS = new Set(["repeat", "foreach"]);
/** Whether a command runs zsh's `foreach` with a `(` list, which voids as the scan's short `for` and `select` lists do. */
const foreachList = (words) => words.some((word, i) => basename(word) === "foreach" && words.slice(i + 1).some((part) => part.startsWith("(")));

/** Whether shell code moves the shell, or runs `eval` again, wherever in a command's words. */
function movesIn(code) {
  return shellCommands(code).commands.some((words) => words.some((word) => isMove(word) || isEval(word)));
}

/** Words that may come before a move without changing where it goes. */
const MOVE_PREFIXES = new Set(["builtin", "command", "noglob"]);
/** A command's words past its leading `MOVE_PREFIXES` words. */
const pastPrefixes = (words) => words.slice(Math.max(0, words.findIndex((word) => !MOVE_PREFIXES.has(word))));

/**
 * Whether a command is nothing but a move: `MOVE_PREFIXES` words, then the
 * move, then at most its one operand, which holds no redirect (`cd .>x`).
 */
function onlyMoves(words) {
  const [move, ...operands] = pastPrefixes(words);
  return move !== undefined && isMove(move) && operands.length <= 1 && !operands.some((word) => /[<>]/.test(word));
}

/**
 * Whether a command, given no settings, is nothing but a move, or an `eval`
 * (after `MOVE_PREFIXES` words) whose code is one or more commands, each
 * nothing but a move, with no setting or substitution. Only such a command
 * is spared the relative-word test of a line whose moves are uncounted.
 */
function pureMove(words, settings) {
  if (settings.length > 0) return false;
  if (onlyMoves(words)) return true;
  const [name, ...code] = pastPrefixes(words);
  if (name === undefined || !isEval(name)) return false;
  const inner = shellCommands(code.join(" "));
  return inner.closed && inner.commands.length > 0
    && inner.commands.every((command, at) => onlyMoves(command) && inner.settings[at].length === 0 && !inner.substituted[at]);
}

/** Whether a word, its text after a `=` or a short option's attached value (`withValues`), is a relative path: neither absolute nor an option. */
const relativeWord = (word) => withValues(word).some((part) => part !== "" && !part.startsWith("-") && !isAbsolute(part));

/**
 * Commands that evaluate their words as arithmetic, where a value read at
 * run time can run code: zsh's math builtins (`let`, `integer`, `float`),
 * its builtins that evaluate a numeric operand as arithmetic (`shift`,
 * `return`, `exit`, `bye` and `logout` as `exit` does, `break`, `continue`,
 * `repeat`), and `test` and `[`, which bash and zsh do not evaluate as
 * arithmetic but ksh's `test` does, voided as a fail-closed choice.
 */
const ARITHMETIC = new Set(["let", "test", "[", "integer", "float", "shift", "return", "exit", "bye", "logout", "break", "continue", "repeat"]);
/**
 * Commands that type a variable, zsh's `private` (from zsh/param/private,
 * which takes typeset's options) among them: one given `-i`, `-E` or `-F`
 * evaluates its values as arithmetic.
 */
const TYPESETS = new Set(["typeset", "declare", "local", "export", "readonly", "private"]);
/**
 * zsh's integer parameters, whose assignment evaluates the value as
 * arithmetic, where a value read at run time can run code: the integers in
 * zsh's own table of special parameters (`params.c`), the three it makes
 * integer at start (`MAILCHECK`, `KEYTIMEOUT`, `LISTMAX`), zsh/datetime's
 * `EPOCHSECONDS`, zle's widget integers, and `PERIOD` and `TMOUT`, as a
 * fail-closed choice. A module or a startup file's `typeset -i` can add
 * more, so the list cannot be complete; `UNPLAIN_CAPS` is the fallback.
 */
const INTEGER_SPECIALS = [
  "ERRNO", "GID", "EGID", "HISTSIZE", "RANDOM", "SAVEHIST", "SECONDS", "UID", "EUID", "TTYIDLE", "HISTCMD", "LINENO",
  "PPID", "ZSH_SUBSHELL", "COLUMNS", "LINES", "ZLE_RPROMPT_INDENT", "SHLVL", "FUNCNEST", "OPTIND", "TRY_BLOCK_ERROR",
  "TRY_BLOCK_INTERRUPT", "ARGC", "status", "MAILCHECK", "KEYTIMEOUT", "LISTMAX", "EPOCHSECONDS", "CURSOR", "MARK",
  "BUFFERLINES", "HISTNO", "NUMERIC", "PENDING", "REGION_ACTIVE", "UNDO_CHANGE_NO", "UNDO_LIMIT_NO", "YANK_START",
  "YANK_END", "YANK_ACTIVE", "KEYS_QUEUED_COUNT", "ZLE_RECURSIVE", "PERIOD", "TMOUT",
];
/**
 * A word that assigns an integer special: its name followed by `=`, `+=` or
 * a subscript, after any option letters, as in `SECONDS+=x` or
 * `export LINES=x`.
 */
const ASSIGNS_INTEGER = new RegExp(`^(?:-[A-Za-z]*)?(?:${INTEGER_SPECIALS.join("|")})(?:\\+?=|\\[)`);
/**
 * A word that names an integer special, alone or in an assigning form,
 * after any option letters, as in `read SECONDS` or `printf -vSECONDS`.
 */
const NAMES_INTEGER = new RegExp(`^(?:-[A-Za-z]*)?(?:${INTEGER_SPECIALS.join("|")})(?:\\+?=|\\[|$)`);
/**
 * Commands that assign a parameter named by one of their words, and whose
 * words the gate tests whole, since which word is a name it cannot always
 * tell: `read`, zsh's `vared`, `getln`, `set` (`set -A`), the
 * `TYPESETS` and zsh's `integer`, `float` and `nameref`, bash's `mapfile`,
 * `readarray`, `wait` (`wait -p`) and `coproc`, and zsh's module builtins
 * that take a name to set: `zparseopts`, `zstyle`, `zformat`,
 * `zregexparse`, `strftime`, `zstat` and `stat`, `sysread`, `syswrite`,
 * `sysopen`, `zsystem`, `zselect`, `zpty`, `pcre_match`, `zcurses`, `ztie`,
 * `zgdbmpath`, `zgetattr`, `zlistattr` and the completion builtins.
 */
const NAME_ASSIGNERS = new Set([
  "read", "vared", "getln", "set", ...TYPESETS, "integer", "float", "nameref", "mapfile", "readarray", "wait", "coproc",
  "zparseopts", "zstyle", "zformat", "zregexparse", "strftime", "zstat", "stat", "sysread", "syswrite", "sysopen",
  "zsystem", "zselect", "zpty", "pcre_match", "zcurses", "ztie", "zgdbmpath", "zgetattr", "zlistattr", "compadd",
  "comparguments", "compdescribe", "compfiles", "compquote", "comptags", "compvalues",
]);

/**
 * The words a command may assign to by name, each tested by bare name
 * (`NAMES_INTEGER`), from every word that names a command that assigns so,
 * wherever it sits, as `runsFrom` finds a run: every word after a
 * `NAME_ASSIGNERS` command, and a `zparseopts` spec's text after a `=`
 * (`f:=arr`); a `printf`'s or `print`'s option words and the word after a
 * `-v` (`printf -v x`, `print -rv x`); `getopts`' option words and its first
 * two other words, its name among them; and `foreach`'s words before its
 * `(` list, or all of them when it has none.
 */
function assignedNames(words) {
  return words.flatMap((word, i) => {
    const command = basename(word);
    const rest = words.slice(i + 1);
    if (command === "zparseopts") return rest.flatMap((part) => part.split("="));
    if (NAME_ASSIGNERS.has(command)) return rest;
    if (FORMATTERS.has(command)) {
      return rest.flatMap((part, at) => !part.startsWith("-") ? [] : /^-[A-Za-z]*v$/.test(part) ? [part, rest[at + 1] ?? ""] : [part]);
    }
    if (command === "getopts") return [...rest.filter((part) => part.startsWith("-")), ...rest.filter((part) => !part.startsWith("-")).slice(0, 2)];
    if (command === "foreach") {
      const list = rest.findIndex((part) => part.startsWith("("));
      return list < 0 ? rest : rest.slice(0, list);
    }
    return [];
  });
}
/** A `NAME=value` or `NAME+=value` assignment word. */
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
/** An all-caps assignment whose value holds a character outside a plain literal path or string. */
const UNPLAIN_CAPS = /^[A-Z][A-Z0-9_]*\+?=.*[^A-Za-z0-9_./:@,+=%-]/s;

/**
 * Whether a command may assign a zsh integer, evaluating its value as
 * arithmetic: any word, its settings among them, that assigns a listed
 * integer special (`ASSIGNS_INTEGER`); a word a command assigns to by name
 * (`assignedNames`) that names one, alone too (`NAMES_INTEGER`), so
 * `read SECONDS` voids while `git status` and `echo SECONDS` do not; or an
 * assignment the fallback cannot clear (`UNPLAIN_CAPS`), among its
 * settings, its leading assignment words (`SECONDS+=x` is read as a word,
 * not a setting) and the words of a `TYPESETS` command in it.
 */
function assignsInteger(words, settings) {
  const leading = words.findIndex((word) => !ASSIGNMENT.test(word));
  const declared = runsFrom(words).filter(([name]) => TYPESETS.has(basename(name))).flatMap(([, ...rest]) => rest);
  return [...settings, ...words].some((word) => ASSIGNS_INTEGER.test(word))
    || assignedNames(words).some((word) => NAMES_INTEGER.test(word))
    || [...settings, ...words.slice(0, leading < 0 ? words.length : leading), ...declared].some((word) => UNPLAIN_CAPS.test(word));
}

/** Commands whose format can evaluate its arguments as arithmetic: `printf`, and zsh's `print -f`. */
const FORMATTERS = new Set(["printf", "print"]);
/**
 * A numeric conversion in a format: `%`, optional flags, width and
 * precision, an optional length modifier (`h`, `hh`, `l`, `ll`, `L`, `q`,
 * `j`, `z`, `t`), then its letter.
 */
const NUMERIC_FORMAT = /%[-+ #0'*]*\d*(?:\.[\d*]*)?(?:hh?|ll?|[Lqjzt])?[diouxXeEfFgGaA]/;
/** A backslash inside a conversion: `%`, then flags, width, precision or a length modifier, then `\`. */
const ESCAPE_IN_CONVERSION = /%[-+ #0'*\d.]*(?:hh?|ll?|[Lqjzt])?\\/;
/** A `*` width or precision inside a conversion, whose argument is evaluated as arithmetic. */
const STAR_IN_CONVERSION = /%[-+ #0'\d.]*\*/;
/** printf's one-character escapes, each with the character it gives. */
const PRINTF_ESCAPES = { "\\": "\\", a: "\x07", b: "\b", e: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", '"': '"', "'": "'", "?": "?" };
/** One printf escape after its backslash: octal (`\NNN`, `\0NNN`), hex (`\xHH`), Unicode (`\uHHHH`, `\UHHHHHHHH`) or one character. */
const PRINTF_ESCAPE = /^(?:0[0-7]{0,3}|[0-7]{1,3}|x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|[\\abefnrtv"'?])/;

/** A format with printf's escapes applied; null when it holds one the gate cannot resolve. */
function unescaped(format) {
  let text = "";
  for (let i = 0; i < format.length; i += 1) {
    if (format[i] !== "\\") {
      text += format[i];
      continue;
    }
    const escape = PRINTF_ESCAPE.exec(format.slice(i + 1))?.[0];
    if (escape === undefined) return null;
    const code = /^[0-7]/.test(escape) ? parseInt(escape, 8) : /^[xuU]/.test(escape) ? parseInt(escape.slice(1), 16) : null;
    if (code !== null && code > 0x10ffff) return null;
    text += code === null ? PRINTF_ESCAPES[escape] : String.fromCodePoint(code);
    i += escape.length;
  }
  return text;
}

/**
 * Whether a format may evaluate an argument as arithmetic: it holds a
 * numeric conversion (`NUMERIC_FORMAT`), as typed or once printf's escapes
 * are applied, as `%\144` gives `%d`; a `*` width or precision once they
 * are applied (`%.\052s` gives `%.*s`); a backslash inside a conversion; or
 * an escape the gate cannot resolve.
 */
function numericFormat(format) {
  const text = unescaped(format);
  return text === null || NUMERIC_FORMAT.test(format) || ESCAPE_IN_CONVERSION.test(format) || NUMERIC_FORMAT.test(text)
    || STAR_IN_CONVERSION.test(text);
}

/**
 * The formats a `printf` or zsh's `print -f` may use, each with the index
 * of the word that holds it; none without one. `printf`'s is its first
 * word past `-v <name>` and `--`, and each option word before it is one
 * too, since zsh takes an option it does not know as the format, as in
 * `printf -%d x`. `print`'s is the word after `-f`, or the text attached
 * to it, as in `print -f%d x` or `print -rf%d x`; zsh uses the last `-f`,
 * so every `-f` word gives one, as in `print -f %s -f %d x`.
 */
function formatAt(command, words) {
  if (command === "print") {
    return words.flatMap((word, flag) => {
      if (!/^-[A-Za-z]*f/.test(word)) return [];
      const attached = word.slice(word.indexOf("f") + 1);
      return attached === "" ? [[words[flag + 1] ?? "", flag + 1]] : [[attached, flag]];
    });
  }
  let at = 0;
  while (at < words.length && words[at].startsWith("-")) {
    if (words[at] === "--") {
      at += 1;
      break;
    }
    at += words[at] === "-v" ? 2 : 1;
  }
  return words.slice(0, at + 1).map((word, i) => [word, i]);
}

/**
 * Whether a command evaluates arithmetic on its words, as `let x`,
 * `typeset -i y=x` or `printf %d x` does: a `printf` or `print -f` whose
 * literal format may evaluate an argument (`numericFormat`) and has a word
 * after it. A format that expands voids anyway, through `EXPANDS`.
 */
function evaluatesArithmetic([name, ...words]) {
  const command = basename(name);
  if (FORMATTERS.has(command)) {
    return formatAt(command, words).some(([format, at]) => at + 1 < words.length && numericFormat(format));
  }
  return ARITHMETIC.has(command) || (TYPESETS.has(command) && words.some((word) => /^-[A-Za-z]*[iEF]/.test(word)));
}

/**
 * A command's words from each word that names a shell, an interpreter or a
 * command that may evaluate arithmetic (`typeset`, `printf` and `print`
 * among them), wherever it sits, so a wrapper before it that keeps it as
 * its own word (`nohup`, `builtin`, `timeout 60`, `sudo noglob`) hides it
 * from neither `runsCode` nor `evaluatesArithmetic`. It needs no list of
 * wrappers, and voids more than runs: `echo bash -c x` is read as
 * `bash -c x`. A word that names a command in `CODE_RUNNERS` starts a run
 * too, as in `builtin eval`.
 */
function runsFrom(words) {
  return words.flatMap((word, i) => {
    const command = basename(word);
    return SHELLS.has(command) || INTERPRETERS.has(command) || ARITHMETIC.has(command) || TYPESETS.has(command)
      || FORMATTERS.has(command) || CODE_RUNNERS.has(command) ? [words.slice(i)] : [];
  });
}

/** Commands that run a string of their words as shell code, read as a shell's `-c` code is. */
const CODE_RUNNERS = new Set(["eval", "env", "su", "flock", "watch", "tmux"]);
/** The tmux commands whose command runs from the folder the tmux client runs in. */
const TMUX_HERE = new Set(["new-session", "new"]);
/**
 * The most places read on one line where a word is in `TMUX_HERE` or is a
 * command word tmux takes for `new-session` (`new-s`): the code is tried
 * from every word after the first, and a long run overflows the stack.
 */
const MAX_TMUX_STARTS = 64;
/** The tmux commands whose command runs from a session's or a pane's folder, which the gate cannot tell. */
const TMUX_ELSEWHERE = new Set(["new-window", "neww", "split-window", "splitw", "respawn-pane", "respawnp", "respawn-window", "respawnw"]);
/** The tmux commands that make a pane, each name with its alias. */
const TMUX_PANES = [["new-session", "new"], ["new-window", "neww"], ["split-window", "splitw"], ["respawn-pane", "respawnp"], ["respawn-window", "respawnw"]];

/**
 * The pane-making tmux command a command word names, as tmux takes the
 * shortest unambiguous form of a command: a name or an alias given whole,
 * else the one whose name or alias the word starts. Undefined when it
 * names none; null when it starts several, which the gate cannot place.
 */
function tmuxPane(word) {
  const whole = TMUX_PANES.find((names) => names.includes(word));
  if (whole) return whole[0];
  const started = TMUX_PANES.filter((names) => word !== "" && names.some((name) => name.startsWith(word)));
  return started.length > 1 ? null : started[0]?.[0];
}

/**
 * How a code runner reads its own options, as getopt does: `flags`, the
 * short letters that take no value; `values`, those that take one, the rest
 * of the word or the next word; `longs`, each long name with the short
 * letter it stands for, or what it takes (`false` nothing, `true` a value
 * after `=` or the next word, `"optional"` a value only after `=`); `code`, the
 * letters whose value is code; `permutes`, whether its options may follow
 * other words (GNU getopt's default), where else they end at the first word
 * that is no option, or at `--`; `dash`, whether a lone `-` is an option.
 * GNU env and BSD env, util-linux su and flock, procps watch, and tmux.
 */
const RUNNER_OPTIONS = {
  env: {
    flags: "i0v", values: "uaCPS", code: "S", dash: true,
    longs: {
      "ignore-environment": "i", null: "0", unset: "u", chdir: "C", "split-string": "S", argv0: "a", debug: "v",
      "block-signal": "optional", "default-signal": "optional", "ignore-signal": "optional",
      "list-signal-handling": false, help: false, version: false,
    },
  },
  su: {
    flags: "flmpPhV", values: "cgGsw", code: "c", permutes: true,
    longs: {
      command: "c", "session-command": "c", fast: "f", group: "g", "supp-group": "G", login: "l",
      "preserve-environment": "m", pty: "P", shell: "s", "whitelist-environment": "w", help: "h", version: "V",
    },
  },
  flock: {
    flags: "sexnoFuhV", values: "wEc", code: "c",
    longs: {
      shared: "s", exclusive: "x", unlock: "u", nonblock: "n", nonblocking: "n", nb: "n", timeout: "w", wait: "w",
      "conflict-exit-code": "E", close: "o", "no-fork": "F", verbose: false, help: "h", version: "V", command: "c",
    },
  },
  watch: {
    flags: "bcCdeghprtwvx", values: "nq", code: "",
    longs: {
      beep: "b", color: "c", "no-color": "C", differences: "optional", errexit: "e", chgexit: "g", equexit: "q",
      interval: "n", precise: "p", "no-rerun": "r", "no-title": "t", "no-wrap": "w", exec: "x", help: "h", version: "v",
    },
  },
  tmux: { flags: "2CDhlNuVv", values: "cfLST", longs: {}, code: "c" },
};

/**
 * A code runner's own options, read by its grammar (`RUNNER_OPTIONS`):
 * `options`, each as `{ name, value, at }`, `name` its short letter (a long
 * one that stands for a letter gives that letter) or its long name, `value`
 * its value or null, and `at` the index of the word that ends it; and `end`,
 * the index of the first word past them. A long name that is not one of the
 * runner's, but starts the name of a long option that carries code, is that
 * option, as getopt takes an unambiguous prefix. Null where the gate cannot
 * read them with certainty: a letter or a long name the grammar does not
 * hold, or a value missing or given to an option that takes none.
 */
function runnerOptions({ flags, values, longs, code, permutes = false, dash = false }, words) {
  const options = [];
  const codeLongs = Object.keys(longs).filter((name) => code.includes(longs[name]));
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (word === "-" && dash) continue;
    if (word === "--" || !word.startsWith("-") || word === "-") {
      if (permutes) continue;
      return { options, end: word === "--" ? i + 1 : i };
    }
    if (word.startsWith("--")) {
      const eq = word.indexOf("=");
      const typed = word.slice(2, eq < 0 ? undefined : eq);
      const name = Object.hasOwn(longs, typed) ? typed : codeLongs.find((long) => long.startsWith(typed));
      if (name === undefined) return null;
      const stands = typeof longs[name] === "string" && longs[name] !== "optional" ? longs[name] : null;
      const takes = stands === null ? longs[name] : values.includes(stands);
      let value = null;
      if (takes === true) value = eq >= 0 ? word.slice(eq + 1) : words[++i];
      else if (eq >= 0) {
        if (takes !== "optional") return null;
        value = word.slice(eq + 1);
      }
      if (value === undefined) return null;
      options.push({ name: stands ?? name, value, at: i });
      continue;
    }
    for (let k = 1; k < word.length; k += 1) {
      const letter = word[k];
      if (flags.includes(letter)) {
        options.push({ name: letter, value: null, at: i });
        continue;
      }
      if (!values.includes(letter)) return null;
      const value = word.slice(k + 1) || words[++i];
      if (value === undefined) return null;
      options.push({ name: letter, value, at: i });
      break;
    }
  }
  return { options, end: words.length };
}

/**
 * The values given to an option: the letter `short` in a group of short
 * options, its value the rest of the word or the next word, or a long option
 * in `longs`, its value after `=` or the next word. Null when one has none.
 */
function optionValues(words, short, longs) {
  const values = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const long = longs.find((name) => word === name || word.startsWith(`${name}=`));
    const at = !long && /^-[^-]/.test(word) ? word.indexOf(short) : -1;
    if (!long && at < 0) continue;
    const value = long ? (word === long ? words[++i] : word.slice(long.length + 1)) : word.slice(at + 1) || words[++i];
    if (value === undefined) return null;
    values.push(value);
  }
  return values;
}

/**
 * The code `env` runs for a `-S` string and the words after it, joined.
 * Null when the string holds a backslash or a `$`: env splits it by its own
 * escapes (`\_`, `\t`, `\c`, `${VAR}` and others), which the gate does
 * not apply; and when its first word, after optional quotes, starts with
 * `-`, since env reads it as its own option (`-C ..`, `"--chdir=.."`),
 * which the gate does not.
 */
const splitCode = (value, after) => (/[\\$]/.test(value) || /^[\s'"]*-/.test(value) ? null : [[value, ...after].join(" ")]);

/** Each run of a command's words from a word that is no option, joined by spaces: one is the command, wherever options end. */
const fromEachStart = (words) => words.flatMap((word, i) => (word.startsWith("-") ? [] : [words.slice(i).join(" ")]));

/**
 * The shell code a command in `CODE_RUNNERS` runs, its options read by the
 * runner's grammar (`runnerOptions`): `eval`'s words joined by spaces;
 * each `env` `-S` or `--split-string` string with its words after it
 * (`splitCode`); every `-c` or `--command` code of `su` (or
 * `--session-command`) and `flock`, with the older reading, a `c` anywhere
 * in a group, beside it; `watch`'s words, and the words after tmux's
 * `new-session`, each tried from every word that is no option; and tmux's
 * own `-c` code, a command word read as tmux reads it (`tmuxPane`). Null
 * when the gate cannot tell what code it runs, or from
 * where: options the grammar cannot read with certainty, a value missing, an
 * `env` string with an escape or whose first word is an option, `su` with no code (it runs a shell on its
 * input) or as a login (`-`, `-l`, `--login`: from the user's home),
 * `env -C` or `--chdir`, a `-c` with tmux's `new-session`, a tmux command
 * word that starts several pane-making commands, more `new-session` words
 * than `MAX_TMUX_STARTS`, and the tmux commands that
 * run from a session's or a pane's folder (`new-window`, `split-window`,
 * `respawn-pane`, `respawn-window`).
 */
function codeOf(command, words) {
  if (command === "eval") return [words.join(" ")];
  const own = runnerOptions(RUNNER_OPTIONS[command], words);
  if (own === null) return null;
  const codes = own.options.filter(({ name }) => RUNNER_OPTIONS[command].code.includes(name));
  if (command === "env") {
    if (own.options.some(({ name }) => name === "C")) return null;
    const split = codes.map(({ value, at }) => splitCode(value, words.slice(at + 1)));
    return split.includes(null) ? null : split.flat();
  }
  if (command === "su" || command === "flock") {
    // The older reading, a code letter anywhere in a group and any word on, read beside the grammar's, so no line it voided keeps the read.
    const anywhere = optionValues(words, "c", command === "su" ? ["--command", "--session-command"] : ["--command"]);
    if (anywhere === null) return null;
    const code = [...codes.map(({ value }) => value), ...anywhere];
    if (command === "su" && (code.length === 0 || words.some((word) => word === "-" || word === "--login" || /^-[^-]*l/.test(word)))) return null;
    return code;
  }
  if (command === "watch") return fromEachStart(words);
  if (command === "tmux") {
    // Its command words: the first past its own options, and each after a word ending in `;`, which ends a command.
    const named = [own.end, ...words.flatMap((word, i) => (i >= own.end && word.endsWith(";") ? [i + 1] : []))]
      .filter((i) => i < words.length).map((i) => [i, tmuxPane(words[i])]);
    if (words.some((word) => TMUX_ELSEWHERE.has(word)) || named.some(([, pane]) => pane === null || (pane && pane !== "new-session"))) return null;
    const here = [...new Set([...words.flatMap((word, i) => (TMUX_HERE.has(word) ? [i] : [])), ...named.flatMap(([i, pane]) => (pane ? [i] : []))])];
    if (here.length === 0) return codes.map(({ value }) => value);
    if (here.length > MAX_TMUX_STARTS) return null;
    const at = Math.min(...here);
    return words.some((word) => /^-[^-]*c/.test(word)) ? null : fromEachStart(words.slice(at + 1));
  }
  return null;
}

/**
 * Whether an interpreter's words may write `file`: a word holding its
 * folder's path, the folder's name or `SKILL.md`, as inline code such as
 * `python3 -c "open('<file>','w')"` does; or a shell's `-c` code, read as
 * a line of its own from every base, so `bash -lc 'rm -rf ..'` run under
 * the folder is caught. The code a command in `CODE_RUNNERS` runs
 * (`codeOf`) is read the same way, and where the gate cannot tell that
 * code or the folder it runs from, the command may write.
 */
function runsCode([name, ...words], bases, file, depth) {
  const command = basename(name);
  if (CODE_RUNNERS.has(command)) {
    const code = codeOf(command, words);
    return code === null || code.some((line) => bases.some((base) => lineWrites(line, base, file, depth + 1)));
  }
  if (!INTERPRETERS.has(command)) return false;
  const folder = file === null ? null : dirname(file);
  const parts = folder === null ? ["SKILL.md"] : [folder, basename(folder), "SKILL.md"];
  if (words.some((word) => parts.some((part) => word.includes(part)))) return true;
  const flag = SHELLS.has(command) ? words.findIndex((word) => /^-[^-]*c/.test(word)) : -1;
  return flag >= 0 && words.slice(flag + 1).filter((word) => !word.startsWith("-"))
    .some((code) => bases.some((base) => lineWrites(code, base, file, depth + 1)));
}

/**
 * Whether one shell line run from `cwd` may have written `file`, failing
 * closed: a line it cannot read whole (`shellCommands`'s `closed`); any
 * command whose words held a `$( )` or backtick substitution
 * (`substituted`), since its output becomes words the gate cannot see, so
 * `echo $(date)` voids too; any command that runs zsh's `foreach` with a
 * `(` list (`foreachList`); any command, read-only or not, or setting with
 * no command (`bare`) that may assign a zsh integer, whose value is
 * evaluated as arithmetic (`assignsInteger`); or a command off the read-only list that
 * takes text the scan cannot see, that
 * runs on a line whose `cd` may reach the file's folder (`shellBases`), that
 * runs code naming the file (`runsCode`), that is a code runner on a part
 * holding a quoted empty word (`blank`), whose options the gate cannot read
 * as the runner does, that evaluates arithmetic on a
 * value read at run time (`evaluatesArithmetic`), each tested from every
 * word that names such a command (`runsFrom`), or with a word that names the file
 * from any base or that the shell would expand, the word's text after each
 * `=` and a short option's attached value tested as the word is
 * (`withValues`), and the leading `NAME=value` settings the
 * command was given too (`settings`). On a line whose moves the gate cannot
 * count (`uncounted`), such a command voids when any of its words or
 * settings is relative: neither absolute nor an option, unless it is nothing
 * but a move (`pureMove`). Past
 * `MAX_DEPTH` shells deep it fails closed.
 */
function lineWrites(line, cwd, file, depth) {
  if (depth > MAX_DEPTH) return true;
  const { commands, substituted, settings, bare, blank, closed, heredoc, loops } = shellCommands(line);
  if (!closed || assignsInteger([], bare)) return true;
  const { bases, reaches, uncounted } = shellBases(commands, cwd, file, loops);
  const namesFromABase = (part) => bases.some((base) => namesFile(part, base, file));
  return commands.some((words, at) => foreachList(words) || assignsInteger(words, settings[at]) || (!readsOnly(words, substituted[at]) && (reaches || substituted[at] || takesHiddenText(words, heredoc)
    || (uncounted && !pureMove(words, settings[at]) && [...settings[at], ...words.slice(1)].some(relativeWord))
    // A code runner given a quoted empty word: its options cannot be read as the runner reads them.
    || runsFrom(words).some((run) => (blank[at] && CODE_RUNNERS.has(basename(run[0])))
      || runsCode(run, bases, file, depth) || evaluatesArithmetic(run))
    || [...settings[at], ...words].some((word) => {
      const parts = withValues(word);
      return parts.some((part) => EXPANDS.test(part)) || [...new Set([...parts, ...word.split(/[<>|&]+/)])].some(namesFromABase);
    }))));
}

/**
 * Whether one Codex record may have written `file` (F11), failing closed:
 * a patch item naming it; a patch call naming it or naming no file; a
 * `write_stdin` call, which types into a command the gate cannot see; or
 * a command whose shell line may have written it (`lineWrites`).
 */
function writes(record, file) {
  const item = codexItem(record);
  const cwd = commandCwd(item);
  if (item?.type === "FileChange") {
    const changes = Object.entries(item.changes ?? {});
    return changes.some(([path, change]) => [path, change?.move_path].some((named) => namesFile(named, cwd, file)));
  }
  if (item?.type === "CommandExecution") return lineWrites(codexShellLine(item.command), cwd, file, 0);
  const call = record?.type === "response_item" ? record.payload : null;
  if (call?.name === "write_stdin") return true;
  if (call?.name !== "apply_patch") return false;
  const named = [call.input, call.arguments].filter((text) => typeof text === "string").join("\n").matchAll(PATCH_FILE);
  const paths = [...named].map((line) => line[1].trim());
  return paths.length === 0 || paths.some((path) => namesFile(path, null, file));
}

/**
 * The review calls in one transcript file, in order, each with the last
 * triple before it. A Claude Code call is paired with its result in the same
 * file. The caller has already removed any copied fork history. A Codex
 * call is `skillWritten` when any of these records up to its own may have
 * written its skill file: the window runs from the thread's first own
 * record to the use. A skill may be read in chunks, so once a Codex call is
 * `skillWritten`, by its own records or by this rule, every Codex call
 * before it in the thread that read the same skill file is too. A call whose skill file is unknown (a relative
 * read with no cwd) fails closed: it matches every skill file.
 */
function reviewsIn(recorded) {
  const results = claudeResults(recorded);
  const reviews = [];
  let triple = null;
  const pending = new Map();
  for (const [index, record] of recorded.entries()) {
    const at = timeOf(record);
    for (const call of claudeToolCalls(record)) {
      const input = call.input ?? {};
      const args = call.name === "Bash" ? readCommandArgs(input.command) : null;
      if (args) pending.set(call.id, { call, args });
      if (call.name === "Skill" && typeof input.skill === "string") {
        const model = record.message?.model;
        const review = {
          skill: input.skill,
          args: typeof input.args === "string" ? input.args : null,
          model: typeof model === "string" ? model : null,
          at,
          outcome: claudeOutcome(call, results.get(call.id)),
        };
        reviews.push(reviewRecord(review, triple));
      }
    }
    for (const result of record.type === "user" && Array.isArray(record.message?.content) ? record.message.content : []) {
      if (result?.type !== "tool_result") continue;
      const found = pending.get(result.tool_use_id);
      if (!found) continue;
      pending.delete(result.tool_use_id);
      const read = result.is_error !== true && claudeOutcome(found.call, result) === "ran"
        ? readTriple(resultText(result.content)) : null;
      if (read) triple = { ...read, read: found.args };
    }
    const item = codexItem(record);
    if (item?.type !== "CommandExecution") continue;
    const args = item.status === "completed" ? readCommandArgs(codexShellLine(item.command)) : null;
    if (args) {
      const read = readTriple(commandOutput(item));
      if (read) triple = { ...read, read: args };
    }
    for (const use of commandUses(item).filter((found) => found.kind === "skill")) {
      const review = { skill: use.name, args: null, model: null, at, outcome: use.outcome, skillFile: use.file,
        skillWritten: recorded.slice(0, index + 1).some((other) => writes(other, use.file)) };
      reviews.push(reviewRecord(review, triple));
    }
  }
  const written = new Set();
  for (const review of reviews.toReversed()) {
    if (!("skillWritten" in review)) continue;
    if (written.has(review.skillFile) || written.has(null) || (review.skillFile === null && written.size > 0)) review.skillWritten = true;
    if (review.skillWritten === true) written.add(review.skillFile);
  }
  return reviews;
}

/**
 * The review records in one root transcript and every transcript under it:
 * its Claude Code subagents and the Codex child rollouts any of them
 * started, each child with the context of the thread that started it.
 * Returns the records and each started child whose rollout was not found,
 * once per thread id, as `sessionUses` keeps them, and every transcript
 * path it read (`reached`). `rootContext` is the root's context; `read` is
 * the root's records when the caller has already read them; a child whose
 * resolved path is in `skip`, already reached by an earlier walk, is not
 * read again.
 */
function walk({ path, subagentDirs }, sessionId, place, rootContext, read = records(path), skip = new Set()) {
  const recorded = ownRecords(read);
  /** One transcript's resolved identity and review context. */
  const tag = (file, where, ctx) => ({ thread: realPath(file), place: where, session: sessionId, context: ctx, fresh: ctx === FRESH });
  const rootTag = tag(path, place, rootContext);
  const parts = [reviewsIn(recorded).map((review) => ({ ...rootTag, ...review }))];
  const codex = codexChildren(path, recorded);
  const children = [
    ...claudeSubagents(subagentDirs).map((file) => ({ path: file, claude: true })),
    ...codex.found.map((file) => ({ path: file, starter: rootContext })),
  ];
  const missing = new Map(codex.missing.map((child) => [child.id, { session_id: child.id, path: child.path }]));
  const seen = new Set([path]);
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (seen.has(child.path) || skip.has(realPath(child.path))) continue;
    seen.add(child.path);
    const childRead = records(child.path);
    const sidecar = child.claude ? claudeSidecar(child.path) : null;
    const childRecords = ownRecords(childRead, sidecar);
    const childContext = child.claude
      ? claudeContext(child.path, sidecar)
      : codexContext(childRead.first, child.starter);
    const where = subagentPlace(sessionId, childName(child.path));
    const found = reviewsIn(childRecords);
    const childTag = tag(child.path, where, childContext);
    parts.push(found.map((review) => ({ ...childTag, ...review })));
    const grandchildren = codexChildren(child.path, childRecords);
    children.push(...grandchildren.found.map((file) => ({ path: file, starter: childContext })));
    for (const lost of grandchildren.missing) missing.set(lost.id, { session_id: lost.id, path: lost.path });
  }
  return { reviews: parts.flat(), missing: [...missing.values()], reached: [...seen] };
}

/** A path resolved through symbolic links when it exists, else only made absolute. */
function realPath(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** How many `event_msg` records of type `task_started` a rollout holds, read from its raw lines. */
function taskStarts(path) {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => TASK_STARTED.test(line))
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    })
    .filter((record) => record?.type === "event_msg" && record.payload?.type === "task_started").length;
}

/**
 * A caller-named rollout's context: fresh only as one `codex exec` run, its
 * `session_meta` from `exec` with no `forked_from_id` and one `task_started`.
 */
function namedContext(path, first) {
  const context = codexContext(first, null);
  if (context !== FRESH) return context;
  return first.payload?.source === "exec" && taskStarts(path) === 1 ? FRESH : NOT_ONE_EXEC;
}

/** Parsed review time for ordering; unknown times remain visible, after timed calls. */
function reviewTime(review) {
  const time = Date.parse(review.at);
  return Number.isFinite(time) ? time : Infinity;
}

/**
 * Which of two duplicate records survives, whatever order they came in: a
 * not-fresh one beats a fresh one (fail closed), and otherwise the one whose
 * JSON sorts first.
 */
export function survivor(kept, other) {
  if (kept.fresh !== other.fresh) return kept.fresh ? other : kept;
  return JSON.stringify(other) < JSON.stringify(kept) ? other : kept;
}

/** The identity two review records share when they are the same call: thread, time, skill and args. */
export function reviewKey(review) {
  return JSON.stringify([review.thread, review.at, review.skill, review.args]);
}

/** One record per thread, time, skill and args, ordered by parsed time with stable ties. */
function uniqueReviews(reviews) {
  const byKey = new Map();
  for (const review of reviews) {
    const key = reviewKey(review);
    byKey.set(key, byKey.has(key) ? survivor(byKey.get(key), review) : review);
  }
  return [...byKey.values()].sort((a, b) => reviewTime(a) - reviewTime(b));
}

/**
 * A caller-named rollout's own thread and every Codex thread under it, by
 * resolved path, from each thread's own child records, whatever walk reads
 * them (KTD6), and the thread ids of the children under it not found
 * (`lost`); none when it does not exist. `aliases` maps a resolved path to
 * the paths a walk reached it by.
 */
function threadsUnder(path, aliases) {
  const threads = [];
  const lost = [];
  for (const queue = [path]; queue.length > 0;) {
    const file = queue.shift();
    const real = realPath(file);
    if (threads.includes(real)) continue;
    let read;
    try {
      read = records(file);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      continue;
    }
    threads.push(real);
    const own = ownRecords(read);
    // Children sit beside the given path, the real path, or any link a walk came by.
    for (const beside of new Set([file, real, ...(aliases.get(real) ?? [])])) {
      const children = codexChildren(beside, own);
      queue.push(...children.found);
      lost.push(...children.missing.map((child) => child.id));
    }
  }
  return { threads, lost };
}

/**
 * The review records every listed transcript `{ session_id, path }` reaches,
 * and those of each Codex rollout path in `rollouts`, read as its own
 * reviewer unless a listed transcript or another named rollout reaches it.
 * `skills`, when given, keeps only the review calls it names.
 * Returns `{ reviews, missing }`; the caller exits 2 when `missing` is not
 * empty. A missing caller-named rollout has `session_id` null. Each record
 * carries `rollout`: whether its thread is a caller-named rollout or any
 * thread under one, however it was reached; each missing entry carries it
 * too, true for a missing caller-named rollout. While a named rollout lost a
 * thread, every Codex thread's record and every missing entry carry it,
 * since what they are under cannot be read (fail closed).
 */
export function readReviewReads(listed, { skills = null, rollouts = [] } = {}) {
  const reviews = [];
  const missing = [];
  const aliases = new Map();
  const alias = (file) => aliases.set(realPath(file), [...(aliases.get(realPath(file)) ?? []), file]);
  for (const { session_id: sessionId, path } of listed) {
    const at = locate(path, sessionId);
    if (!at) {
      missing.push({ session_id: sessionId, path });
      continue;
    }
    const found = walk(at, sessionId, sessionId, MAIN);
    reviews.push(...found.reviews);
    missing.push(...found.missing);
    for (const file of found.reached) alias(file);
  }
  const reached = new Set(aliases.keys());
  const named = [];
  for (const path of rollouts) {
    const real = realPath(path);
    if (reached.has(real) || named.some((walked) => walked.real === real)) continue;
    let read;
    try {
      read = records(path);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      missing.push({ session_id: null, path });
      continue;
    }
    const id = typeof read.first?.payload?.id === "string" ? read.first.payload.id : childName(path);
    const found = walk({ path, subagentDirs: [] }, id, id, namedContext(path, read.first), read, reached);
    named.push({ real, found, within: new Set(found.reached.map(realPath)) });
    for (const file of found.reached) alias(file);
  }
  // A named rollout another named one reaches is read in that one's walk, whatever the order.
  const under = (inner, outer) => outer !== inner && outer.within.has(inner.real) && !inner.within.has(outer.real);
  for (const walked of named) {
    if (named.some((other) => under(walked, other))) continue;
    reviews.push(...walked.found.reviews);
    missing.push(...walked.found.missing);
  }
  const unique = uniqueReviews(reviews);
  const wanted = skills && new Set(skills.map(unqualified));
  const kept = wanted ? unique.filter((review) => wanted.has(unqualified(review.skill))) : unique;
  const descent = rollouts.map((path) => threadsUnder(path, aliases));
  const tagged = new Set(descent.flatMap((found) => found.threads));
  const lost = new Set(descent.flatMap((found) => found.lost));
  // A thread under a lost one cannot be placed: while any is lost, every Codex thread and missing entry is tagged.
  const codex = (thread) => lost.size > 0 && ROLLOUT_NAME.test(basename(thread, ".jsonl"));
  return { reviews: kept.map((review) => ({ ...review, rollout: tagged.has(review.thread) || codex(review.thread) })),
    missing: missing.map((entry) => ({ ...entry, rollout: entry.session_id === null || lost.size > 0 })) };
}
