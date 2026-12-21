# grove

**Agent supervision skills for Claude Code and Codex, shipped as one plugin
and installable with the kodhama CLI.** A project lead runs an epic, a defect
run or a task given as plain intent, and starts one story worker per story, or
carries a small one-story task itself as its worker; each worker carries its
story to a pull request ready for review. Neither merges: the maintainer
approves every merge.

## The skills

| skill | what it does |
| --- | --- |
| `project-lead` | Leads one epic, defect run or plain-intent task: gets its shape approved, starts the workers, carries decisions, accepts each hand-back on its evidence. Never writes the code, unless it carries a one-story intent run itself as that story's worker. |
| `story-worker` | Carries one story or defect to a pull request ready for review, through its routing table, with a review by someone other than itself. |
| `supervision-setup` | Binds a level skill's routing table to the performers this session can invoke, and writes the session's bindings file. Ships the receipt checker. |
| `session-restart` | Restarts a session at a quiet point from a handoff, in place in its own pane when it can. |
| `context-gauge` | Reads the session's context as a share of its model's window. |

A host lists each as `grove:<skill>` from the plugin, or as the bare
`<skill>` from a kodhama install. Setup matches the part after the last `:`,
so a routing table that suggests `story-worker` binds it unchanged.

## Install

Install once per machine, at user scope, on each host you use.

**With the kodhama CLI**, which reads `kodhama.json` at this repo's root and
installs the newest `vX.Y.Z` tag into both hosts' skills folders
(`~/.claude/skills/` and `~/.agents/skills/`):

```sh
npx -y github:kodhama/stewards install grove
npx -y github:kodhama/stewards check grove
```

The CLI refuses while grove is enabled as a plugin; `install grove --migrate`
takes the plugin enables out first and keeps a receipt for rollback.

**As a plugin**, until the plugin packaging is retired:

**Claude Code:**

```sh
claude plugin marketplace add kodhama/grove
claude plugin install grove@grove
```

**Codex:** register grove as a user-level git marketplace in
`~/.codex/config.toml`, and enable the plugin:

```toml
[marketplaces.grove]
source_type = "git"
source = "https://github.com/kodhama/grove.git"

[plugins."grove@grove"]
enabled = true
```

An install reaches new sessions only: start a fresh one after installing.

**A bare copy the kodhama CLI installed is not a clash.** A skill listed both
as `grove:story-worker` and as a bare `story-worker` whose folder carries the
CLI's marker is one skill to setup, which binds the bare copy on a first setup
and keeps a restarted session's earlier binding. Whether Codex lists a plugin's
skills qualified, which the rule needs, is not yet observed. Any other bare
copy, one you placed by hand, still clashes, and setup binds that operation by
discovery: remove it first.

## Updating

A merged version bump reaches an install only when the install updates, and,
like an install, an update reaches new sessions only: start a fresh one after
updating.

**A kodhama install** moves to the newest tag:

```sh
npx -y github:kodhama/stewards update grove
```

**A plugin install, Claude Code:**

```sh
claude plugin update grove@grove
```

**A plugin install, Codex:**

```sh
codex plugin marketplace upgrade grove
```

This refreshes grove's marketplace copy and reinstalls the enabled plugin from
it; a new Codex session also runs the same upgrade in the background when it
starts. This was read from Codex's source at codex-cli 0.160.0, not yet run.

## Adopt it in a repo

- **Routing overrides** go in `.agents/routing-overrides/<skill>.toml`, one
  per level skill you override. An override replaces an operation's
  `performers` and `fallback`, nothing else, and it names only operations
  its table has: setup stops on any other. Some operations have no default
  performer, because their performer is your repo's own. `story-worker`'s
  `document-change` is one: name the skill that keeps your reference,
  architecture and design docs. With none named, and none that setup finds,
  the worker updates the stale docs itself: the ones your project instructions
  name, or, where they name none, the reference, architecture and design docs
  your repo keeps. Add the line only once every machine and host runs a grove
  that has the operation: an older table lacks it, and setup stops there.
  The work-tracker operations are the others, and your overrides name your
  tracker's tools:
  - `story-worker`: `post-work-note`;
  - `project-lead`: `post-work-note`, `read-work-notes`, `file-stories`,
    `find-work-items` and `update-work-item`;
  - `session-restart`: `post-work-note` and `read-work-notes`, which only
    its new-session path uses.
- **Ignore session state:** add `.context/supervision/` to `.gitignore`.
  Bindings and handoffs name transcript paths under a real home directory.
- **Pull request bodies:** a story's pull request carries a `Capture:` line
  and a `Docs:` line, each once, at the start of a line of its own. The
  receipt check fails a hand-back whose saved body lacks one, so keep a bot
  that rewrites bodies from dropping them. A pull-request template may hold
  each line once, with a placeholder in angle brackets for its value: the
  check fails it until it is filled in. Name the command that saves a body to
  a file in your project instructions.
- **Project instructions** (`AGENTS.md` or your harness's equivalent) name
  your review loop, the checks that must pass, how a pull request links its
  work item, which docs a change keeps current, and the footer an agent signs
  its comments with. The skills read them there.

## What the routing tables expect

Every performer a table suggests is a suggestion. When it is absent, setup
binds the operation's fallback, and the hand-back says so. Grove declares no
plugin dependency.

- **compound-engineering** (plugin): planning, building, simplifying, review,
  commit and pull request, PR feedback, learning capture and handoffs
  (`ce-plan`, `ce-work`, `ce-code-review` and the rest). Without it, each of
  those operations runs its fallback: the session does the step itself from
  the table's instructions, and still never reviews its own work. A story
  that is not a defect is always planned: its receipt names the plan it was
  built from, which is a plan file in its pull request (the planner's, or the
  worker's own where no planner is bound), the plan unit the story came from,
  or both.
- **Reviews:** story-worker's `review` binds `ce-code-review` first, then
  the native single-pass reviewer, and runs on every change. Its `doc-review`
  binds `ce-doc-review`, in place of `review`, for a docs-only change: every
  changed path is a markdown file, and none is a skill's file, an agent
  instruction file or a plugin manifest. A manifest change that touches only
  its version is ignored.
- **herdr** (CLI): starting and messaging sessions in panes, and the in-place
  restart. **A project lead needs it:** `start-worker` is required and has no
  fallback, so a lead's setup stops without herdr. A worker without it still
  hands back through its harness's own messaging where it has one, and by
  work note where it has none; its restart takes the new-session path.
  Every herdr call goes through the pane-tool adapter (below).
- **Your work tracker**, through your overrides: posting a work note is
  required at both levels, and a lead also needs to read them.
- **Your knowledge-base skill**, through your override: `document-change`
  updates your reference, architecture and design docs at the completion
  checkpoint, when a change adds a module, a data shape, a contract, a
  dependency or a design change. It is optional. Without it the worker
  updates those docs itself, and the receipt says the step ran by fallback.
- **Node 24, or 26 and newer** (`package.json`'s `engines`) runs the receipt
  checker, which uses `node:fs`'s `globSync`. **jq** runs the restart scripts,
  the pane-tool adapter and the context gauge, and the adapter also needs
  **perl**, to bound each call. The merge gate's sources
  (`skills/supervision-setup/scripts/gate-sources.mjs`) need **git 2.39 or
  newer** (for `git patch-id --verbatim`) and an authenticated **gh**.

## The pane-tool adapter

**Grove reaches a pane tool only through one script**:
`skills/supervision-setup/scripts/adapter/<tool>.sh`, named after the tool's
binary. herdr is the only implementation today, `herdr.sh`. Callers name an
operation (`self`, `list`, `find`, `get`, `workspace-list`, `read-screen`,
`prompt`, `wait`, `launch`, `resume`, `rename`, `close`, and a few the herdr
backend marks unsupported) and read neutral JSON back, never the tool's own
output.
`interface.md` beside it is the contract: each operation's arguments,
output, exit codes and herdr command.

- **The binding picks the backend.** A pane-tool binary bound as
  `/path/to/<tool>` is served by `<tool>.sh`. A binary with no file there has
  no adapter, and session-restart takes the new-session path with
  `no adapter for <binary>`.
- **Adding a backend** is one new `<tool>.sh` that implements the same
  operations and output, and one binding to its binary. No caller changes.
  An operation the tool cannot serve exits 5, and a field it cannot tell is
  `null`, which callers read as unsafe.
- **A script outside grove** runs the adapter by its path, with no grove skill
  involved:
  `<grove>/skills/supervision-setup/scripts/adapter/herdr.sh --bin <herdr> get <pane>`.

## The lease

**One live session per agent** (the clusters spec, §5.4 steps 2 and 3):
`skills/supervision-setup/scripts/lease.mjs`. No skill calls it yet; the
resume that does is a later unit.

- **The claim** is one JSON file, never committed, at
  `<home>/.kodhama/grove/local/<name>/claim`:
  `{"state": "pending|live", "nonce", "resumer", "boot", "expires", "pane", "session"}`.
- **`acquire`** creates it exclusively as `pending`, with a fresh nonce, this
  boot's id and a 10-minute expiry. It takes over, by compare-and-swap on the
  whole claim it judged (not only its nonce, which adoption keeps), a claim
  from an earlier boot, an expired `pending` one, or a `live`
  one whose pane is gone or holds another session. A `live` claim whose
  session runs, an unexpired `pending` one, and anything it cannot judge are
  left alone and reported.
- **`adopt`** turns `pending` into `live` before any work, recording the
  session's pane and session id. It stops the session on a nonce that does
  not match, a claim from an earlier boot (the resumed session takes the new
  nonce), an expired `pending` claim, or a lease another session already holds
  live in another pane. The same pane with a new session id, as after an
  in-place restart, rebinds the live claim to it. **`release`** deletes the
  claim on a clean exit, while it carries the session's nonce and, once
  `live`, its session id: after an in-place restart the cleared session's
  late release leaves the lease its successor holds.
- **`checkPaneReuse`** runs right before a send to a restored pane: its name
  and session id match the restart record, it is unfocused and idle or done,
  its transcript shows no open dialog, and its input line is empty. Any
  mismatch is quarantined: nothing is sent and no second session starts.
- **The boot id** is `kern.bootsessionuuid` on macOS and
  `/proc/sys/kernel/random/boot_id` on Linux.

## The review read

**A review records what it read**, so a merge gate can later tell whether
the last review read a pull request's final head (KOD-44). The receipt
check lists it; later units of that plan build the gate on it.

- **The read command** is the reviewer's first call, run alone:
  `node <supervision-setup folder>/scripts/review-read.mjs --checkout <dir> --from <commit>`,
  with the script's absolute path (the merge gate trusts no relative one,
  and it treats a `~` path as relative: the record keeps the path as typed).
  `<from>` is the base branch as just fetched (the remote-tracking ref, not
  a local branch that may be stale) for a full review, or the last reviewed head
  for a re-check. It prints `head <sha>`, `status <n>` (0 is a clean tree)
  and `base <sha>` (the merge-base of HEAD and `<from>`), all three or none.
  The reviewer then names that base, by its commit id, to the review
  performer (`base:<sha>` for `ce-code-review`).
- **`review-reads.mjs`** reads, from the listed transcripts, their subagents,
  the Codex rollouts they started and any rollout named by path, one record
  per review call: the head, clean flag and base of the last read before it
  in the same file, whether the call's args name that base (`baseNamed`, by
  hex commit ids only), and whether its context was fresh. On Claude Code
  the read counts only once its `tool_result` lands in a `user` record; on
  Codex, only once its command execution completes. A fork excludes copied
  calls and reads. A Claude fork keeps only the records after the replayed
  `Agent` call its sidecar's `toolUseId` names; a fork sidecar with no
  `toolUseId`, or one no replayed `Agent` call matches, supplies no review
  evidence (fail closed). A Codex fork drops records below its own
  metadata's `subagent_history_start_ordinal`; one with a missing or
  invalid start ordinal, or any record without a valid ordinal, supplies no
  review evidence. A hex token longer than a full SHA makes `baseNamed`
  false. Each record carries its resolved transcript path as `thread`;
  duplicates by thread, time, skill and args are removed, the not-fresh one
  surviving when they disagree, and records sort by parsed time. Unknown
  times remain visible, after the timed records, and the merge gate credits
  none of them (`no time recorded`). A Codex fork
  reached as a child inherits the freshness of the thread that started it.
  A rollout named by path and read on its own is fresh only as one
  `codex exec` run, so a named fork read on its own never is. A named fork
  listed beside its fresh named parent is read inside that parent's walk
  and inherits its freshness. A transcript or rollout that cannot be found
  is reported as missing, never skipped.
- **The receipt check lists every review.** For an operation the routing
  table marks `fresh_context`, it prints one `used` line per review that
  could credit it, rather than one per operation: those a handoff carries
  first, then each fresh-subagent call in time order. Each line ends in what
  that reviewer read and the call's arguments, as one JSON string:
  `…; read <head> from <base>; args "base:<sha>"`, with `(dirty tree)` after
  the base when the tree was not clean. Each part is set on its own: the
  read is `read: none recorded` when the reviewer ran no read command first,
  and the args are `args none` for a call with none, or `args unknown` when
  the check found no record of the call. A run of the review skill's own
  script gets a line, with neither part, only when no review call credits
  the operation. A handoff carries every such line, with its read and args.
  The operation's verdict and the exit code are unchanged.
- **The receipt check holds an earlier hand-back's failing lines.** On a
  hand-back that comes back, `--earlier-check <path>` reads the check the
  earlier receipt pasted, saved under a `## Receipt check` heading, each line
  from the start of its line. Each operation whose line there was
  bound-but-unused, attempted-failed, no evidence or itself moved off failing,
  and that now reads `not reached`, `by fallback` or `unavailable`, or is no
  longer in the bindings, prints one line in place of its usual one,
  `<table/op>: moved off failing: was <earlier state>, now <the usual line's
  tail>`, and fails the check, whatever `--not-run` says. One still failing
  keeps its usual line; one now `used` passes. The header names the file and
  how many failing lines it read, and the summary counts the moved ones. A
  file that is missing, holds an operation line that names no state the
  check prints (a failing state cut short, say), or holds no operation line
  under its heading, the flag given twice, or a path holding a line break
  exits 2, before any transcript is read. `--handoff` is
  unchanged: it carries only `used` lines, so a restart's handoff never
  triggers this.

## The merge gate

**The gate checks one pinned pull-request head.** Run
`node skills/supervision-setup/scripts/merge-gate.mjs --pr <owner/repo#n> --head <sha> --bindings <path>`.
It reads live pull-request state through `gh`, history from the local
checkout through git, and the reviewers' transcripts the bindings files
list. The doc-review condition arrives in a later unit: **a pull-request
check currently never exits 0**, even when every checked condition passes.

`merge-gate.mjs` runs on every load, including when a wrapper imports it:
it then parses the wrapper's own arguments and sets the wrapper's exit code.
Import `main` from `merge-gate-checks.mjs` for an injected runner without
starting the command; `main` returns the exit code and does not set
`process.exitCode`, so a wrapper must exit with what it returns. The other importable commands use the runtime's entry
flag or compare the realpaths of both the command and module; a missing
path is treated as an import.

| Argument | Meaning |
| --- | --- |
| `--pr <owner/repo#n>` | Required; a positive pull-request number. Owner and repo use letters, digits, `_`, `.`, or `-`. |
| `--head <sha>` | Required; a full lowercase 40- or 64-character hex commit id. Every commit-specific read uses this head. |
| `--bindings <path>` | Required at least once; repeatable: the worker's, any taken-over worker's, and the lead's own. Each is read as JSON before any process runs; a file that cannot be read, or whose `skill` is neither `story-worker` nor `project-lead`, exits 2 with `merge-gate: --bindings <path> is not a worker's or a lead's bindings file`. |
| `--receipt <path>` | Optional readable story receipt. Its single `Shipped revision:` line must give 7 to 40 hex characters as its first token, a case-insensitive prefix of `--head`. |
| `--carried <path>` | Optional handoff whose `## Receipt check` section carries a worker's review lines, read before any process runs. |
| `--codex-rollout <path>` | Optional, repeatable Codex CLI rollout holding a review. Such a run, and every thread under it however the gate reaches it, is only ever a re-check. No local Codex record is credited yet: each fails `base not named`, or a skill-file reason before it. |
| `--bot <login>` | Optional, repeatable automated reviewer. Matches logins ignoring case and a trailing `[bot]`; for example, `--bot chatgpt-codex-connector`. There are no aliases: `--bot codex` does not match that connector. |
| `--bot-unavailable <name>:<reason>` | Optional, repeatable exemption with a non-empty reason on one line. The name is a login, matched as `--bot` matches; it cannot also be passed with `--bot`. |
| `--checkout <dir>` | Optional git checkout, also where `gh` runs; defaults to the working directory. |
| `--help` | Prints usage and exits 0 only when given alone. |

The report prints these lines in order, checking every condition even when
another fails. Every printed GitHub or process value uses JSON escaping,
plus escapes for all remaining Unicode control and line-separator characters,
including U+2028, U+2029 and U+0085. Check names, bot names and thread paths
also have surrounding quotes.

- `head: pass ...` or `fail ...`: the pull request is open, its live head
  equals `--head`, and the receipt's shipped revision agrees when given.
  A merged pull request fails with `the pull request is merged`; one closed
  without merging fails with `the pull request is closed`.
  The receipt is checked even when the live head cannot be read; a mismatch
  still fails, with the live-read error included on the head line.
- `ci: pass <n> checks passed on <sha>` or `fail ...`: every check has
  completed with `success`, `neutral`, or `skipped`, and at least one
  concluded `success`. No checks, all-neutral, and all-skipped fail.
- `review: pass full review read <sha>` or `fail ...`: a full review read
  the head or an earlier commit on its first-parent chain. A review record
  is one call to a performer bound to `review` or `doc-review` in a
  worker's bindings, or to `review-before-merge` in a lead's, with the read
  command's `head`, `status` and `base` before it in the same transcript. A
  call listed by both a lead's and a worker's file is kept for each,
  whatever the `--bindings` order, and counted once. A
  namespaced call must name the bound performer exactly, so another
  plugin's same-named skill is not it; only a bare name, as a Codex skill
  read gives, matches the binding's unqualified name. It counts only when its reviewer was fresh (a call read as not fresh in any passed file is credited in no role), the call ran, the tree was clean,
  the call's arguments name the recorded base, its time parses, its
  performer is not bound by fallback, and its read command was a trusted
  `review-read.mjs`: by realpath the gate's own copy, or the one in the
  `supervision-setup` folder beside the skill folder that holds a bindings
  file's table, and with the same bytes as the gate's own copy (else
  `read script differs from the gate's copy`). Only `review-read.mjs`'s own
  bytes are compared, not those of the modules it imports, such as
  `entry.mjs`. A relative table path is
  found by walking up from the bindings file, as setup does; with none found,
  that file adds no trusted copy. So a read from an earlier plugin version's
  folder counts only when both hold: its script's bytes equal the gate's
  copy, and a passed bindings file names a table in that folder. After a
  plugin update moves the bound table to a new versioned folder, it fails
  (`read by another script`) once no passed bindings file names a table in
  the old folder (after setup re-runs), even while the old folder still
  exists. A relative script path is never trusted (`read by another
  script`): Node runs it from the reviewer's working directory, which the
  record does not hold, so run the read command by absolute path. The bytes
  are compared when the gate runs, which proves nothing of them when the
  read ran, and none of this catches a forged read: a transcript can be forged. A record is a full review when its base is the merge-base of its
  own head with the base branch and it is not from a `--codex-rollout` run
  or a thread under one; otherwise it is a re-check. While such a run has
  lost a thread it started, every Codex thread counts as under it.
  Where a record sits on the first-parent chain from the merge-base `M`,
  checked in this order: a reviewed head or base missing from the clone
  gives `reviewed commit <sha> is not in the clone`; a full review whose
  head is `M` or before it reads nothing and credits nothing
  (`reads nothing`), and a re-check there sits at `M`, where it links
  nothing; then a record sits at its own head when that is a chain commit;
  for a worker's record whose head is an ancestor of the final head but
  neither on the chain nor `M` or before it (a merged side branch), at the
  first chain commit whose cumulative `git patch-id --verbatim` from `M`
  equals its head's and whose tree is its head's; for a worker's full review
  whose head is off the head's history, as after a rebase before the first
  push, at the first chain commit whose cumulative patch-id from `M` equals
  the review's own from its merge-base and whose tree is `git merge-tree` of
  `M` and its head, that merge-base being their only one; a conflict places
  nothing. A re-check off the head's history and any lead's
  record, or its worker copy, never get patch-id credit. Otherwise a record credits nothing: an
  ancestor head with no placing match (patch-id and tree), or a lead's
  there, gives `only on a merged side branch`; a head off the history with
  no placing match, a re-check
  there, or a lead's there gives `not on the head's history`. A full
  review placed by patch-id adds `(patch-id match of <sha>)` to the line;
  indentation changes do not match. Every record from a `--codex-rollout`
  run, or from any thread under it, is a re-check, however the gate reaches
  that thread. No local Codex record is credited yet, since each fails
  `base not named`. Before that, it fails `skill file written before its
  use` when any record of its thread, up to the use, may have written
  anything under the folder of the SKILL.md it read (a patch or command
  naming a file under that folder, the folder or one above it, from its own
  folder or any folder a `cd`, `pushd` or `chdir` on its line moves to, other than a
  read-only `cat`, `head`, `tail`, `grep`, `rg --no-config`, `wc`, `ls` or
  `sed -n` line range, each allowed a `2>/dev/null` or `2>&1`, with no word
  holding a `$` or a backtick, which zsh can evaluate, as in `cat ${(e)x}`;
  any command whose words held a `$( )` or backtick substitution, since its
  output becomes words the gate cannot see, as in `rm $(cat f)` or
  `sed -n $(cat f) 1p SKILL.md`, or that is only such a substitution, whose
  output may be the command (`$(cat f)`), a choice that voids more than
  writes, as `echo $(date)` and `X=$(cat f)` do, and so does a process
  substitution's `<(` or `>(` or zsh's `=( )`, whose file may hold code, as
  in `sed -n -f <(…) x`, even one that only reads;
  `cd`, `pushd`, `chdir` and `popd` are not read-only; any other command on a line
  whose `cd`, `pushd` or `chdir` may reach the skill's folder or one above it, or goes
  where the gate cannot tell, or whose moves would give more than 64 folders
  to resolve from; an interpreter with a word holding the folder's path, its
  name or `SKILL.md`, as inline code can, or a shell's `-c` code that would
  void as a line of its own, up to three shells deep; a command that
  evaluates arithmetic, which can run code from a value read at run time:
  `let`, `integer`, `float`, zsh's `shift`, `return`, `exit`, `bye`,
  `logout`, `break`, `continue` and `repeat`, `test` and `[` (a
  fail-closed choice that voids more than runs: bash's and zsh's `test` and
  `[` do not evaluate an operand as arithmetic, while ksh's do), a
  `typeset`, `declare`, `local`, `export`, `readonly` or zsh's `private`
  given `-i`, `-E` or `-F`, or a `printf` or
  zsh's `print -f` whose literal format holds a numeric conversion such as
  `%d`, or `%ld` with a length modifier, with a word after it, a format
  attached to `-f` (`print -rf%d x`) or given to zsh's `printf` as an option
  it does not know (`printf -%d x`) included, and every `-f` of a `print`,
  since zsh uses the last, a format counting as numeric once printf's
  escapes are applied too (`%\144` is `%d`), as does one with a `*` width
  or precision so applied (`%.\052s`), a backslash inside a conversion, or
  an escape the gate cannot resolve, an accepted over-void, while a format
  that expands voids anyway; a command the gate cannot
  read, such as one with an unquoted `()`, a function definition or a heredoc
  it is unsure of, or on a line with text the shell may evaluate that no
  command holds: a `$` or a backtick in a `for` list, a `case` word, an
  array, an unquoted heredoc's body or a skipped `NAME=value` setting,
  arithmetic in `$((` or `((`, or a `[[` test; or one that runs text it
  cannot see: a heredoc's, `xargs`, or an interpreter given `-` or no
  script). The inline-code and arithmetic tests apply wherever a shell, an
  interpreter or an arithmetic command appears in a command's words, so a
  wrapper that keeps that command as its own word (`nohup`, `builtin`,
  `timeout 60`, `sudo`) hides neither test, and `echo bash -c x` voids as
  `bash -c x` would; so does a
  `printf` or `print -f` anywhere in the words, as `echo printf %d x`
  does. Code that a command runs as a string is read the same way as a
  shell's `-c` code, wherever the command sits in the words: `eval`'s
  words joined, every `env -S` (`--split-string`), every `-c` of `su` and
  `flock`, `watch`'s words, tmux's own `-c` and the command after tmux's
  `new-session`. Each runner's options are read by its own grammar, and
  where the gate cannot be certain of that grammar the command voids: a
  long option that starts the name of one that carries code is that option
  (`env --split`, `flock --comm`), as getopt takes a prefix; any other long
  option or a short letter the runner does not have voids; a tmux command
  name may be shortened (`new-sess`, `split-w`), and one that starts several
  pane-making commands voids; an `env -S` string holding a backslash or a
  `$` voids, since env applies its own escapes, and so does one whose first
  word, after optional quotes, starts with `-`, which env reads as its own
  option (`-C ..`, `"-C" ..`); a
  runner on a command holding a quoted empty word (`''`) voids, since the
  word shifts its options, an accepted over-void. Where the gate cannot tell
  that code or the folder it runs from, the command voids too: `su` with no
  `-c` or as a login (`su -`), `env -C`, a `-c` beside tmux's
  `new-session`, and tmux's `new-window`, `split-window`, `respawn-pane`
  and `respawn-window`, which run from a session's folder. A move is read
  wherever it sits in a command's words, so `builtin cd` and `noglob cd`
  move the shell too, and `echo cd x` adds a folder, an accepted
  over-void. A word holding `=` is also tested by its text after each `=`,
  so `dd of=<path>` and `--output=<path>` name their path, a word of short
  options by its text after each character of its leading run of option
  characters (letters, digits and `#`, ended by a `/`, `=`, `.` or quote),
  so `curl -o<path>`, `curl -4o<path>`, `curl -#o<path>`, `cp -t<dir>` and
  `sort -uo<path>` name theirs (`-n5` is tested as `5`, an accepted
  over-void), and so are the
  leading `NAME=value` settings of a command that is not read-only
  (`F=<path> python3 -c …`). A move the gate cannot count, on a line with
  a `for`, `select`, `while`, `until`, `repeat` or `foreach` loop, or in
  `eval`'s code, voids the line when any command that is not read-only has
  a relative word, as `for i in 1 2 3; do cd ..; done; rm -rf skills` does.
  Only a command that is nothing but a move is spared (`builtin`, `command`
  or `noglob`, the move, at most its one operand, no setting or redirect,
  so `cd .>x` is not), or an `eval`
  whose code is only such moves, so `rm -rf cd skills` after the loop voids
  too. A writer whose words are only options and absolute paths keeps the
  read (`touch /abs`, `cp --target-directory=/abs /abs`); in `rm -rf /abs`
  the grouped flags' tail `f` is still tested as a relative path, an
  accepted over-void; but a `key=value`
  word or a leading setting voids even when its value is absolute
  (`of=/abs`, `F=/abs`), since its text before the `=` is a relative
  word. An escaped `\<<`
  starts no heredoc, a `<<` inside an unquoted heredoc's body is text, so a
  `$( )` behind it is read, and zsh's `=( )` runs its commands where it
  starts a word, right after a redirect too (`<=(…)`, `>!=(…)`). A heredoc's
  delimiter is its whole word, quotes and backslashes removed (`true"X"` is
  `trueX`, `'a'b` is `ab`), any quoted part making the body literal, and
  one the gate cannot read (an unclosed quote, a `$`, a backtick) voids. So
  does one the shell may read longer than the gate: a `(` follows it
  (`<<E(x)`, all of it the delimiter in zsh), or it stops at a blank other
  than a space, a tab or a newline (a CRLF heredoc voids where a `\r` comes
  right after the delimiter, or ends the closing line). A `<<-` with no word
  after it voids as well, which is more than the older reading voided (a bare
  `cat <<-;` too); bash, zsh and sh each reject it. Accepted over-voids: a
  `<<` then a `(` in quotes (`git log -S '1<<(n)'`) or in an unquoted
  heredoc's body (`cout << (a+b);`), and such a `<<-` in either or in a
  comment. An unquoted body left open voids: a lone backtick or an unclosed
  `$(`, an accepted over-void, or a `$(` whose `)` a `case` or comment takes.
  The older reading of a delimiter (a bare word, or one wholly quoted, so
  `'a'b` is `a`) is kept beside it, and the line voids when either reading
  does; an operator line that runs on past its delimiter, by a trailing
  backslash or an open quote, voids too. A
  `<(`, `>(` or word-starting `=(` inside an array's words runs its
  commands, as `$( )` there does, and an array word that starts with `[`
  (`arr=([x]=1)`) is a subscript evaluated as arithmetic, so it voids, an
  accepted over-void for an associative key. Assigning a zsh integer
  parameter evaluates its value as arithmetic, so any word assigning one of
  zsh's integer specials (`SECONDS`, `RANDOM`, `LINES` and the others in its
  own table, with `=`, `+=` or a subscript) voids, and so does its bare name
  where a command assigns by name: any word after `read`, `vared`, a
  `typeset`-family command or another builtin on the gate's list that sets
  a named parameter,
  `printf`'s or `print`'s `-v` name, `getopts`' name and `foreach`'s
  variable, as in `read SECONDS`; `git status` and `echo SECONDS` do not.
  The test reads every command's words, read-only ones too, so
  `grep "status=" f` and `COLUMNS=200 git log` void, an accepted over-void.
  Since
  modules and startup files can add integers, an all-caps setting whose
  value is no plain literal path or string voids as well (`FOO='x y'`). In
  zsh's short `for i (1 2 3) cmd` (and `select`), the body after the list
  is read as a command, and the line counts as a loop; the list voids the
  line, as does zsh's `foreach` with its list, since a glob qualifier in it
  can run code. Three headers that hide their body void the line, even when
  the body only reads, an accepted over-void: a `for` or `select` with no
  `in` and a `do` or a `{` after its variable, no `;` or newline before it
  (`for i do …`), zsh's brace `case` (`case x { x) … }`), and a `case` whose
  subject is the word `in`. A line's length alone voids nothing, but more
  than 64 `env` commands inside one another, or more than 64 `new-session`
  words after a `tmux`, void. A skill may be
  read in chunks, so once a Codex call fails so,
  every Codex call before it in its thread that read the same skill file
  does too; a call whose skill file is unknown (a relative read with no
  cwd) matches every skill file.
  It fails `skill file not the bound performer's` unless that
  file is the bound skill's SKILL.md in the folder its binding's `source` names.
  With no full review the line is
  `fail no creditable full review of <head> (<n> review calls, none credited: <reason>, ...)`.
  A doc review is not credited yet.
- `coverage: pass <start>..<head> covered by <k> re-checks; <n> non-test lines since the full review`
  or `fail ...`: a full review's place is reached, a clean merge from the
  base branch right after a reached place is reached (two parents, one merge
  base, re-merging to its own tree; an octopus never is), and a re-check's
  place is reached when its base has the same tree as a reached place
  before it; a base that is only an ancestor of one links nothing.
  `<start>` is the furthest full review from which the head is reached,
  ties going to the later call, and the review line names it too, so it
  can be earlier than the latest full review; `<k>` counts the re-checks on
  the path with the fewest carried links, then the fewest re-checks, and
  `<n>` counts from `<start>`. With no such full review, the line judges the
  furthest one and the commits after its furthest reached place, clean base
  merges left out. It fails with
  `uncovered commits <sha>, ...`, or with
  `<n> non-test lines since the full review at <start>, 150 or more: a full review must come again`,
  on one line when both apply, or with `no full review to start from`.
  A listed transcript that is not found prints
  `could not check (<path> not found)` on both lines.
- Carried evidence: a missing transcript that the `--carried` handoff's
  section covers is replaced by that section's worker review lines carrying
  `read <head> from <base>`; one marked `(dirty tree)` credits nothing, and
  carried lines are ignored when the transcript can be read. A carried
  line is matched only against the bindings of the workers whose transcripts
  list its session, once per distinct binding among them. A carried record has no freshness, outcome, time or read
  script to judge, so those checks are skipped; it must still name its base
  in its args, from a clean tree, with a bound performer. It counts only
  beside the lead's own creditable `review-before-merge` record ending at
  the head that read pull-request content. That lead record's base is an
  ancestor of the head with another tree. The anchor `a` is the latest chain
  commit, or `M` itself, whose tree is the lead record's base's tree; `M` is
  the head's merge base with the base branch. The head and the base branch,
  and `a` and `M`, must each have exactly one merge base. Content after `a`
  is read per run: the net change of the non-merge commits and side-branch
  merges between merges from the base branch, which are never content. Some
  run must change a path that the head holds differently from `a` and that
  `a` re-merged with `M` leaves as `a` has it. No anchor, a conflicting
  re-merge, or an octopus after `a` with a non-first parent off the base
  branch unlocks nothing for the whole record. Then
  a line resting on it prints
  `carried`, ending `(carried; the lead reviewed <head>)`, which counts as
  neither failed nor unchecked. When no full review is credited, no such
  lead record exists and a carried full review would otherwise start the
  chain, the review line reads
  `fail carried evidence needs the lead's own review of <head>`; in every
  other case without a start it reads `fail no creditable full review ...`
  as above, where a carried record that would otherwise count gives
  `carried without the lead's own review`.
- `doc review: not checked (not built yet)` until the doc-review condition is implemented.
- `threads: pass none unresolved` or `fail <n> unresolved: ...`;
  outdated unresolved threads still block.
- One `bot "<name>": pass ...`, `fail ...`, or `unavailable <reason>` per
  named bot in argument order, then unnamed reviewing bots by login.
  Each signal must come from the named bot's `Bot` account: a review on
  the head whose body is not blank; a `+1` reaction on the pull request itself, strictly
  after the head's earliest check suite; or a summary row in a top-level pull-request comment.
  The summary must contain the whole word `Completed` and the head's SHA
  on the same row: every whole-word hex token of 7 to 40 characters must be
  a prefix of the head, with at least one such token. A longer hex run, such
  as a 64-character SHA, is not read as a token, so a 64-character head must
  be named by a prefix of 7 to 40 characters. The row
  must not contain `Running` or whole-word `not`, ignoring case.
  Comments are read through GraphQL with their editor and edit history. A
  summary counts only when never edited (`lastEditedAt` null and zero edits),
  or when its editor and every edit's editor are the author's own `Bot`
  account, with at most 100 edits and the entire history read. A human or
  unknown editor fails; more than 100 edits or an incomplete history fails
  because its edits cannot all be read. Missing fields print `could not check`.
  Check suites are read only when that bot has a `+1` reaction. A valid
  summary row still passes if that check-suite read fails. Otherwise the
  failed read outranks the bot's other failures, an edited summary row
  included: the line prints `could not check`, since the `+1` might have
  passed.
  An `unavailable` bot counts as neither failed nor unchecked; its reason
  is the caller’s word, which the gate does not verify.
  When no matching `Bot` account reviewed, commented or reacted, the bot
  fails with `no Bot account "<name>" reviewed, commented or reacted on this pull request`.
  An unnamed bot account that left a review fails. With none named and no
  bot reviews: `bots: pass none named and no other bot reviewed`.
- `attributes: warn the pull request changes a .gitattributes file, which can change how git reads its lines`
  appears only when the whole pull-request range touches attributes.
  Missing history instead prints `attributes: could not check ...`, asking
  for a fetch when a commit is missing. If the live head read fails, it prints
  `attributes: could not check (needs the live base)`. A warning does not fail the gate.
- `binary paths: warn counted as text: "<path>", "<path>"` appears when
  git reads a non-test path as binary, and names only those: they
  are re-counted as text toward the count, the gate's non-test line count.
  This warning names binary paths over the whole pull request, from the
  merge-base on, while the `coverage:` line's count runs from the full
  review's start: the two cover different ranges.
  Binary test paths get their own clause, `test paths, not counted: "<path>"`,
  after a `; ` when both appear, or alone as
  `binary paths: warn test paths, not counted: "<path>"`. They contribute
  zero, except a move into a test path (below). The count sums each
  commit's additions and deletions rather than taking the net diff. A
  two-parent merge from the base branch counts its remerge lines, unless a
  conflict in it has no remerge row; any other merge counts its
  first-parent diff. A pure move between two non-test paths, or two test
  paths, counts 0, binary or text. A move from a test path to a non-test
  path counts the whole new file. A move from a non-test
  path into a test path counts the whole old file. When that move is
  binary, its new test path shows under `test paths, not counted`, and
  its old path, re-counted in full, shows under `counted as text`, since
  git still reads it as binary:
  `binary paths: warn counted as text: "src/a.bin"; test paths, not counted: "test/a.bin"`.
  The warning does not fail the gate.
- `not checked: whether each finding was fixed or rejected on evidence, or whether a fix went beyond the findings`
  states the gate's scope boundary; it is not counted in the summary.
- `blocked <sha>: <n> failed, <m> not checked` ends every current
  pull-request check. Once the doc-review condition is implemented, a run
  that passes every condition can end in `ok <sha>`.

**Exit 1 wins when any condition fails.** Otherwise exit 2 means a condition
could not be checked or remains unchecked. Transport failures print
`<condition>: could not check (<call>: <reason>)`, including one `bots:`
line if reviews could not be read; the other conditions still run. Failed
reads of comments, reactions, or check suites appear on the affected named
bot's line, preserving every other bot verdict and any unnamed-bot failures. Bad
arguments and unreadable receipt, bindings or carried files exit 2 before any process runs, with
`merge-gate: <reason>` and usage on stderr and no stdout. Internal errors
exit 2 with `merge-gate: internal error: <message>` on stderr. Exit 0 is
reserved for all conditions holding; currently only `--help` alone returns it.

## Versions

**Every PR bumps `version` in both `.claude-plugin/plugin.json` and
`.codex-plugin/plugin.json`, together.** An install keeps its cached copy
until `version` changes, so an unbumped merge reaches nobody. The bump also
lets a consuming repo name the commit it pins by its version.

## Known gaps

- **The lease's mycelium check reads `unverified`.** No mycelium command that
  reads a named agent's binding is agreed yet, so `checkPaneReuse` records
  that check as `unverified` and never runs mycelium, installed or not.
- **A lock a killed holder leaves blocks that agent's lease until the next
  boot.** A process killed while it holds `<claim>.lock-<boot id>` leaves the
  directory behind, and the lease never breaks a lock held in this boot,
  since a pid can be reused. Each `acquire`, `adopt` and `release` then gives
  up after a short wait and names the lock and its owner's pid. To recover by
  hand, confirm that pid is no longer running, then remove that lock
  directory. A reboot clears it too, since the next boot's lock has another
  name.
- **An in-place restart can lose its lease to a takeover.** If a manager's
  `acquire` runs between the clear and the new session's re-adopt, it takes
  the claim over. The new session's re-adopt then stops on the nonce, and the
  pane-reuse check quarantines the pane. No second session starts, but the
  agent has none until the next resume.
- **Codex does not restart in place yet** (GRO-3). A Codex session takes the
  new-session path, and a Codex worker hands its restart to its lead.
- **A Codex reviewer's base is never recorded as named.** A Codex skill use
  carries no arguments, so `review-reads.mjs` records `args` as null and
  `baseNamed` as false, and the receipt check prints `args none` for each
  Codex in-session review it finds. The merge gate the KOD-44 plan describes
  credits a review by its arguments (the base for a full review, every
  changed markdown file for a doc review), so as planned it cannot credit a
  Codex in-session review. Until KOD-44 U4 records a rule for crediting such
  a review, the gap stands.
- **A re-check after a rebase onto a moved base links nothing.** Run from
  the last reviewed head, it records the old fork point as its base, so
  coverage fails closed with `uncovered commits`. Re-check from the chain
  commit the full review was placed at, or run a new full review. The
  skill-text fix is GRO-77.
- **A squash or cherry-pick of base content newer than `M`** (the head's
  merge base with the base branch) **is pull-request content** for carried
  evidence, since it is a non-merge commit; older base content is in the
  anchor re-merged with `M`. So a lead re-check that reads only
  the copied commit unlocks it. The remedy is the lead's own full review at
  the head, which credits coverage with no carried link.
- **The skill-write window sees only the reviewer's own thread.** A review
  runs fresh in a child thread, so a write in the author's thread or the
  parent thread, before the child starts, does not void the child's read.
- **An indirect writer keeps the read when no word on its line names the
  skill's folder**: a `git checkout` or a `patch <` run from a folder above
  the skill, or a plugin update made outside the thread.
- **A thread reached through a link whose resolved file name is not a
  rollout's escapes the re-check tag.** While a thread under a
  `--codex-rollout` run is lost, every Codex thread is tagged as a re-check
  by its rollout file name, so such a thread is not tagged.
- **A late `+1` reaction can pass a bot's line for a newer head** (GRO-84).
  A reaction names no head, so one given for an older head after the newer
  head's earliest check suite counts for the newer head.
- **Inline code that builds the skill's path keeps the read.** The
  interpreter test matches the folder's path, its name and `SKILL.md` as
  text, so code that assembles them (`'SKI'+'LL.md'`, `path.join`) is missed,
  as is the inline code of a command not on the interpreter list (`perl -e`,
  `ruby -e`) and what a script file holds.
- **A bare relative path in an `apply_patch` keeps the read** when it names a
  file under the skill's folder (`references/x.md`). A patch has no working
  folder to resolve it from, so only a path that ends with the skill file's
  own tail (`SKILL.md`) or starts with the folder's trailing names, such as
  `<skill>/references/x.md` or `skills/<skill>/references/x.md`, is caught.
- **Other commands that run a code string keep the read.** Only `eval`,
  `env -S`, `su -c`, `flock -c`, `watch`, tmux's own `-c` and tmux's
  `new-session` are read as running code; `script -c`, `runuser -c`, `sg`,
  and tmux's `run-shell`, `if-shell` and `send-keys` are not. A writer in their code keeps the read
  from any folder when it names the skill's file by absolute path, and from
  a folder above the skill's, such as the one above `skills`, when it names
  it relatively. tmux's `new-session` with no command runs tmux's
  default-command, which the gate cannot see, so `tmux new-session -d`
  keeps the read too.
- **An integer assigned where the gate does not see it keeps the read: an
  unlisted integer given a bare name, a special set by a `for` or `select`
  header, or a special given to an assigner off the gate's list.**
  Assigning an integer evaluates its value as arithmetic, so with
  `typeset -i FOO` from a startup file, `read x < f; FOO=x` runs what `x`
  holds; the all-caps fallback voids only a value with other characters
  than a plain literal's. An integer special set by a `for` or `select`
  header (`for SECONDS in x`), whose variable is read as no word, keeps
  the read as well, as does one given by bare name to a command that sets
  a named parameter but is not on the gate's list.
- **The all-caps fallback leaves an arithmetic-operator value and lowercase
  integer names open.** Its plain-literal characters include `+`, `=`, `%`
  and `-`, and it tests only all-caps names. So with `typeset -i FOO` from a
  startup file, `read x < f; FOO=x+0` keeps the read, and so does
  `read x < f; foo=x` with a lowercase integer `foo` declared outside the
  special list. A `typeset -i` on the line itself already voids. A later
  slice closes this in code.
- **A stdin interpreter behind a wrapper keeps the read.** An interpreter
  given `-` or no script runs its input, which the gate cannot see, but
  only a first-word interpreter is caught: `python3 - < f` voids, while
  `command python3 - < f` and `timeout 60 bash < f` keep the read. A later
  slice closes this in code.
- **Code that reaches the shell another way keeps the read**: a folder
  `cd` finds through `CDPATH` or `cdable_vars`, a bare folder name run as
  a `cd` with `auto_cd` (`setopt auto_cd; work/x; rm -rf ../../skills`), a
  `trap`'s code (`trap 'rm -rf skills' EXIT`), and an `alias`'s text
  (`alias x='rm -rf skills'; x`). Each example keeps the read when run in
  the folder above `skills`. A later slice takes up the forms set on the
  line itself; state from a startup file stays outside what the gate can
  see.
- **Code in a zsh glob qualifier in most words, or in a body after a
  compound command (`always`, or an `if`, `while` or `until` with a `( … )`
  condition and no `;` before its `{`, `then` or `do`), keeps the read.** A glob
  qualifier's code runs from any word, `ls *(e:'…':)`,
  `a=(*(e:'…':)); true` and a `for … in` list's among them, where the scan
  drops it or a read-only command keeps it. Some such lines void on another
  test: a short `for`, `select` or `foreach` list voids its line, and so
  does `a=(*(e:'…':))` with nothing after it. And
  `{ …; } always { … }` and `if (true) { … }` run a body the scan reads as
  no command, as do `if (true) then rm -rf skills; fi`, which bash runs too,
  and `while (true) do …` (the same form, not run). A later slice takes these
  bodies up.
- **Loop headers and keywords the reader does not follow keep the read.** A
  loop with no `in` runs its body when the shell has positional arguments.
  zsh runs, and bash rejects, a reserved word right after the variable
  (`for i time rm -rf skills; true`; also `!`, `repeat` and `if`), a setting
  or a redirect there (`for i a=1 rm …; true`, `for i </dev/null rm …; true`)
  and, once a choice is read (not confirmed), `select i rm …; true`. Both run
  a keyword a backslash-newline (`\⏎`) splits or follows: `for i d\⏎o rm …;
  done; true`, `for i do\⏎ rm …; done; true`, `case x in\⏎ x) rm … ;; esac`.
  A later slice takes these up.
- **zsh's `=( )` in other places keeps the read**, and zsh, not bash, runs it:
  after a `case` pattern's `)` (`case x in x)=(rm -rf skills) ;; esac`), after
  `<&-` (`cat <&-=(…)`), inside a word's `{ }` (`cat {x,=(…)}`), and as a
  setting's value (`x==(rm -rf skills); true`). A later slice takes these up.
- **A `#` after a blank other than a space, a tab or a newline is read as a
  comment.** In `cat f\r#x; rm -rf skills` (`\r` a carriage return) zsh and bash
  keep `\r#x` in the word and run the `rm`. A later slice takes this up.
- **A shell's `-c` re-parse voids more than it runs.** It also reads the
  `$0` and positional words after the code as code, so
  `bash -c 'cat /dev/null' test` voids.

## History

The skills were built in
[kodhama/math-quest](https://github.com/kodhama/math-quest) and moved here
with GRO-6. Code comments keep the MQ ids and plan tags of the change that
wrote them, which point into math-quest's history, chiefly the
[operating model plan](https://github.com/kodhama/math-quest/blob/65747f43afd97956700023e39d074b010a0defec/docs/plans/2026-09-25-0105-feat-supervision-operating-model-plan.md)
and the
[receipt-check plan](https://github.com/kodhama/math-quest/blob/65747f43afd97956700023e39d074b010a0defec/docs/plans/2026-10-04-0734-feat-receipt-check-credits-calls-that-ran-plan.md).
The live decisions are in
[`docs/decisions/supervision-operating-model.md`](docs/decisions/supervision-operating-model.md),
and why each dependency is here in
[`docs/decisions/dependency-adoption.md`](docs/decisions/dependency-adoption.md).

To contribute, read [`AGENTS.md`](AGENTS.md).
