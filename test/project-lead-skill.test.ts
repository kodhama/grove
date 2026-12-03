/**
 * GRO-80 — the project-lead skill's own text: what a lead does with a
 * receipt's `Exception:` line. The worker may hand back ready on a receipt
 * check that fails on exactly one operation's line, which the Exception pastes
 * and explains; this pins the lead's rule for it. What the check itself prints
 * is pinned in test/supervision-receipt-check.test.ts ("GRO-80 · what the
 * lead's rerun can show").
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const SKILL = join(__dirname, "..", "skills/project-lead/SKILL.md");

describe("SKILL.md — a receipt's Exception at a ready hand-back (GRO-80)", () => {
  // Whitespace collapsed, so a check does not depend on where a line wraps.
  const skill = readFileSync(SKILL, "utf8").replace(/\s+/g, " ");
  const section = (heading: string) => {
    const start = skill.indexOf(`## ${heading}`);
    expect(start, heading).toBeGreaterThan(-1);
    const next = skill.indexOf(" ## ", start + 3);
    return skill.slice(start, next === -1 ? undefined : next);
  };
  const handBack = () => section("7. A hand-back");
  const CLAIMS = "1. **Check the claims.**";
  const EXCEPTION = "2. **Check an Exception yourself.**";
  const ACCEPT = "3. **Accept on the evidence.**";
  /** The new item, from its number up to the next item's. */
  const item = () => {
    const text = handBack();
    const start = text.indexOf(EXCEPTION);
    const end = text.indexOf(ACCEPT);
    return start < 0 || end < start ? "" : text.slice(start, end);
  };

  it("sits right after Check the claims and before Accept on the evidence", () => {
    const text = handBack();
    const claims = text.indexOf(CLAIMS);
    const exception = text.indexOf(EXCEPTION);
    expect(claims).toBeGreaterThan(-1);
    expect(exception).toBeGreaterThan(claims);
    expect(text.indexOf(ACCEPT)).toBeGreaterThan(exception);
  });

  it("reruns the check itself when the Exception is not none, and needs exactly the pasted operation's line to fail", () => {
    const text = item();
    expect(text).toContain("Where the receipt's `Exception:` field is not \"none\", rerun the receipt check");
    expect(text).toContain("The rerun must fail on exactly one line, the one the Exception pastes, word for word");
    expect(text).toContain("an operation's line, never a table, override or body line");
  });

  it("names each input of the rerun from what the receipt carries, and leaves --pr-body out", () => {
    const text = item();
    expect(text).toContain("`--bindings` from its Bindings field");
    expect(text).toContain("`--since` from its Started time where it has one");
    expect(text).toContain(
      "a `--not-run` for each operation its pasted check shows as `not reached (declared by caller)` and for each `moved off failing` line whose tail reads `now not reached (declared by caller)`, `--handoff`",
    );
    expect(text).toContain("`--earlier-check` where its pasted check shows an `earlier-check:` line");
    expect(text).not.toContain("a `--not-run` for each entry in its Not run list");
    expect(text).not.toContain("which must match its Not run list");
    expect(text).toContain("`--handoff` where its pasted check shows one");
    expect(text).toContain("no `--pr-body`, since item 1 reads the body");
  });

  it("sends back an Exception the lead cannot rerun: not run only where it did not apply, else blocked or a DECISION to the maintainer", () => {
    const text = item();
    expect(text).toContain(
      "An Exception you cannot rerun, such as a cloud worker's, whose bindings file or transcripts your machine cannot read, goes back, for the worker to run the operation where the check can read it.",
    );
    expect(text).toContain(
      "The worker declares the operation not run in the receipt's Not run list only where it did not apply to this story",
    );
    expect(text).toContain(
      "otherwise it hands back blocked or raises a `DECISION`, and you put the Exception and its evidence to the maintainer.",
    );
    expect(text).not.toContain("can always");
    expect(text).not.toContain("never loops");
  });

  it("a not-run declared for an operation that applied is no route around this item", () => {
    expect(item()).toContain(
      "a not-run declared for an operation that applied is no way around this item",
    );
  });

  it("sends back any other result: two lines or more, a table, override or body line, or a line that differs", () => {
    expect(item()).toContain(
      "Any other result goes back to the worker: two failing lines or more, a table, override or body line, or a failing line that differs from the one pasted.",
    );
  });

  it("accepts the stated reason only on evidence the check cannot see", () => {
    const text = item();
    expect(text).toContain("accept it only on evidence the check cannot see");
    expect(text).toContain("the operation did not apply to this story");
    expect(text).toContain(
      "it ran where the check cannot read, such as a reviewer run as its own command-line process, shown by the session file it wrote",
    );
    expect(text).toContain("Otherwise it goes back.");
  });

  it("never accepts an Exception on a review operation unless that review's read names the final head", () => {
    expect(item()).toContain(
      "Never accept an Exception on a review operation, `review` or `doc-review`, unless the read that review recorded names the pull request's final head.",
    );
  });

  it("names an accepted Exception in the merge request, in the item that asks for the merge", () => {
    expect(item()).toContain("An Exception you or the maintainer accepted goes in your merge request (item 7).");
    const text = handBack();
    const merge = text.slice(text.indexOf("7. **Ask the maintainer to merge**"), text.indexOf("8. **Merge only on their approval**"));
    expect(merge).toContain("how the acceptance is met");
    expect(merge).toContain("naming any Exception you or the maintainer accepted by its line, its reason and its evidence");
  });

  it("the Never list lets the lead read a worker's bindings only to rerun its receipt check", () => {
    // GRO-85: item 1 reruns the check on every hand-back that comes back, so the one use names both items.
    expect(section("Never")).toContain(
      "The one use you make of them is rerunning a worker's receipt check, for an Exception (step 7, item 2) and on a hand-back that comes back (step 7, item 1).",
    );
  });

  it("the Never list's carve-out is the receipt-check command only, read-only, and a gap goes back to the worker", () => {
    const never = section("Never");
    expect(never).toContain("That command is the only one you run on them, and it only reads.");
    expect(never).toContain(
      "Any gap the rerun shows, other than the one line an accepted Exception pastes, goes back to the worker: you never fix or rebind it.",
    );
  });

  it("the receipt's Exception field asks for what the lead accepts on", () => {
    const receipt = readFileSync(join(__dirname, "..", "skills/story-worker/references/receipt.md"), "utf8");
    const field = (receipt.match(/^Exception:.*(?:\n[ \t]+.*)*/m)?.[0] ?? "").replace(/\s+/g, " ");
    expect(field).toContain("with the evidence the check cannot see");
    expect(field).toContain("such as the session file a reviewer run as its own command-line process wrote");
    expect(field).toContain(
      "A review operation's line is accepted only where the read that review recorded names the pull request's final head",
    );
    expect(field).toContain(
      "Only an operation's line can be excepted: a table or override line means you rerun setup and then the check, and a body line means you fix the body and rerun the check",
    );
  });

  it("every cross-reference to a hand-back item follows the renumbering", () => {
    expect(skill).toContain("goes to triage (step 7, item 5)");
    expect(skill).toContain("that head goes through items 1 to 5 again");
    expect(skill).toContain("read items 1 to 3 through");
    expect(skill).toContain("item 3 then reads `plan` in that earlier check");
    expect(skill).not.toMatch(/step 7, item 4\b|items 1 to 4\b|read items 1 and 2\b|item 2 then reads/);
  });
});

/**
 * GRO-83 — a sent-back worker's re-hand-back that declares an applied operation
 * not run gets no green route. Story-worker declares `--not-run` only for an
 * operation that did not apply; a failing line stays a failing line on a
 * re-hand-back; and the lead compares the two receipts' Not run lists. Also the
 * lead's item 2 and item 7 wording (F1, F2, F3, P3s). Step 3 and item 3 stay as
 * GRO-22 left them: a story built from a plan unit still invokes the planner.
 */
describe("GRO-83 · the not-run route on a re-hand-back", () => {
  const flat = (text: string) => text.replace(/\s+/g, " ");
  const lead = flat(readFileSync(SKILL, "utf8"));
  const worker = flat(readFileSync(join(__dirname, "..", "skills/story-worker/SKILL.md"), "utf8"));
  const sectionOf = (text: string, heading: string) => {
    const start = text.indexOf(`## ${heading} `);
    expect(start, heading).toBeGreaterThan(-1);
    const next = text.indexOf(" ## ", start + 3);
    return text.slice(start, next === -1 ? undefined : next);
  };
  const between = (text: string, from: string, to: string) => {
    const start = text.indexOf(from);
    const end = text.indexOf(to, start + 1);
    return start < 0 || end < start ? "" : text.slice(start, end);
  };
  const handBack = () => sectionOf(lead, "7. A hand-back");
  const item1 = () => between(handBack(), "1. **Check the claims.**", "2. **Check an Exception yourself.**");
  const item2 = () => between(handBack(), "2. **Check an Exception yourself.**", "3. **Accept on the evidence.**");
  const item3 = () => between(handBack(), "3. **Accept on the evidence.**", "4. **Review it again, from fresh context.**");
  const item7 = () => between(handBack(), "7. **Ask the maintainer to merge**", "8. **Merge only on their approval**");
  const step3 = () => sectionOf(worker, "3. Plan");
  const step8 = () => sectionOf(worker, "8. Hand back");
  const comesBack = () => sectionOf(worker, "A hand-back that comes back");

  it("F4: story-worker declares --not-run only for an operation that did not apply", () => {
    expect(step8()).toContain(
      "Add `--not-run <table/op>,...` for each operation that did not apply to this story, the receipt's Not run list, and for `story-worker/post-work-note` and `story-worker/hand-back` when their first use is the hand-back still to come.",
    );
    expect(worker).not.toContain("for each operation this story did not run");
  });

  it("F4: an applied operation is never declared not run; its line is the Exception, and more failing lines are not ready", () => {
    expect(step8()).toContain(
      "An operation that applied and did not run, or that ran where the check cannot read it, is never declared not run: its failing line goes in the receipt's `Exception:` field. Where the check then fails on more than one line, the story is not ready: run each such operation where the check can read it and run the check again, and only where that cannot be done, hand back blocked or raise a `DECISION`.",
    );
    // Fix pass 1: the remedy comes first, as the next bullet's "fix what fails and run the check again, or hand back blocked".
    expect(step8()).not.toContain("the story is not ready: hand back blocked or raise a `DECISION`");
    expect(step8()).toContain("fix what fails and run the check again, or hand back blocked.");
  });

  it("F4: a re-hand-back passes the earlier Not run list again only for operations that did not apply, and a failing line stays failing", () => {
    expect(comesBack()).toContain(
      "Pass the earlier receipt's Not run list as `--not-run` again only for operations that did not apply to this story.",
    );
    // GRO-85: the check itself now holds a failing line failing, through the earlier check.
    expect(comesBack()).toContain(
      "Save the check output the earlier receipt holds to a file beside your bindings file under a `## Receipt check` heading, each line from the start of its line, and pass it as `--earlier-check \"<that file>\"`. A line that failed in the earlier check stays a failing line unless that operation now runs where the check reads it: where it now reads not reached, by fallback or unavailable, or is gone from the bindings, the check prints it as `moved off failing` and fails. Where that operation did not apply to this story after all, that line is the receipt's Exception, saying why.",
    );
    expect(comesBack()).not.toContain("now runs where the check reads it, or it did not apply to this story.");
  });

  it("fix pass 1: a new worker passes the earlier Not run list again as item 3 above says, not as the Plan step says", () => {
    // GRO-85: the one saved file goes to both flags, the uses to --handoff and the failing lines to --earlier-check.
    expect(comesBack()).toContain("pass that file as `--handoff` as well as `--earlier-check`.");
    expect(comesBack()).toContain(
      "pass the earlier receipt's Not run list as `--not-run` again, for the operations that did not apply, as item 3 above says.",
    );
    expect(comesBack()).not.toContain("as step 3 says");
  });

  it("F4: the lead compares a returned hand-back's Not run list with the earlier receipt's, whether or not it carries an Exception", () => {
    // GRO-85: the comparison by eye became a rerun with the earlier check.
    const compare =
      "On a hand-back that comes back, whatever its Exception, rerun the receipt check as item 2 builds it, and add `--earlier-check` with the earlier receipt's pasted check saved to a file under a `## Receipt check` heading, each line from the start of its line.";
    expect(item1()).toContain(
      "An operation that rerun declares not run that is missing from the receipt's Not run list goes back, as item 2 says. A `moved off failing` line goes back to the worker, unless it is the one line the Exception pastes and item 2 accepts it.",
    );
    expect(lead).not.toContain("compare its Not run list with the earlier receipt's");
    // Fix pass 1, P1: the comparison sits in item 1, which every hand-back goes through,
    // never inside item 2, which runs only where the receipt's Exception is not "none".
    expect(handBack()).toContain(compare);
    expect(item1()).toContain(compare);
    expect(item2()).not.toContain(compare);
    const text = handBack();
    const gate = text.indexOf("Where the receipt's `Exception:` field is not");
    expect(gate).toBeGreaterThan(-1);
    expect(text.indexOf(compare)).toBeLessThan(gate);
  });

  it("GRO-85 Q3: a re-hand-back the lead cannot rerun is judged from the worker's pasted check, its earlier-check count and moved lines", () => {
    expect(item1()).toContain(
      "Where you cannot rerun the check, such as for a worker on another machine, read the worker's pasted check instead: it must show an `earlier-check:` line whose count of failing lines read equals the number of operation lines failing in the earlier receipt's pasted check, and no `moved off failing` line other than the one an accepted Exception pastes. Otherwise the hand-back goes back.",
    );
  });

  it("GRO-85: story-worker's hand-back passes the earlier check and counts a moved line as failing", () => {
    expect(step8()).toContain(
      "On a hand-back that comes back, add `--earlier-check \"<path>\"` with the earlier receipt's check, as \"A hand-back that comes back\" says.",
    );
    expect(step8()).toContain(
      "A failing line is an operation's line whose state is bound-but-unused, attempted-failed or no evidence, or that reads moved off failing,",
    );
    const receipt = flat(readFileSync(join(__dirname, "..", "skills/story-worker/references/receipt.md"), "utf8"));
    expect(receipt).toContain(
      "Receipt check: <the check's output, run with --since the Started time, on a hand-back that comes back with --earlier-check the earlier receipt's check unless that check read unavailable, which a line under the output then says, and when the pull request is ready with --pr-body its saved body, pasted unchanged;",
    );
  });

  it("F1: an Exception the lead cannot rerun goes back for the worker to run the operation where the check can read it", () => {
    expect(item2()).toContain(
      "An Exception you cannot rerun, such as a cloud worker's, whose bindings file or transcripts your machine cannot read, goes back, for the worker to run the operation where the check can read it.",
    );
  });

  it("F2: the lead follows the maintainer's ruling, and items 2 and 7 name an Exception either of them accepted", () => {
    expect(item2()).toContain("Once the maintainer rules on an Exception put to them, follow that ruling.");
    expect(item2()).toContain("An Exception you or the maintainer accepted goes in your merge request (item 7).");
    expect(item7()).toContain("naming any Exception you or the maintainer accepted");
    expect(handBack()).not.toContain("An Exception you accept goes");
  });

  it("F3: judging the reason comes before the escalation to the maintainer", () => {
    const text = item2();
    const judge = text.indexOf("Then judge the reason it gives");
    const maintainer = text.indexOf("you put the Exception and its evidence to the maintainer");
    expect(judge).toBeGreaterThan(-1);
    expect(maintainer).toBeGreaterThan(judge);
  });

  it("P3: the rerun's --since is conditional, and its --not-run list comes from the pasted check's declared lines", () => {
    const text = item2();
    expect(text).toContain("`--since` from its Started time where it has one");
    // Fix pass 1, P2+P3: judge() reports `by fallback` and the rest before `not reached`, so the
    // Not run list may hold more than the declared lines; only a declared one missing from it goes back.
    // GRO-85 fix pass 1: a moved line declared not run, and the earlier check, are rebuilt too.
    expect(text).toContain(
      "a `--not-run` for each operation its pasted check shows as `not reached (declared by caller)` and for each `moved off failing` line whose tail reads `now not reached (declared by caller)`, `--handoff` where its pasted check shows one, and `--earlier-check` where its pasted check shows an `earlier-check:` line, with the same saved earlier receipt's check as item 1, but no `--pr-body`, since item 1 reads the body.",
    );
    expect(text).not.toContain("which must match its Not run list");
  });

  it("GRO-85 fix pass 1: item 2's missing-declaration rule covers a moved line declared not run", () => {
    expect(item2()).toContain(
      "An operation declared either way that is missing from the receipt's Not run list, other than `post-work-note` and `hand-back` declared before their first use, goes back to the worker.",
    );
    expect(item2()).not.toContain("An operation so declared that is missing");
  });

  it("GRO-85 fix pass 1: an earlier check that read unavailable is passed no --earlier-check, and the lead confirms it first", () => {
    expect(comesBack()).toContain(
      "Where the earlier receipt's check reads `unavailable: <why>` instead, it holds no line to save: pass no `--earlier-check`, and say so under your pasted check.",
    );
    expect(comesBack()).toContain(
      "Where the earlier receipt's check reads unavailable, there is no output to save: pass neither, and say so as item 3 does.",
    );
    expect(item1()).toContain(
      "Where the worker passed no `--earlier-check` because the earlier receipt's check read unavailable, first confirm that the earlier hand-back's own pasted Receipt check section reads `unavailable:`. Otherwise the omission is a claim you cannot check, and the hand-back goes back. Where it reads so, leave `--earlier-check` out of your rerun too, and compare the Not run list with the earlier receipt's: an operation new to it goes back to the worker, unless it did not apply to this story.",
    );
    expect(item1()).toContain(
      "Otherwise the hand-back goes back. Where the earlier check read unavailable, as you confirmed above, it needs no `earlier-check:` line, and the comparison of the Not run lists decides.",
    );
    const receipt = flat(readFileSync(join(__dirname, "..", "skills/story-worker/references/receipt.md"), "utf8"));
    expect(receipt).toContain(
      "on a hand-back that comes back with --earlier-check the earlier receipt's check unless that check read unavailable, which a line under the output then says,",
    );
  });

  it("P3: the Never list's send-back does not cover the one excepted line", () => {
    expect(sectionOf(lead, "Never")).toContain(
      "Any gap the rerun shows, other than the one line an accepted Exception pastes, goes back to the worker",
    );
  });

  it("fix pass 3: GRO-22's ruling stands: step 3 and item 3 carry no plan-unit carve-out", () => {
    // A story built from a plan unit still invokes the planner, which confirms the unit or fills its gaps.
    expect(step3()).toContain("A story that is not a defect lists `plan` under Not run only when it ended before this step.");
    expect(item3()).toContain("never lists `plan` under Not run. A hand-back goes back to the worker");
    for (const text of [step3(), item3()]) {
      expect(text).not.toContain("at its Base");
      expect(text).not.toContain("already enough");
      expect(text).not.toContain("before its Started time");
      expect(text).not.toContain("is not this case");
    }
  });

  it("fix pass 3, F2: an operation the story ended before reaching did not apply, and its Not run entry says not reached", () => {
    expect(step8()).toContain(
      "An operation the story ended before reaching did not apply to it, and its Not run entry says `not reached: <why>`.",
    );
  });
});
