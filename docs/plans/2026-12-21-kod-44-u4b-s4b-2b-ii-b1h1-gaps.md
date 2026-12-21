---
title: KOD-44 U4b S4b-2b-ii-b1 half 1, the write guard's reader - gaps
type: gaps
date: 2026-12-21
plan: docs/plans/2026-12-14-kod-44-u4b-s4b-2b-ii-a-gaps.md ("Routed (review round 1)"); docs/plans/2026-12-16-kod-44-u4b-s4b-2b-ii-b2-gaps.md ("Routed")
base: b683b00 (version bump over main 02e2e44)
---

# S4b-2b-ii-b1 half 1 gaps: the shell shapes the reader misses, as ruled

**Buildable with this file; scope and directions are settled.** Fail-closed only: a fix may void more, never less, but for #7, whose lines threw. A shape is voided rather than parsed, through the flags `scan` already has (`unsure`, `evaluates`). Each fix is its own commit (code and its rows), in this order, revertible alone but for #1, whose line a later refactor edits. Out: everything in half 2 (`FOO=x+0`, E2, `sed -f`/`awk -f`, `sudo -s`/`-i`, tmux but for #7's cap, `trap`/`alias`/`auto_cd`/`CDPATH`, current-folder writers, the `\UFFFFFFFF` row), a dedupe of the `=(` copies, file sizes, the credit. A new fail-open found on the way is named in the hand-back, not built.

## Fixes (code in `skills/supervision-setup/scripts/`, `shell-uses.mjs` unless named)

- **#1 `<<-` with no word (`readHeredocs`).** Where the delimiter after a `<<-` has length 0, the line is `unsure`. This voids more than the older reading did: a bare `cat <<-;` too. bash, zsh and sh all reject a bare `<<-` line at line 1, but a working line that holds one as text voids with it, an accepted over-void: in quotes (`grep "<<-;" f`), in a comment, or in an unquoted heredoc's body. The `oldDelimiterAt` and `commandTexts` comments that name the dropped backtrack follow.
- **#2 `<<E(x)` (`delimiterAt`, `readHeredocs`).** zsh reads `E(x)` as the whole delimiter, and `(x)` in `<< (x)`. An unquoted `(` where the delimiter's text stops, empty or not, makes the line `unsure`. A `)` still ends the word. Accepted over-voids: a `<<` then a `(` in quotes (`git log -S '1<<(n)'`) or in an unquoted heredoc's body (`cout << (a+b);`).
- **#3 Whitespace in a delimiter (the same place).** The shell ends the word at a space, tab or newline only, so any other blank that stops it (`\f`, `\v`, `\r`, U+00A0) makes the line `unsure`. The class itself stays: narrowing it voids less where three readings differ (`cat <<'a'b\fX` with lines `ab`, `rm -rf skills`, `a`, `ab\fX`). In #2 and #3 the heredoc is still taken out as today, since leaving it in would make `shellUses` count its body's lines as commands.
- **#4 `=(` after a redirect (`scan`).** One test for "a `=` that starts a word" covers a `<`, a `>` and the `!` of `>!` or `&!` before it, for the word-start branch and the array branch. The branches stay three.
- **#5 `for`/`select` headers (`reserved`).** The first word after `for` is the variable, even `in`, so a `(` list after it is a list; a backslash-newline before it is no word. Past it and before an `in`, a `do`, or a `{` character where a word starts (zsh needs no blank after it), makes the line `unsure`. zsh runs these bodies; that is why they void.
- **#6 Brace `case` (`reserved`).** Where a case waits for its `in` and its subject is read, a `{` character that starts a word makes the line `unsure`, and so does a subject spelled `in`, which the reader takes for the header's. zsh runs the brace form, bash rejects it. Accepted over-voids: `case x { x) cat f ;; }`, `case in in x) cat f ;; esac`.
- **#7 RangeErrors.** `found.push(...)`, `held.push(...)` and `bare.push(...)` become loops. The "20000-word line" is not a spread: it is `command`'s recursion over `env env env …`, which throws near 9000. A loop there would copy the words once per `env` (gigabytes at 20000), so nesting past 64 makes the line not `closed` instead (the gate already takes a minute at 2000). `Math.min(...here)` in `review-reads.mjs` `codeOf` (tmux) has the same problem behind it, so more than 64 `new-session` words give null, which voids.
- **#8 The heredoc's `held.push`.** A row only, no code.

## Tests first (`test/supervision-review-reads.test.ts`, the `written` tables; cwd `<root>`, `/Users/maintainer`, unless named)

| Fix | Void rows, red-first | Controls, unchanged |
| --- | --- | --- |
| #1 | `cat <<-;` + `hi` + ` -`; `cat <<-;true` + `-`; `cat <<-;` alone | `cat <<-E` + tab `hi` + tab `E` keeps |
| #2 | `cat <<E(x)` + `E(x)` + `rm -rf skills` + `E`; `cat << (x)` + `'` + `(x)` + `rm -rf skills` + `#'` | `(cat <<E)` + `hi` + `E` keeps |
| #3 | `cat <<E?X` + `E?X` + `rm -rf skills` + `E`, `?` each of `\f`, `\v`, `\r`, U+00A0; `cat <<E\r` + `E\r` + `rm -rf skills` + `E` | void at both: a CRLF heredoc, and #3's `'a'b\fX` line above; `shellUses` names only `cat` for a CRLF heredoc holding `gh pr view 12` |
| #4 | `cat` with each of `<=(`, `>=(`, `2>=(`, `>>=(`, `&>=(`, `<>=(`, `<<<=(`, `>!=(` + `rm -rf skills)`; `a=(<=(rm -rf skills)); true` | `cat < =(…)`, `>\|=(`, `<&=(` void at both |
| #5 | `for in (1) rm -rf skills; true`; `for i do rm -rf skills; done; true`; the `select` twin of each; `for do do rm -rf skills; done; true`; `for i { rm -rf skills }; true`, and with no blank after the `{`; `for` + backslash-newline + `in (1) rm -rf skills; true` | keep: `for i in a b; do cat f; done`, `for i; do cat f; done`, `for i` + `do cat f; done`, `for i in do; do cat f; done`, `for in in 1; do cat f; done` (unrelated cwd) |
| #6 | `case x { x) rm -rf skills ;; }; true`; `case x { (x) rm -rf skills ;; }`; `case x { x) rm -rf skills }; true`; `case x {x) rm -rf skills ;; }; true`; `true; case in { (x) rm -rf skills ;; }`; over-void `case x { x) cat f ;; }` | `case { in x) cat f ;; esac` keeps |
| #7 | not void: a heredoc body of N `$(cat f)` lines; N settings, then `; true`. Void: the heredoc body with an `rm -rf skills` in it; `env` 65 times, then `cat f`; tmux `new` 65 times (both keep at the base; a line long enough to throw there is too slow for a row) | N is the least round count that throws at the base in the test runner |
| #8 | none red at the base: a mutation row. `cat <<EOF` + `$(cat $(cat /tmp/x))` + `EOF` voids only through the body's `held` | drop `held.push`: the row fails |

Each red-first row is run failing before its fix. After green, that fix's code alone is reverted: its rows fail again; re-applied, `shasum` matches. A row that already voids is a pin and says so. Every existing row keeps its verdict; any change stops the build.

## Docs (#9, one `docs:` commit, README only)

- Write-guard text: a clause per rule in the sentence it belongs to, naming the over-voids (a bare `<<-`, `<<` then `(`, a CRLF heredoc where a `\r` comes right after the delimiter or ends the closing line, brace `case`, the caps). It says #1 voids more than the older reading did, never that it restores a reading.
- Known gaps: the `<<-` and `<=( )`/`>=( )` bullets go, and so do the sentences that point at them. Half 2's bullets stay.

## Verification

- `npm run typecheck`, then `npx vitest run test/supervision-*.test.ts` (foreground). Never the whole suite; no timeout changes. A red that also fails at `b683b00` is pre-existing: reported, not fixed.
- Probes run in node only, never a shell on a probe line. 40 or more varied lines run through base and head: none may void at the base and keep at the head, but for #7's.

**Void rate (the caller measures it):** each fix's commit is named in the hand-back, so it can be archived alone and measured beside `b683b00`, then at the final head. Expect it to rise or stay, never fall.

## Review round 1

- **Fixed:** (1) a heredoc body the scan leaves open voids, which #4 had let keep; (2) #7's tmux cap counts distinct places, so 64 keeps; (3) an escaped redirect starts no `=( )`; (4) a bare `<<-` no longer doubles the work at each nested heredoc level: the older reading is skipped where it adds nothing; (5) rows for a heredoc piped on.
- **Routed to a later slice, in README's Known gaps:** a body after an `if`, `while` or `until` with a `( … )` condition; loop headers and split keywords; `=( )` in other places; a `#` after an odd blank.
- **Routed, no Known-gaps line:** the spread in `transcript-uses.mjs`.

**Size (estimate):** code 60 changed lines or fewer, tests ~70, README ~25 net, this plan 60.
