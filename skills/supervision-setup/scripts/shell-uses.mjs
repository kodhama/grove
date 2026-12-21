/**
 * MQ-353 — read what a shell line runs: the command-line tools it calls, and
 * any skill whose own script it runs, from a repo or a plugin's install. Both
 * harnesses use it: a Claude Code `Bash` call and a Codex command each carry
 * one shell line.
 *
 * In plain words: `cd /repo && FOO=1 gh pr view 12` runs two commands, `cd`
 * and `gh`, so it reads as two uses:
 *
 *   { kind: "cli", name: "cd" }, { kind: "cli", name: "gh" }
 *
 * - a cli: the first word of each command. The line is split at `&&`, `||`,
 *   `;`, `|&`, a `|` or lone `&` outside a redirect and newlines outside quotes, and a `$(` or a
 *   backtick outside single quotes opens a command that runs to its match,
 *   even inside double quotes (`PR="$(gh pr view)"`), unless a backslash
 *   escapes it. Leading `NAME=value` settings are skipped, and so are the
 *   shell's reserved words where a command starts (`if`, `then`, `do`, `!`,
 *   `{`, `time` and the like) and a `(` there. A function's `name()` is
 *   skipped with every word before it in its command, since zsh reads each
 *   as one more name: `gh pr view 12 name() more` defines five functions and
 *   runs nothing, and bash rejects the line. Its body is read as a command,
 *   called or not. A `name=()` past a command's first word is an array
 *   after a declaration word, as in `local arr=()`, and a definition after
 *   anything else: neither runs the words around it, so they are dropped
 *   and nothing more is read up to the next separator. A command `env` runs
 *   is read too. Text is never a command: comments, `case` words and
 *   patterns, `for` lists (zsh's short `for i (1 2) cmd` body is a
 *   command, and its list makes the line unreadable), `[[` tests, arrays (a substitution in one runs), arithmetic
 *   and quoted heredoc bodies are dropped, an unquoted heredoc's body is
 *   read for the commands it expands, and quoted text stays inside its word,
 *   separators and all. A quoted or escaped space stays inside its word too, so
 *   `node "/Users/Jane Doe/x.mjs"` runs one script, not two words, and
 *   `git commit -m "fix: a; b"` runs only `git`;
 * - a skill-script: a command that runs a file in a skill's own `scripts/`
 *   folder, as its first word or after `bash`, `sh`, `node` or `python`. The
 *   skill sits in a repo's `.agents/skills/<skill>/` or `.claude/skills/<skill>/`,
 *   or in a plugin's install, which Claude Code and Codex both cache at
 *   `plugins/cache/<marketplace>/<plugin>/<version>/skills/<skill>/`. A
 *   plugin's script is named `<plugin>:<skill>`, so another plugin's skill of
 *   the same name never passes for a binding qualified by its plugin.
 *
 * It reads the line only, never whether it ran: the caller pairs each use
 * with its call's outcome (`transcript-uses.mjs`, `codex-uses.mjs`).
 *
 * Plan: docs/plans/2026-09-25-0105-feat-supervision-operating-model-plan.md,
 * U8 and KTD12; split out of `transcript-uses.mjs` for MQ-377:
 * docs/plans/2026-10-04-0734-feat-receipt-check-credits-calls-that-ran-plan.md, U2.
 */
import { basename } from "node:path";

/** Exit codes from a shell that could not run the command: not executable, not found. */
export const SHELL_COULD_NOT_RUN = new Set([126, 127]);
/**
 * What zsh prints after the name it gives itself when it did not run a line,
 * or not all of it: the line's number, or none, then one of five wordings.
 * Four are parse errors. `unknown condition` is a runtime error, as for
 * `[[ -z ]]`: at the top level it stops the rest of the call, its later
 * lines too. It came with no number only from a zsh reading its script from
 * standard input.
 */
const ZSH_OWN_ERROR = /(?:\d+:)? (?:parse error|unmatched |closing brace expected|condition expected|unknown condition)/.source;
/**
 * What bash prints when it cannot parse a line it was given to `eval`: its
 * name, as it was started, then the line's number and one of its two wordings.
 */
const BASH_PARSE_ERROR = /(?:\S*\/)?bash: eval: line \d+: (?:syntax error|unexpected EOF while looking for matching )/.source;
/**
 * A line the top-level shell starts its own error with, whatever the exit
 * code, so the call is read as not run: Claude Code's `Bash` evaluates
 * the line in zsh (`(eval):5: parse error`, `(eval):1: unmatched "` for an
 * unclosed quote, `(eval):2: closing brace expected` for an unclosed `${`,
 * `(eval):3: condition expected` for the three-word test `[[ x a y ]]` on
 * its third line, where a two-word `[[ a b ]]` prints `(eval):N: parse
 * error: condition expected`; zsh leaves the number out of some, as `(eval):
 * parse error near `()'` for a `name()` with nothing after it, or `(eval):
 * condition expected` for `f() [[ a b c ]]`; and `(eval):1: unknown
 * condition: -z` for `[[ -z ]]`,
 * which is no parse error: the commands before it ran, and the ones after
 * it never do, on its line, whatever joins them, or on a later one)
 * or, by its form though not yet observed there, bash, which names itself as
 * it was started (`bash: eval: line 11: syntax error`, `/bin/bash: eval: line
 * 1: syntax error`, and for an unclosed quote, the only line a newer bash
 * prints, `/bin/bash: eval: line 1: unexpected EOF while looking for
 * matching`), and Codex runs it with `zsh -lc` (the same five zsh errors,
 * after `zsh:1:`, or after a bare `zsh:` where zsh gives no number). A
 * nested shell's or a script's own error (`bash: -c: line
 * 1: syntax error`, `/bin/bash: -c:`) names another source, so it does not
 * match and its call keeps its credit. Nor does the line zsh's `[` prints
 * for the same complaint, which names it after the shell (`(eval):[:1:
 * unknown condition: -z`): the call carries on.
 * Six limits lose credit, the safe direction: bash's `eval` runs the
 * complete lines before its error; zsh parses a balanced `$(...)` or backtick
 * substitution only when it reaches it, so the commands before one that will
 * not parse have run, and in a here-document the ones after it too; the
 * commands before an `unknown condition` have run as well, and one inside a
 * subshell, a `$(...)`, a background job or a pipeline's stage before the
 * last stops only that, so the call carries on past it; a nested shell
 * that names itself as the top-level one does, an `eval` under Claude
 * Code or a `zsh -c` under Codex, prints the same prefix; so may a command
 * that ran and printed such a line itself; and zsh's `[` and `test` word a
 * runtime complaint the same way (`(eval):1: parse error: condition
 * expected: =`, `(eval):1: condition expected: b`) and carry on.
 * One keeps a credit it did not earn, the unsafe direction: inside a
 * function zsh names the function, not itself (`f: unknown condition: -z`,
 * `(anon): unknown condition: -z`), so that line is not read, and the
 * commands the error stopped are counted.
 */
export const SHELL_OWN_ERROR = {
  claude: new RegExp(String.raw`^(?:\(eval\):${ZSH_OWN_ERROR}|${BASH_PARSE_ERROR})`, "m"),
  codex: new RegExp(String.raw`^zsh:${ZSH_OWN_ERROR}`, "m"),
};
/** Commands that run the script named after them, or the one on their standard input when they name none. */
export const INTERPRETERS = new Set(["bash", "sh", "zsh", "node", "python", "python3"]);
/**
 * A file in a skill's own scripts folder, in a repo or a plugin cache. The
 * groups are the plugin's name, for a plugin cache only, and the skill's.
 */
const SKILL_SCRIPT =
  /(?:^|\/)(?:\.(?:agents|claude)\/skills|plugins\/cache\/[^/]+\/([^/]+)\/[^/]+\/skills)\/([^/]+)\/scripts\//;
/** What ends a word outside quotes. */
const WORD_END = /[\s;&|()<>`]/;
/** What a word never starts with: blanks, operators and a comment's `#`. */
const NOT_A_WORD = /[\s;&|()<>#]/;
/** Reserved words after which a command still starts. */
const COMMAND_PREFIXES = ["then", "do", "else", "elif", "if", "while", "until", "!", "{"];
/** Reserved words that end a compound command: what follows is a redirect or a separator. */
const COMPOUND_ENDS = ["fi", "done", "}"];
/** A leading `NAME=value` setting. */
const SETTING = /^[A-Za-z_]\w*=/;
/** A `NAME=value` setting where a word starts. */
const SETTING_AT = /[A-Za-z_]\w*=/y;
/** The long options of `env` that take the next word as their value. */
const ENV_VALUE_OPTIONS = new Set(["--unset", "--chdir", "--split-string"]);
/** Short `env` options, grouped or not, whose last takes the next word as its value. */
const ENV_VALUE_FLAGS = /^-[^-]*[uCPS]$/;
/** The most `env` commands read inside one another: each copies the words after it, so a long run of them is slow, then overflows the stack. */
const MAX_ENVS = 64;
/** `time` and its option, after which a command still starts. */
const TIME = /time(?:[ \t]+-p)?(?=[\s;&|()<>]|$)/y;
/** A function's definition up to its body: `name()` or `function name`, `()` optional. */
const FUNCTION = /(?:function[ \t]+[^\s;&|()<>]+(?:[ \t]*\([ \t]*\))?|[^\s;&|()<>'"\\$`=]+[ \t]*\([ \t]*\))/y;
/** Text that holds no word: blanks and backslash-newlines only. */
const BLANKS = /^(?:\s|\\\n)*$/;
/** The `()` of a function's definition, blanks allowed between the two. */
const EMPTY_PARENS = /\([ \t]*\)/y;
/** What a backslash escapes inside double quotes; before anything else it stays. */
const DOUBLE_QUOTED_ESCAPES = new Set(["$", "`", '"', "\\", "\n"]);
/**
 * A heredoc's operator, `<<` or `<<-` but never a here-string's `<<<`, with
 * the blanks after it, up to the delimiter `delimiterAt` reads.
 */
const HEREDOC = /(?<!<)<<(?!<)(-?)[ \t]*/g;

/**
 * The delimiter word that starts at `at` on a heredoc operator's line, as
 * the shell reads it: up to an unquoted blank or one of `;&|<>()`, with its
 * quotes and backslashes removed, all of it, so `true"X"` is `trueX`,
 * `'a'b` is `ab`, `\true` is `true` and `''` is empty. `quoted` says a
 * part of it was quoted or escaped, which makes the body literal; `length`
 * is how much of the line it takes. `sure` is false where the gate cannot
 * read it with certainty: a quote the line does not close, a `$`, a
 * backtick or a backslash at the line's end, or a leading `#`.
 */
function delimiterAt(text, at) {
  let word = "";
  let quoted = false;
  let sure = text[at] !== "#";
  let i = at;
  for (; i < text.length && !/[\s;&|<>()]/.test(text[i]); i++) {
    const char = text[i];
    if (char === "'" || char === '"') {
      const end = text.indexOf(char, i + 1);
      if (end < 0) return { word, quoted: true, sure: false, length: text.length - at };
      const inner = text.slice(i + 1, end);
      if (char === '"' && /[$`\\]/.test(inner)) sure = false;
      word += inner;
      quoted = true;
      i = end;
    } else if (char === "\\") {
      if (i + 1 >= text.length) sure = false;
      else word += text[++i];
      quoted = true;
    } else {
      if (char === "$" || char === "`") sure = false;
      word += char;
    }
  }
  return { word, quoted, sure, length: i - at };
}

/**
 * The older reading of a heredoc's delimiter, kept beside `delimiterAt`'s
 * so that no line it voided keeps the read: a bare word, or one wholly
 * quoted or after one backslash, up to a blank, a quote, a backslash or one
 * of `;&|<>()`, so that `'a'b` is `a` and `a\ b` is `a`. A word it cannot
 * read takes nothing (`length` 0). It reads after `HEREDOC`'s operator, so
 * the older reading's backtrack that took the `-` of `<<-` as the delimiter
 * is not kept: `readHeredocs` is unsure of every `<<-` with no word after
 * it, which voids more than that backtrack did (`cat <<-;` alone too). bash,
 * zsh and sh each reject such a line at line 1.
 */
const OLD_DELIMITER = /\\?(['"]?)([^\s'"\\;&|<>()]+)\1/y;
function oldDelimiterAt(text, at) {
  OLD_DELIMITER.lastIndex = at;
  const match = OLD_DELIMITER.exec(text);
  return match ? { word: match[2], quoted: match[0] !== match[2], sure: true, length: match[0].length } : { word: "", quoted: false, sure: true, length: 0 };
}

/**
 * Whether the rest of a heredoc operator's line, after its delimiter, runs
 * on to the next line: it leaves a quote open, or ends in a backslash
 * outside single quotes. A `$'…'` quote's backslash escapes the next
 * character, a quote too. A quote or backslash in a comment counts as
 * well, an accepted over-void.
 */
function continues(text) {
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "\\" && quote !== "'") {
      if (i + 1 >= text.length) return true;
      i++;
    } else if (quote === "" && char === "$" && text[i + 1] === "'") {
      quote = "$'";
      i++;
    } else if (quote === "" && (char === "'" || char === '"')) quote = char;
    else if (char === quote || (quote === "$'" && char === "'")) quote = "";
  }
  return quote !== "";
}

/** Where an unquoted heredoc's body stood: its commands are read there. */
const HEREDOC_MARK = "\uE000";
/** What marks text the shell may evaluate at run time: a `$` or a backtick. */
const EVALUATED = /[$`]/;

/**
 * The commands an unquoted heredoc's body runs, read as the shell expands
 * it, which is as a double-quoted word would be, except that a `"` in the
 * body itself is text; inside a `$(` or backtick in it, quotes are quotes
 * again. A body the scan does not close (an open `$(` or backtick, or a
 * `case` or comment in one that takes its `)`) gives no commands, though a
 * shell may run some, so it is `unsure`: the line voids. `lost` and
 * `unsure` are else the body's own, as `scan` gives them. A `<<` in an unquoted body is text to the shell, not a heredoc, so a
 * body that holds one is also read again whole, with no heredoc taken out of
 * it, and the commands of both readings count: a `$(` behind a quoted
 * `<<'Y'` in it is found. Where the older delimiter reading
 * (`oldDelimiterAt`) takes its heredocs out otherwise, that reading counts
 * too.
 */
const heredocCommands = (body) => {
  const read = (nested, legacy = false) => {
    const { found, held, closed, lost, unsure, evaluates, heredoc } = scan(body, true, nested, legacy);
    return { commands: closed ? found.slice(1) : [], held: closed ? held.slice(1) : [], lost, unsure: unsure || !closed, evaluates: evaluates || EVALUATED.test(found[0]), heredoc };
  };
  const readings = [read(true)];
  if (!sameHeredocs(body)) readings.push(read(true, true));
  if (readings.some(({ heredoc }) => heredoc)) readings.push(read(false));
  return readings.reduce((one, other) => ({
    commands: [...one.commands, ...other.commands], held: [...one.held, ...other.held], lost: one.lost || other.lost,
    unsure: one.unsure || other.unsure, evaluates: one.evaluates || other.evaluates, heredoc: one.heredoc || other.heredoc,
  }));
};

/**
 * Whether the older delimiter reading (`oldDelimiterAt`) adds nothing to
 * `delimiterAt`'s: it takes the same heredocs out, and is unsure only where
 * that one is. A bare `<<-` makes only that one unsure, and the line voids
 * already: read both ways, each nested level would double the work.
 */
const sameHeredocs = (line) => {
  if (!line.includes("<<")) return true;
  const { unsure, ...read } = readHeredocs(line);
  const { unsure: oldUnsure, ...old } = readHeredocs(line, true);
  return (unsure || !oldUnsure) && JSON.stringify(read) === JSON.stringify(old);
};

/**
 * A shell line's commands as text, read left to right (`found`), and whether
 * the line closed every quote and frame it opened (`closed`). Four more say
 * what the caller cannot see in it: `lost`, a `>` in text read as no
 * command's, as after a compound command in `(cat x) > f`, `{ printf x; } >
 * f` or `done > f`, so the file it writes is named by no command;
 * `heredoc`, a heredoc that feeds text to a command; `unsure`, an
 * unquoted `()`, a function definition or a heredoc operator it may
 * misread (`scan`); and `evaluates`, text no command holds that the shell
 * may evaluate at run time: dropped text holding a `$` or a backtick (a
 * `for` list, a `case` word, an array, an unquoted heredoc's body), an
 * array word that starts with an unquoted `[`, a subscript evaluated as
 * arithmetic (`a=([x]=1)`), arithmetic (`$((`, `((`), a `[[` test, or a
 * zsh short `for` or `select` list, whatever it holds. A heredoc's body is
 * read on its own, where it stood: an unquoted one's for the commands it
 * expands, any other's dropped; a `<<<` here-string is no heredoc. `held`
 * flags each command whose words held a `$(`, a backtick, a process
 * substitution or zsh's `=(` (`scan`). `loops` says a `for`, `select`,
 * `while` or `until` starts where a command can.
 * Outside quotes `&&`, `||`, `;`, `|&`, a `|` or `&` that is not part of a
 * redirect (`>|`, `2>&1`) and a newline end a command; inside quotes they are text, and
 * quoted text stays inside its word; in a `$'…'` quote a backslash escapes
 * the next character, a quote included. A `$(` or a backtick outside single
 * quotes and not escaped opens a command that ends at its matching `)` or
 * backtick, and inside double quotes the quotes resume after it; so does a
 * process substitution's `<(` or `>(`, and zsh's `=(` where a word starts,
 * though not an array's `a=(`. A `$((` opens arithmetic, which is
 * no command, though a `$(` inside it is. A `${` runs to its matching `}`,
 * a `)` or a separator inside it being text.
 *
 * Each frame knows whether a command starts at its next word, and only
 * there is a word read as a reserved word. `if`, `then`, `do`, `!`, `{`,
 * `time` and the like are dropped and a command still starts after them; a
 * `(` opens a subshell there and a `((` arithmetic, unless its parens close
 * apart, as in `((a) )`. A function's `name()`
 * or `function name` is dropped and its body starts a command. Past a
 * command's first word a `()` does the same and drops the words the command
 * has so far, each one more name to zsh, though a `$(` among them still
 * runs. Right after a `=` that `()` is to zsh the array a declaration word
 * is given, as in `local arr=() gh`, or one more definition, as in `touch x
 * a=() b`, and in neither does the command's first word or the word after
 * it run: the words so far are dropped and nothing more is read up to the
 * next separator. A `(` that is quoted, escaped, an array's after a leading
 * setting, or holds anything but blanks, as a glob's `*(N)` does, is text
 * as before. `fi`,
 * `done`, `}`, a subshell's `)` and an arithmetic command's `))` end a
 * compound command, and the redirects after them belong to no command. So
 * does a `for` or `select` up to its `do`, or in zsh's short form with no
 * `in`, up to the close of its `(` list, where the body starts a command
 * (`for i (1 2) cmd`), and a `[[` test up to its `]]`. A `case` and its word belong to
 * no command either; its patterns run from its `in` or a `;;`, `;&` or
 * `;;&` to their `)`, where its body starts a command, and an `esac`
 * closes it where a pattern or a command can start. A pattern's `)` and `|`
 * neither close a `$(` nor split a command, and an extglob's `(` and `)`
 * inside it pair up. An array's words, as in `a=(x y)`, are no commands,
 * though a `$(`, backtick, `<(` or `>(` among them, or a `=(` that starts
 * one of them, opens a command as anywhere else. A
 * backslash-newline outside single quotes is dropped,
 * joining the lines, a `#` that starts a word outside quotes runs a comment
 * to the newline, and an unclosed quote runs to the end. A command comes
 * before the ones it opens: `echo "a; $(date)"` gives `echo "a; "` and
 * `date`.
 *
 * Nine shapes around a `()` are not read as zsh reads them. Three keep a
 * credit wrongly, the unsafe direction: a name the line defines shadows the
 * CLI for the rest of the call, so after `touch x() true; touch e2` no
 * `touch` ran, as after a plain `gh() {…}; gh …`; `name( )`, a blank
 * inside the parens after other words, is an error to zsh (`unknown file
 * attribute`, exit 1, nothing run) and a definition here; and a body is
 * read though nothing calls it, which can be the next line's command, as
 * the `gh pr list` on the line after one that ends `name()`. Five lose
 * credit, the safe direction: an anonymous function, `() { cmd }` or `()
 * cmd`, runs `cmd`, and nothing is read, though `unsure` marks every
 * unquoted `()` so that `shellCommands` gives the line as not closed; a declaration word is read as no
 * command, so `local arr=(); gh …` gives `gh` alone; `touch e13 a=() b`
 * gives nothing, where the plain `name()` form gives its body; that body
 * is missed when another of the line's names calls it, as `x a=() { touch
 * p4 }; x` runs `touch`; and a second leading array setting hides its
 * command, so `a=() b=() touch x` gives nothing though `touch` runs. And
 * `function a b { … }` defines both names:
 * `b` is read as a command, and the body's commands are missed when `b` is
 * called, though `unsure` marks every definition, so that `shellCommands`
 * gives the line as not closed.
 *
 * Where the older reading of a heredoc's delimiter (`oldDelimiterAt`) takes
 * the line's heredocs out otherwise, the line is read that way too: both
 * readings' commands count, and the line is closed only when both are, so
 * no line the older reading voided keeps the read.
 */
function commandTexts(line) {
  const read = scan(line);
  if (sameHeredocs(line)) return read;
  // The older delimiter reading, kept beside: the line voids when either reading voids, and both readings' commands count.
  const old = scan(line, false, true, true);
  return {
    found: [...read.found, ...old.found], held: [...read.held, ...old.held], closed: read.closed && old.closed, lost: read.lost || old.lost,
    heredoc: read.heredoc || old.heredoc, unsure: read.unsure || old.unsure, evaluates: read.evaluates || old.evaluates, loops: read.loops || old.loops,
  };
}

/**
 * A line with its heredocs taken out. Each operator's body follows the line
 * it sits on, the bodies in the operators' order, each up to the line that
 * is exactly its delimiter, or, after `<<-`, that line with its leading tabs
 * dropped. The delimiter is the whole word after the operator, its quotes
 * and backslashes removed (`delimiterAt`); a word with any part quoted or
 * escaped makes a quoted heredoc, and one the gate cannot read with
 * certainty takes nothing out and makes the line `unsure`, as does an
 * operator line that runs on past its delimiter (`continues`), or a `<<-`
 * with no word after it. With
 * `legacy`, the delimiter is read the older way (`oldDelimiterAt`), which
 * `commandTexts` and `heredocCommands` read beside this one. An unquoted
 * heredoc's operator becomes a mark where its body's
 * commands are read; any other's is dropped, and every body is. Where no
 * line is exactly the delimiter but one is once its blanks are trimmed,
 * bash runs the body to the end of the input, and fails inside a compound,
 * so that body is dropped with every line after it, and nothing in it is
 * read. An operator with no such line either, as in quotes or `$((1<<n))`,
 * is left as text, and the operators after it are still read. `fed` says
 * whether any operator was taken out. `unsure` says one was taken through
 * that trimmed line, or after a `#`, a quote or a backtick anywhere before
 * it, on its line or an earlier one, where it may sit in a comment or a
 * quote and run nothing. An operator after an odd run of backslashes, as
 * in `cat \<<EOF`, starts no heredoc: its lines stay, read as commands,
 * and it is still read as above, its body too, so nothing is read less.
 */
function readHeredocs(line, legacy = false) {
  const lines = line.split("\n");
  const kept = [];
  const bodies = [];
  let fed = false;
  let unsure = false;
  for (let n = 0; n < lines.length; n++) {
    let text = lines[n];
    let next = n + 1;
    const marks = [];
    for (const operator of text.matchAll(HEREDOC)) {
      const [opener, dash] = operator;
      const delimiter = (legacy ? oldDelimiterAt : delimiterAt)(text, operator.index + opener.length);
      const rest = text.slice(operator.index + opener.length + delimiter.length);
      // zsh reads a `(…)` there as more of the word (`<<E(x)`), so the body
      // ends elsewhere. The heredoc is still taken out, so that `shellUses`
      // counts no line of its body.
      unsure ||= rest.startsWith("(");
      // A delimiter the gate cannot read, or an operator line that runs on
      // to the next, leaves the line unread: it voids.
      if (!delimiter.sure || (dash && !legacy && delimiter.length === 0) || (delimiter.length > 0 && continues(rest))) {
        unsure = true;
        continue;
      }
      // Only a space, a tab or the line's end ends the word in a shell: at any
      // other blank (`\r`, `\f`, U+00A0) the shell's word is longer.
      unsure ||= /^[^\S \t]/.test(rest);
      if (delimiter.length === 0) continue;
      const { word, quoted } = delimiter;
      const taken = text.slice(operator.index, operator.index + opener.length + delimiter.length);
      const exact = lines.findIndex((body, k) => k >= next && (dash ? body.replace(/^\t+/, "") : body) === word);
      const end = exact < 0 ? lines.findIndex((body, k) => k >= next && body.trim() === word) : exact;
      if (end < 0) continue;
      unsure ||= exact < 0 || /[#'"`]/.test([...lines.slice(0, n), text.slice(0, operator.index)].join("\n"));
      const runs = exact >= 0 && !quoted;
      if (runs) bodies.push(lines.slice(next, end).join("\n"));
      // An escaped `\<<` starts no heredoc: its lines stay commands, and its body is read as one too.
      const operatorEscaped = /(?:^|[^\\])(?:\\\\)*\\$/.test(text.slice(0, operator.index));
      marks.push({
        at: operator.index + (operatorEscaped ? taken.length : 0), length: operatorEscaped ? 0 : taken.length, mark: runs ? HEREDOC_MARK : "",
      });
      fed = true;
      if (!operatorEscaped) next = exact < 0 ? lines.length : end + 1;
    }
    for (const { at, length, mark } of marks.reverse()) text = text.slice(0, at) + mark + text.slice(at + length);
    kept.push(text);
    n = next - 1;
  }
  return { text: kept.join("\n"), bodies, fed, unsure };
}

/**
 * A line's commands as text, and whether it closed every quote, `$(`,
 * backtick and `${` it opened, with `commandTexts`'s `lost` and `heredoc`,
 * and `held`, one flag per entry of `found`, true when that command's words
 * held a `$(` or backtick substitution, a process substitution or zsh's
 * `=(`, and `loops`. A heredoc's body is scanned as a line that
 * starts inside a double quote no `"` closes, and with `nested` false, as
 * one more reading of such a body, no heredoc is taken out; with `legacy`
 * true, the older delimiter reading takes them out. `unsure` says the line, or a
 * heredoc body in it, holds a heredoc operator `readHeredocs` is unsure of,
 * or an unquoted `()` or a function definition, which this scan does not
 * always read as zsh does.
 */
function scan(line, heredoc = false, nested = true, legacy = false) {
  const { text, bodies, fed, unsure: unsureHeredoc } = nested ? readHeredocs(line, legacy) : { text: line, bodies: [], fed: false, unsure: false };
  const found = [""];
  // Whether each command's words held a `$(` or backtick substitution, which
  // the scan lifts out as a command of its own: its output becomes words; or
  // a process substitution or zsh's `=(`, whose file may hold code.
  const held = [false];
  let lost = false;
  let unsure = unsureHeredoc;
  let evaluates = false;
  // Whether a loop starts where a command can: `for`, `select`, `while` or `until`.
  let loops = false;
  // A frame is the line itself, a `$(` or backtick (`at` its command's
  // index), or arithmetic (`at` null: its text belongs to no command).
  // `parens` holds each open `(`: a subshell's or a word's, such as an
  // array's. `cases` holds one entry per open `case`: its state, "word"
  // until its `in`, then "pattern" up to a pattern's `)`, then "body" up to
  // its `;;`; where its subject starts (`at`);
  // the paren depth it opened at; whether a pattern starts at the
  // next word; and its extglob depth. `command` says a command starts at
  // the next word, `skip` that the text up to the next separator belongs to
  // no command, `arithmetic` that a `((` there opens arithmetic, as after a
  // `for`.
  // `loopHead` is where the header's words start in a `for` or `select`
  // header that has seen no `in`, else 0: zsh's short form takes a `(` list
  // there (at paren depth `headDepth`) whose close starts the body.
  const frameOf = (kind, at, quoted) => ({
    kind, at, quoted, parens: [], braces: 0, cases: [], command: true, skip: false, arithmetic: false, test: false,
    loopHead: 0, headDepth: 0,
  });
  const frames = [frameOf(heredoc ? "heredoc" : "line", 0, false)];
  let quote = heredoc ? '"' : "";
  let wordStart = true;
  // Whether a frame's open case is in a pattern: a pattern's own `(` and `)`
  // sit at the depth its case opened at.
  const inPattern = ({ cases, parens }) =>
    cases.at(-1)?.state === "pattern" && parens.length === cases.at(-1).depth;
  const add = (chars) => {
    const frame = frames.at(-1);
    if (frame.at !== null && !frame.skip && !inPattern(frame)) found[frame.at] += chars;
    else evaluates ||= EVALUATED.test(chars);
  };
  // A command starts: in a frame that holds commands, at a new index.
  const next = () => {
    const frame = frames.at(-1);
    if (frame.at !== null) {
      frame.at = found.push("") - 1;
      held[frame.at] = false;
    }
    Object.assign(frame, { command: true, skip: false, arithmetic: false, test: false, loopHead: 0 });
    wordStart = true;
  };
  // A compound command ends: what follows up to a separator is no command.
  const ended = (frame) => Object.assign(frame, { command: false, skip: true, arithmetic: false });
  // Whether the `((` at i closes as `))`, as arithmetic does: bash reads one
  // whose parens close apart, as in `((a) )`, as two subshells.
  const closesAsArithmetic = (i) => {
    let depth = 0;
    for (let k = i; k < text.length; k++) {
      if (text[k] === "(") depth++;
      else if (text[k] === ")" && --depth === 1) return text[k + 1] === ")";
    }
    return false;
  };
  const wordAt = (i, word) =>
    text.startsWith(word, i) && (i + word.length === text.length || WORD_END.test(text[i + word.length]));
  // Whether the `(` at i follows a `=` that starts a word, as in zsh's `=(…)`:
  // after a blank, a separator, a `(`, or a redirect, `>!` too (and `&!`),
  // that no backslash escapes.
  const equalsStartsWord = (i) => {
    if (text[i - 1] !== "=") return false;
    if (i === 1 || /[\s;&|(]/.test(text[i - 2])) return true;
    const redirect = /(?:[<>]|[>&]!)$/.exec(text.slice(Math.max(0, i - 3), i - 1))?.[0];
    if (!redirect) return false;
    let before = i - 2 - redirect.length;
    while (text[before] === "\\") before--;
    return (i - 2 - redirect.length - before) % 2 === 0;
  };
  const matchAt = (pattern, i) => {
    pattern.lastIndex = i;
    return pattern.exec(text)?.[0];
  };
  // Arithmetic holds no command, so its frame has no index. A `$(` or
  // backtick (`lifted`) marks the command whose words it sits in.
  const push = (kind, lifted = false) => {
    const parent = frames.at(-1);
    if (lifted && parent.at !== null) held[parent.at] = true;
    const at = kind === "arithmetic" || kind === "arithmetic-command" ? null : 0;
    evaluates ||= at === null;
    frames.push(frameOf(kind, at, quote === '"'));
    quote = "";
    if (at !== null) next();
  };
  const pop = () => {
    const frame = frames.pop();
    if (frame.quoted) quote = '"';
    wordStart = false;
    if (frame.kind === "arithmetic-command") {
      ended(frames.at(-1));
      wordStart = true;
    }
  };
  // The reserved word or function definition at i, where a word starts in a
  // frame that holds commands: how many characters it takes, or 0 for none.
  // It updates the frame as the word does: a case's state, and whether a
  // command still starts after it.
  const reserved = (i, frame) => {
    if (frame.test) {
      if (wordAt(i, "]]")) frame.test = false;
      return 0;
    }
    const openCase = frame.cases.at(-1);
    const atDepth = openCase?.depth === frame.parens.length;
    if (atDepth && openCase.state === "pattern") {
      const closes = openCase.patternStart && wordAt(i, "esac");
      openCase.patternStart = false;
      if (!closes) return 0;
      frame.cases.pop();
      ended(frame);
      return 4;
    }
    if (atDepth && openCase.state === "word") {
      // The first word is the subject: one spelled `in` is read as the
      // header's. After it, a `{` opens zsh's brace form, which is not read.
      unsure ||= BLANKS.test(text.slice(openCase.at, i)) ? wordAt(i, "in") : text[i] === "{";
      if (!wordAt(i, "in")) return 0;
      Object.assign(openCase, { state: "pattern", patternStart: true });
      return 2;
    }
    // A header's first word is its variable, even `in` or `do`. After it, an
    // `in` starts a word list, so no short-form `(` list follows; a `do`, or a
    // `{` with or without a blank after it, starts the body, which is not read.
    if (frame.loopHead && !BLANKS.test(text.slice(frame.loopHead, i))) {
      if (wordAt(i, "in")) frame.loopHead = 0;
      else unsure ||= wordAt(i, "do") || text[i] === "{";
    }
    if (!frame.command) return 0;
    const prefix = COMMAND_PREFIXES.find((word) => wordAt(i, word)) ?? matchAt(TIME, i);
    loops ||= prefix === "while" || prefix === "until";
    if (prefix) return prefix.length;
    const end = COMPOUND_ENDS.find((word) => wordAt(i, word)) ?? (atDepth && openCase.state === "body" && wordAt(i, "esac") ? "esac" : "");
    if (end) {
      if (end === "esac") frame.cases.pop();
      ended(frame);
      return end.length;
    }
    if (wordAt(i, "[[")) {
      // A `[[` test runs no command up to its `]]`, though a `$(` in it does.
      ended(frame);
      frame.test = true;
      evaluates = true;
      return 2;
    }
    if (wordAt(i, "case")) {
      frame.cases.push({ state: "word", at: i + 4, depth: frame.parens.length, patternStart: false, extglob: 0 });
      ended(frame);
      return 4;
    }
    const loop = ["for", "select"].find((word) => wordAt(i, word));
    if (loop) {
      loops = true;
      ended(frame);
      Object.assign(frame, { arithmetic: true, loopHead: i + loop.length, headDepth: frame.parens.length });
      return loop.length;
    }
    const definition = matchAt(FUNCTION, i);
    // Any definition: a `function` keyword can declare several names, the
    // later ones read here as a command, as in `function a cat { … }; cat`.
    unsure ||= definition !== undefined;
    if (definition) return definition.length;
    frame.command = matchAt(SETTING_AT, i) !== undefined;
    return 0;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const after = text[i + 1];
    const frame = frames.at(-1);
    if (char === HEREDOC_MARK) {
      const body = heredocCommands(bodies.shift());
      // One push each: a spread's arguments overflow the stack on a long body.
      for (const command of body.commands) found.push(command);
      for (const flag of body.held) held.push(flag);
      lost ||= body.lost;
      unsure ||= body.unsure;
      evaluates ||= body.evaluates;
      continue;
    }
    if (!quote && wordStart && frame.braces === 0 && frame.at !== null && !NOT_A_WORD.test(char)) {
      const taken = reserved(i, frame);
      if (taken) {
        i += taken - 1;
        wordStart = true;
        continue;
      }
    }
    const openCase = frame.cases.at(-1);
    const pattern = inPattern(frame);
    if (quote === "'") {
      if (char === "'") quote = "";
      add(char);
    } else if (quote === "$'") {
      if (char === "\\" && after !== undefined) add(char + text[++i]);
      else {
        if (char === "'") quote = "";
        add(char);
      }
    } else if (char === "\\") {
      if (after === "\n") i++;
      else {
        add(after === undefined ? char : char + text[++i]);
        if (!quote) wordStart = false;
      }
    } else if (char === "`") {
      if (!quote && frame.kind === "backtick") pop();
      else push("backtick", true);
    } else if (char === "$" && after === "(") {
      i++;
      const arithmetic = text[i + 1] === "(";
      push(arithmetic ? "arithmetic" : "substitution", !arithmetic);
    } else if (quote === '"') {
      if (char === '"' && frame.kind !== "heredoc") quote = "";
      add(char);
    } else if (char === "$" && after === "'") {
      i++;
      quote = "$'";
      add("$'");
      wordStart = false;
    } else if (char === "'" || char === '"') {
      quote = char;
      add(char);
      wordStart = false;
    } else if (char === "$" && after === "{") {
      i++;
      frame.braces++;
      add("${");
      wordStart = false;
    } else if (frame.braces > 0) {
      if (char === "}") frame.braces--;
      add(char);
    } else if (char === "#" && wordStart) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (frame.test && /[&|()<>\n]/.test(char)) {
      // A test's operators and grouping split no command.
      wordStart = true;
    } else if (pattern && (char === "(" || char === ")" || char === "|")) {
      // A pattern's own leading `(` is dropped; an extglob's pairs with its `)`.
      if (char === "(" && !openCase.patternStart) openCase.extglob++;
      openCase.patternStart = false;
      if (char === ")" && openCase.extglob > 0) openCase.extglob--;
      else if (char === ")") {
        openCase.state = "body";
        next();
      }
    } else if (frame.parens.at(-1) === "array" && char === "(" && frame.at !== null
      && (/[<>]/.test(text[i - 1]) || equalsStartsWord(i))) {
      // A `<(` or `>(` among an array's words, or a `=(` that starts one of
      // them, runs a command as `$(` does, and marks its command as it does.
      push("substitution", true);
    } else if (frame.parens.at(-1) === "array" && char !== ")") {
      // An array's words, as in `a=(x y)`, are no commands, on any line.
      // One that starts with an unquoted `[`, as in `a=([x]=1)`, is a
      // subscript the shell evaluates as arithmetic.
      evaluates ||= EVALUATED.test(char) || (wordStart && char === "[");
      wordStart = /\s/.test(char);
    } else if (char === "(" && equalsStartsWord(i) && frame.at !== null) {
      // zsh's `=(…)`, where a word starts, runs a command as `$(` does and
      // gives its output's file as the word, so it marks its command.
      push("substitution", true);
    } else if (char === "(" && /[<>]/.test(text[i - 1]) && frame.at !== null) {
      // A process substitution, `<(…)` or `>(…)`, runs a command as `$(` does,
      // and marks its command as `$(` does: what the file gives can be code.
      push("substitution", true);
    } else if (char === "(" && wordStart && frame.at !== null && after === "(" && (frame.command || frame.arithmetic) && closesAsArithmetic(i)) {
      push("arithmetic-command");
    } else if (char === "(" && !frame.command && !frame.skip && frame.at !== null && frame.parens.at(-1) !== "word" && matchAt(EMPTY_PARENS, i)) {
      // Past a command's first word, a `()` makes every word read so far a
      // function's name: none is a command, and the body starts one. Right
      // after a `=` it can as well be the array a declaration word is given,
      // where the next word is no body: nothing more is read up to the next
      // separator.
      unsure = true;
      found[frame.at] = "";
      if (text[i - 1] === "=") ended(frame);
      else frame.command = true;
      i = text.indexOf(")", i);
      wordStart = true;
    } else if (char === "(") {
      unsure ||= matchAt(EMPTY_PARENS, i) !== undefined;
      const subshell = wordStart && frame.command && frame.at !== null;
      // zsh's short `for i (1 2) cmd`: the header's `(` list, whose close starts the body.
      const list = !subshell && wordStart && frame.loopHead && frame.parens.length === frame.headDepth;
      frame.parens.push(subshell ? "subshell" : list ? "list" : text[i - 1] === "=" ? "array" : "word");
      if (list) {
        frame.loopHead = 0;
        // The list voids the line, as it did when no body was read: a glob qualifier in it can run code.
        evaluates = true;
      }
      if (!subshell) add(char);
      frame.command = subshell;
      wordStart = true;
    } else if (char === ")" && frame.parens.length > 0) {
      const closing = frame.parens.pop();
      if (closing === "subshell") {
        next();
        ended(frame);
      } else if (closing === "list") next();
      else add(char);
      wordStart = true;
    } else if (char === ")" && frames.length > 1 && frame.kind !== "backtick") {
      pop();
    } else if (char === "|" && text[i - 1] === ">" && /(?:^|[^\\])(?:\\\\)*>$/.test(text.slice(0, i))) {
      // A `>|` redirect's `|` splits no command, unless its `>` is escaped.
      add(char);
    } else if ((char === "&" && after === "&") || (char === "|" && after === "|")) {
      i++;
      next();
    } else if (char === "&" && !/[<>]/.test(text[i - 1]) && after !== ">") {
      next();
    } else if (char === ";" || char === "|" || char === "\n") {
      const endsBody = char === ";" && (after === ";" || after === "&");
      if (endsBody && openCase?.state === "body" && openCase.depth === frame.parens.length) {
        // The whole `;;`, `;&` or `;;&` ends the body.
        i += after === ";" && text[i + 2] === "&" ? 2 : 1;
        Object.assign(openCase, { state: "pattern", patternStart: true });
      } else if (char === "|" && after === "&") i++;
      next();
    } else {
      // A `>` where the text belongs to no command redirects none the caller sees.
      if (char === ">" && frame.skip) lost = true;
      add(char);
      wordStart = /\s/.test(char);
    }
  }
  return { found, held, closed: frames.length === 1 && quote === (heredoc ? '"' : "") && frames[0].braces === 0, lost, heredoc: fed, unsure, evaluates, loops };
}

/**
 * A command's words as the shell splits them: a quoted or backslash-escaped
 * space stays inside its word, and the quotes and backslashes are dropped, so
 * `node "/Users/Jane Doe/x.mjs"` gives `node` and `/Users/Jane Doe/x.mjs`.
 */
function shellWords(part) {
  const found = [];
  let word = "";
  let open = false;
  for (let i = 0; i < part.length; i++) {
    const char = part[i];
    if (/\s/.test(char)) {
      if (open) found.push(word);
      word = "";
      open = false;
    } else if (char === "'") {
      const end = part.indexOf("'", i + 1);
      const close = end < 0 ? part.length : end;
      word += part.slice(i + 1, close);
      open = true;
      i = close;
    } else if (char === '"') {
      open = true;
      for (i++; i < part.length && part[i] !== '"'; i++) {
        word += part[i] === "\\" && DOUBLE_QUOTED_ESCAPES.has(part[i + 1]) ? part[++i] : part[i];
      }
    } else {
      word += char === "\\" && i + 1 < part.length ? part[++i] : char;
      open = true;
    }
  }
  if (open) found.push(word);
  return found;
}

/**
 * The commands a shell line runs, as words with leading `NAME=value` settings
 * skipped: `cd /repo && FOO=1 gh pr view` gives `cd /repo` and `gh pr view`.
 * A `(` or `)` around a command's first word is dropped. A command `env`
 * runs comes after it, past its options and settings: `env -u HOME X=1 gh pr
 * view` gives `env -u HOME X=1 gh pr view` and `gh pr view`. Returns them as
 * `commands`, with `closed`, whether the caller can read the line whole: not
 * when it leaves a quote or a frame open, when a `>` redirects no command
 * (`lost`), when it holds an unquoted `()` anywhere, a function definition
 * or a heredoc operator that may sit in a comment or a quote, or ends at a trimmed delimiter line
 * (`unsure`), when it holds text the shell may evaluate at run time
 * (`evaluates`) or skips a setting holding a `$` or a backtick, when it
 * nests more than `MAX_ENVS` `env` commands, or when it yields no command
 * and is more than blanks and comments; with
 * `heredoc`; and with `substituted`, one flag per command, true when its
 * words held a `$(` or backtick substitution, lifted out as a command of
 * its own, whose output the shell splits into its words; a command left
 * with no words but such a substitution (`$(cat f)`, `X=$(cat f)`) stays,
 * empty and flagged, since the output may be the command. A process
 * substitution's `<(` or `>(`, and zsh's `=(`, is lifted and marks its
 * command too: it gives a file, whose text the command may run as code.
 * `settings` holds, one list per command, the leading `NAME=value` settings
 * skipped before it, `bare` the settings of a part that runs no command
 * (`a=1; true` gives `a=1`), `blank`, one flag per command, true when its
 * part held a quoted empty word (`''`), which `commands` leaves out though
 * the shell keeps it as a word, and `loops` says the line holds a `for`, `select`,
 * `while` or `until` loop. `commands` depends on neither `unsure` nor
 * `evaluates`.
 */
export function shellCommands(line) {
  let evaluatedSetting = false;
  let tooDeep = false;
  const bare = [];
  const command = (words, envs = 0) => {
    if (envs > MAX_ENVS) {
      tooDeep = true;
      return [];
    }
    const start = words.findIndex((word) => !SETTING.test(word));
    const settings = words.slice(0, start < 0 ? words.length : start);
    evaluatedSetting ||= settings.some((word) => EVALUATED.test(word));
    if (start < 0) {
      for (const setting of settings) bare.push(setting);
      return [];
    }
    const [first, ...rest] = words.slice(start);
    const name = first.replace(/^\(+|\)+$/g, "");
    if (basename(name) !== "env") return [{ words: name ? [name, ...rest] : rest, settings }];
    let run = 0;
    while (run < rest.length && rest[run].startsWith("-")) {
      run += ENV_VALUE_OPTIONS.has(rest[run]) || ENV_VALUE_FLAGS.test(rest[run]) ? 2 : 1;
    }
    return [{ words: [name, ...rest], settings }, ...(run < rest.length ? command(rest.slice(run), envs + 1) : [])];
  };
  const { found, held, closed, lost, heredoc, unsure, evaluates, loops } = commandTexts(line);
  const read = found.flatMap((part, at) => {
    const all = shellWords(part);
    // A quoted empty word (`''`) is a word to the shell, but `commands` leaves it out: `blank` says it was there.
    const blank = all.includes("");
    const named = command(all.filter(Boolean)).filter(({ words }) => words.length > 0);
    // A part with no command left but a substitution runs its output as one (`$(cat f)`): keep it, empty and flagged.
    return (named.length > 0 ? named : held[at] === true ? [{ words: [], settings: [] }] : [])
      .map(({ words, settings }) => ({ words, settings, substituted: held[at] === true, blank }));
  });
  const commands = read.map(({ words }) => words);
  const empty = commands.length === 0 && !/^(?:[ \t]*(?:#.*)?(?:\n|$))*$/.test(line);
  return {
    commands, substituted: read.map(({ substituted }) => substituted), settings: read.map(({ settings }) => settings), bare,
    blank: read.map(({ blank }) => blank),
    closed: closed && !lost && !unsure && !evaluates && !evaluatedSetting && !tooDeep && !empty, heredoc, loops,
  };
}

/**
 * What a shell line shows was used: each command's first word as a CLI, and
 * a skill whose own script a command runs.
 */
export function shellUses(line) {
  return shellCommands(line).commands.filter((words) => words.length > 0).flatMap(([first, second]) => {
    const script = INTERPRETERS.has(basename(first)) ? second : first;
    const skill = SKILL_SCRIPT.exec(script ?? "");
    const uses = [{ kind: "cli", name: first }];
    if (!skill) return uses;
    const [, plugin, name] = skill;
    return [...uses, { kind: "skill-script", name: plugin ? `${plugin}:${name}` : name }];
  });
}
