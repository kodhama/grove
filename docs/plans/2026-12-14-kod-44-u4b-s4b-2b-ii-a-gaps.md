---
title: KOD-44 U4b S4b-2b-ii-a, the write guard's code fail-opens - gaps
type: gaps
date: 2026-12-14
plan: docs/plans/2026-12-11-kod-44-u4b-s4b-2b-i-gaps.md ("Routed, as ruled"); docs/plans/2026-12-08-kod-44-u4b-s4b-2a-gaps.md (E1, `print -f`); docs/plans/2026-12-06-kod-44-u4b-s4b-1b-ii-b1-gaps.md (E1)
base: 4e512f4 (version bump over main 6c85814)
---

# S4b-2b-ii-a gaps: ten code fail-opens closed, as ruled

**Buildable with this file; the rulings are settled.** Fail-closed only: each fix may void more, never less, and adds no credit rule (#1, #2 and #10 make `shellUses` read commands that do run, so those can now count as uses; the receipt rows must keep their verdicts); where the reader cannot be sure of a grammar, it voids. Each fix is its own commit (code and its rows), in this order, so each can be snapshotted alone. Out: E2, `sed -f`/`awk -f`, `held.push`, current-folder writers after an uncounted move, the row and docs leftovers of 2b-i's re-check (#8's three are the only 2b-i items here), the `test`/`[` narrowing, GRO-93, GRO-94, the credit.

## Fixes (code in `skills/supervision-setup/scripts/`)

(The Fixes text below predates review round 1, which revised #2, #8, #9 and #10; the Review round 1 section has what changed.)

- **#1 Array-position substitution (`shell-uses.mjs` `scan`).** Before the array branch swallows it, a `<(`/`>(`, or a `=(` that starts an array word, pushes a `lifted` substitution, so its text is scanned as commands and its command is `substituted`. `$(` and backticks already open before the array branch: pin rows only.
- **#2 Heredoc delimiter, read whole (`readHeredocs`, `HEREDOC`).** The regex finds only the operator; a reader takes the word after it to unquoted blank or `;&|<>()`, removing quotes and backslashes (`true"X"` is `trueX`, `'a'b` is `ab`, `\true` is `true`, `''` is empty: its body ends at the first empty line). Any quote or backslash makes the body literal. An unclosed quote, a `$`, a backtick, a backslash-newline or a leading `#` is unsure: `unsure`, so the line voids.
- **#3 Array-subscript settings.** The scan drops an array's words before `review-reads.mjs` sees them, so the flag lives in `scan`'s array branch: an array word starting with an unquoted `[` sets `evaluates` (as an array's `$` already does), and the line voids, as `x[i]=1` does through `EXPANDS`. Covers `arr=(…)`, `arr+=(…)` and declaration forms.
- **#4 E1, integer specials (`review-reads.mjs` `lineWrites`).** Source: zsh `Src/params.c` (`special_params` integers; `MAILCHECK`, `KEYTIMEOUT`, `LISTMAX` made integer at start), zsh/datetime's `EPOCHSECONDS`, zle's widget integers, plus the ruling's `PERIOD`, `TMOUT`. The list cannot be complete (modules, a startup file's `typeset -i`), so the fallback is taken too: an all-caps `NAME=value` or `NAME+=value` whose value holds a character outside `[A-Za-z0-9_./:@,+=%-]` voids. Tested, as narrowed at b727307, on: any word or setting that assigns a listed name, followed by `=`, `+=` or `[`, after any leading `-<letters>` (`SECONDS+=x`, `export LINES=x`, `printf -vSECONDS`), a part's settings with no command (`shellCommands` returns them as `bare`) among them; a listed name alone only in a word a command assigns by name (any word after `read`, `vared`, a `typeset`-family command or another builtin on the gate's list that sets a named parameter, `printf`'s or `print`'s `-v` name, `getopts`' name, `foreach`'s variable, a `zparseopts` spec's array), so `read SECONDS` voids and `echo SECONDS` and `git status` do not; and the fallback over settings, leading assignment words and a typeset's words. Residue: an unlisted integer assigned a bare name (`FOO=x`) keeps the read, and so does a listed name given by bare name to an assigner off the gate's list; voiding every all-caps setting holding a letter is the maintainer's call.
- **#5 `private`.** `TYPESETS` gains it, so `runsFrom` and the `-i`/`-E`/`-F` test reach it.
- **#6 Escaped conversions (`evaluatesArithmetic`).** A format also counts as numeric when, after printf's escapes are applied (`\NNN`, `\0NNN`, `\xHH`, `\uHHHH`, `\UHHHHHHHH`, `\\`, `\a`…`\v`, `\e`), it matches `NUMERIC_FORMAT` or holds a `*` inside a conversion (an evaluated width or precision); when a backslash falls inside a conversion (`%`, flags, width, precision, then `\`); or when it holds an escape the reader cannot resolve.
- **#7 `print -f` last-wins (`formatAt`).** Every `-…f` word gives a format, attached or the next word; each is tested.
- **#8 Leftovers from 2b-i (`codeOf`, `shellCommands`, `onlyMoves`).** (a) an `env -S` string whose first split word starts with `-` voids; (b) `shellCommands` returns `blank` per command (its part held an empty quoted word), and a `CODE_RUNNERS` run on such a command voids; (c) a move with any operand holding `<` or `>` is not a pure move.
- **#9 Attached short options (`withValues`).** A word `-<letter><more>` also yields each of its suffixes from the third character on, since getopt lets a value follow grouped flags (`-uo<path>`), for every test `withValues` feeds (accepted over-void: `-n5` tested as `5`, `-xvf` as `vf` and `f`).
- **#10 zsh short `for` (`scan`).** In a `for`/`select` header with no `in`, the `(` list's close starts a command (the body). `loops` is already set; an unreadable header voids through the existing `closed`.
- **Header comments** of every function above follow the code.

## Tests first (`test/supervision-review-reads.test.ts`, the `written` tables; `<root>` stands for `/Users/maintainer`)

| Fix | Guarding rows (cwd `<root>` unless named) | Kind |
| --- | --- | --- |
| #1 | void: `a=(<(rm -rf skills)); true`, `a=(>(rm -rf skills)); true`, `local a=(=(rm -rf skills)); true`; cwd `/tmp`: `a=(<(touch <file>)); cat /dev/null`; pins: `a=($(rm -rf skills)); true`, backtick form | red-first; pins |
| #2 | void: `cat <<true"X"` + `trueX` + `rm -rf <root>/skills` + `true`; `cat <<'a'b` + `ab` + `rm -rf <root>/skills` + `a`; `cat <<t\rue` + `true` + `rm -rf <root>/skills` + `t`; `cat <<''` + `'` + an empty line + `rm -rf <root>/skills` + `#'`; pin: `cat <<\true` + `true` + `rm -rf <root>/skills` + `true` | red-first; pin |
| #3 | void, cwd `/tmp`: `read x < f; arr=([x]=1)`, `arr+=([x]=1)`, `typeset -a arr=([x]=1)`, `declare -A m=( [k]=v )` | red-first |
| #4 | void, cwd `/tmp`: `read x < f; SECONDS=x`, `RANDOM=x`, `SECONDS=x true`, `export LINES=x`, `read SECONDS < f`, `SECONDS+=x`, `SECONDS+=x true`, `printf -vSECONDS %s x`, fallback `FOO='x y'; true` | red-first |
| #5 | void, cwd `/tmp`: `read x < f; private -i y=x` | red-first |
| #6 | void, cwd `/tmp`: `read x < f; printf '%\144' x`, `printf '\045d' x`, `printf '%\x64' x`, `printf '%.\052s' x y` | red-first |
| #7 | void, cwd `/tmp`: `read x < f; print -fabc -f %d x`, `print -f %s -f %d x` | red-first |
| #8 | void, cwd `<root>/work/sub`: `env -S '-C .. rm -rf ../skills'`, `env '--split-string=--chdir=.. rm -rf ../skills'`; cwd `<root>`: `env -a '' -S 'rm -rf skills'`, `tmux -T '' new-s 'rm -rf skills'`; cwd `<root>/a/b/c`: `for i in 1 2 3; do cd ..; done; cd .>x` (and `cd >x .`, `cd . 2>x` as pins) | red-first; pins |
| #9 | void, cwd `/tmp`: `curl -o<file> x`, `sort -o<file> f`, `cp -t<dir> x`, `sort -uo<file> f`, `cp -rt<dir> x`; not void: `sort -o/tmp/out f` | red-first; pin |
| #10 | void: `true; for i (1) rm -rf skills`; cwd `<root>/a/b/c`: `for i (1 2 3) cd ..; rm -rf skills`; pin: `for ((i=0;i<3;i++)) cd ..; rm -rf skills` (voids through `((`) | red-first; pin |

Each red-first row is run and recorded failing before its fix; a row that already voids is kept as a pin and said so. After green, reverse-apply that fix's code diff alone: its rows fail again; re-apply and confirm the file checksums match. Every existing row keeps its verdict; any change stops the build.

## Docs (one `docs:` commit)

- **README** write-guard text: one or two sentences per rule above, naming the over-voids (`-n5`, an all-caps setting with a blank, a runner given `''`, an array word starting with `[`).
- **Known gaps:** remove the attached-short-option and zsh-short-`for` bullets; add short residue bullets: an integer special assigned by a `for` header, and an unlisted integer assigned a bare name.

## Routed (review round 0, not built here)

For the lead: zsh glob qualifiers that run code inside dropped text (`a=(*(e:'…':))`, a `for` list's `*(e:'…':)`), and bodies after a compound close (`{ …; } always { … }`, `if (true) { … }`). Each is a new fail-open class outside this slice's ruling; a Known-gaps bullet names them.

## Review round 1

Each fix is fail-closed against main `6c85814`: on no line does the head void less than main.

(Correction, S4b-2b-ii-b2: not quite, and the "main's delimiter reading is kept" below is not in full. #2 (4e64d43) dropped main's `<<-` backtrack, which read the `-` as a delimiter, so a read such as `cat <<-;true` with a line `-` after it, or `cat <<-;` with the lines `hi` and ` -` after it, voided at main and keeps the read at the head (`cat <<-;` alone keeps it at both). Each is a syntax error at line 1 in bash, zsh and sh, so nothing runs. Restoring the backtrack goes to S4b-2b-ii-b1; README Known gaps names it.)

| Finding | Fix | Commit |
| --- | --- | --- |
| P1: #2 voids less than main, since its whole-word delimiter can end later than main's (`<<'a'b` with an `a` line), take a blank (`'a b'`, `a\ b`), be empty (`""`) or quote the body (`E"O"F`) | Main's delimiter reading is kept beside the new one: both readings' commands count, and the line voids when either does. An operator line that runs on past its delimiter, by a trailing backslash or an open quote, voids too, a root that predates main. Rows for `delimiterAt`'s unsure branches (a leading `#`, a trailing backslash, a backtick) | d020bda |
| P2: #10 voids less than main, since a line made only of a short `for` or `select` voided there (no commands) and now reads its body | The short list voids its line, and its body is still scanned; zsh's `foreach` with a `(` list voids too | d2a47b8 |
| P2: #9 misses non-letter flags in a group (`curl -4o`, `-#o`, `-s4o`, `-0o`, `wget -4O`) | The leading run takes letters, digits and `#`; a `/`, `=`, `.` or quote still ends it | 6ce166e |
| P2: #8(a) misses a quoted first word (`env -S '"-C" ..'`) | A split string whose first word, after optional quotes, starts with `-` voids | c9f3236 |
| Rows: the `UNPLAIN_CAPS` fallback over a typeset's words and leading assignment words; `STAR_IN_CONVERSION` and `ESCAPE_IN_CONVERSION` each deciding alone; "pin" labels on #4 rows that were red at main | Tests only | b15e960 |
| Docs: this plan and the README | Docs only | the `docs:` commit after b15e960 |

## Routed (review round 1, not built here)

To b2b-ii-b or the lead:

- a 20000-word line throws a `RangeError` (it fails closed; availability only);
- whitespace delimiters (`\f`, U+00A0);
- `for i do cmd; done`;
- zsh's brace-form `case` body;
- the `UNPLAIN_CAPS` fallback leaves an arithmetic-operator value (`read x < f; FOO=x+0`) and lowercase integer names open, so an integer declared outside the special list keeps the read. Its code close goes to b2b-ii-b and must be closed or named before b3 (the lead's ruling); voiding wider is for the maintainer. A README Known-gaps bullet names it;
- the `\UFFFFFFFF` guard row;
- file size, and the third `=(` copy.

## Verification

`npm run typecheck`, then `npx vitest run test/supervision-*.test.ts` (foreground). Never the whole suite; no timeout changes. A red that also fails at `4e512f4` is pre-existing: reported, not fixed.

## Void rate (hand-back)

**2b-ii-a raises it, never lowers it.** The hand-back names each fix's commit, so the lead can `git archive` each alone and run `void-rate.mjs` on the b1 corpus and cutoffs beside `4e512f4`. #4 is two commits: a6a1916 and b727307, which narrows its bare-name test. The review round 1 fixes are listed in the Review round 1 table above. Measure at the final head too, beside `4e512f4`.

(Added in S4b-2b-ii-b2: two fixes are corrected pairs, measured as pairs: #2 is 4e64d43 then d020bda, and #10 is 979218f then d2a47b8, since review round 1 found the first of each voiding less than main on some lines. The hand-back also compared reads one by one (newly voided, no longer voided), not by count alone: from 4e512f4 to b727307 and on to the final head 8ec0444, 0 and 0 at both cutoffs, 82 of 733 voided (the a6a1916 step voided 9 more, through `git status`, until b727307).)

**Size (estimate):** code ~150 lines, tests ~60, README ~30 net, plans ~60. (Actual, `6c85814..7df45d3`: code +387/-63 with comments, tests +138, README +74/-18, plans +86.)
