# aStack Council: live acceptance (Task 9)

Date: 2026-12-12. Plugin `astack-council@astack` 0.1.0, user scope, read
from `<home>\claude-plugins\council`. Claude CLI 2.1.346 (signed in,
claude.ai). Live session: a fresh Code session in
`<home>\council-live-test` (session `<session-1>`), driven by the user
with a click script. Evidence comes from that session's transcript and the
reports in `~/.claude/plugins/data/astack-council-astack/runs/<session-1>/`.

## Summary

| Check | Result |
|---|---|
| L1 plan-mode debate before approval | PARTIAL: debate and Council review PASS; heads-up line missing |
| L2 plan-change on only the requested change | PASS |
| L3 plan file debated via Stop before approval | PASS |
| L4 card shows `Ask the council`; choosing it covers text-only options | PARTIAL: option present; choosing it not run |
| L5 next-step box `Ask the council` runs a debate | PASS |
| L6 `/council off|on|status`, variable substitution | PARTIAL: `/council` short name unknown; `/astack-council:council status` PASS; off/on not run |
| L7 no nested council | PASS |
| L8 missing member named | PASS (CLI path, scratch copy) |

## Evidence

**SessionStart.** The hook ran at session start (`hook_success
SessionStart:startup`), and the rules reached the model
(`hook_additional_context`). It wrote `sessions/<session-1>.json` with the
transcript path and the cwd `<home>\council-live-test`.

**L1.**
- The first `ExitPlanMode` call (09:29:36Z) came back denied at 09:31:50Z,
  2 min 14 s later, with a `<council-advisory>` of kind `plan`. Report:
  `20261212-113150-plan.md`.
- The re-presented plan contains a "Council review" section. This was
  checked on every later `ExitPlanMode` input: true at 09:32:17, 09:34:11
  and 09:35:43.
- **Gap:** no assistant text before any of the four `ExitPlanMode` calls
  contains the heads-up line. Session rule 6 was not followed in plan mode,
  so the user waited about 2 minutes with no visible sign. The line did
  appear in every plan-file turn (L3).

**L2.**
- The user rejected with `Change one thing: when no argument is given, use
  "world".` That text was read from the rejection `tool_result`.
- The next `ExitPlanMode` call ran a `plan-change` debate (09:34:11 to
  09:35:26Z, 1 min 15 s). Report: `20261212-113526-plan-change.md`.
- The brief holds "Requested changes" (exactly the user's text) and a diff
  against the last presented version. Fable's review is headed "Review of
  the requested change (default to `world` when no argument)".
- Verdicts: Neon sound; Astra sound with changes; Fable sound.
- After that, the plan was approved (09:46:28Z) and implemented in the test
  folder.

**L3.**
- The plan file `docs/superpowers/plans/2026-12-12-shout.md` was written,
  and the final message ended with the heads-up line (09:48:39Z).
- The Stop hook then blocked with the advisory (09:50:51Z, 2 min 12 s).
  Report: `20261212-115051-plan.md`.
- Claude revised the file, presented the Council review and asked for
  approval.
- Later, the user settled an open choice and Claude edited the file. The
  Stop hook then ran a `plan-change` debate on that edit (10:06:37Z,
  report `20261212-120637-plan-change.md`). It found two real errors in the
  edit (a stale gate note, and escapes written as literal characters),
  which Claude fixed.
- The Stop-block text is stored as a `user` entry with `isMeta: true`, so
  the transcript reader does not treat it as a user prompt. The later brief
  (`20261212-115323-options.md`) shows the real last request. This closes
  the deferred live check from Task 6.

**L4.** The card at 09:53:38Z had the options `HELLO, ADA (Recommended)`,
`HELLO, ADA!` and `Ask the council`. The user picked the first, so the
card route (hook-ask-pre/post) was not exercised live.

**L5.**
- Every `wrap_up` that offered a choice had `Ask the council` as its second
  button (5 of 5).
- The user clicked it (09:51:41Z). The UserPromptSubmit hook ran an
  `options` debate (1 min 42 s; report `20261212-115323-options.md`) and
  returned the advisory as `hook_additional_context`.
- Claude then issued a new card from it.

**L6.**
- Typing `/council status` gave `unknown_command_fallback`. The command is
  registered only as `astack-council:council`.
- Claude still ran the CLI's `status` (without `--data`; the default data
  dir is the same folder).
- `/astack-council:council status` worked. The command text had
  `${CLAUDE_SESSION_ID}` → `<session-1>`, `${CLAUDE_PLUGIN_ROOT}` →
  `<home>/claude-plugins/council` and `${CLAUDE_PLUGIN_DATA}` →
  `<home>/.claude/plugins/data/astack-council-astack` substituted.
- Output: plan review on, three members ok, CLI signed in.
- `off`/`on` were not run.

**L7.**
- Five debates ran, and `runs/<session-1>/` holds exactly five reports: plan,
  plan-change, plan, options, plan-change.
- The only other session record belongs to a separate real session of the
  user in another project, not a council child.
- Fable runs with `--safe-mode`, so no plugins or hooks load. agy and codex
  don't load Claude Code plugins.

**L8.**
- Run from the controller on a scratch copy of the plugin with Neon's
  command set to `agy-not-installed-l8`, via `council-cli ask`, so the
  user's PATH was not touched.
- Exit 0 in 25.6 s. Astra and Fable answered, and the stage 2 ranking was
  built from 2 votes.
- Advisory: `Missing members: Gemini 4 Neon (not found:
  agy-not-installed-l8)`. One report.
- This exercises the CLI path, not the hook env.

## Timings

The debates took between 1 min 15 s and 2 min 14 s, against the "about 5–10
min" the heads-up line and README promise.

## Open items

1. L1 heads-up line not written before `ExitPlanMode` (rule 6 ignored in
   plan mode).
2. `/council` is not a registered name; the command is
   `/astack-council:council`. The README, the session rules and the command
   description say `/council`.
3. Not run live: choosing `Ask the council` on a card (L4); `/council off`
   and `on` (L6).
4. Minor: the heads-up line leaks into the brief's "assistant's last
   message" for plan files (seen in `20261212-115051-plan.md`).
5. Minor: tied averages are shown as ranks 1 and 2 without a tie note (L8).

Noise, not from this plugin: every Bash call in the session logged
`PreToolUse:Bash` `rtk hook claude` → `rtk: command not found` (a hook in the
user's own settings).

## Re-test after the fixes in 75bdeb6 (session `<session-2>`)

| Check | Result |
|---|---|
| R1 heads-up line in plan mode (gate) | PASS |
| R2 card: choose `Ask the council` | PARTIAL: hook route PASS; text-only options not covered |
| R3 `/astack-council:council off` / `on` | PASS |
| R4 typed `/council status`; `/astack-council:council <question>` | PASS |

**R1.**
- The first `ExitPlanMode` (13:30:36Z) was turned down at once, with no
  debate, by the gate's reason.
- Claude wrote the heads-up line at 13:30:38Z and called again.
- The debate ran in 62 s (`20261212-153140-plan.md`), and the next
  `ExitPlanMode` input had a "Council review" section.

**R2.**
- Card options: `-h (Recommended)`, `-?`, `No short form`, `Ask the council`.
  The user chose `Ask the council`.
- The PostToolUse hook returned an `options` advisory
  (`20261212-153513-options.md`), and Claude re-issued the card.
- **Gap:**
  - Claude wrote no message text before the card. Rule 1 was ignored,
    although the user's prompt asked for four options in the text. So the
    fourth option existed nowhere, and Neon noted that only three were
    visible.
  - The brief's "assistant's last message" was a stale heads-up line from
    the earlier plan turn. When the current turn has no text,
    `lastAssistantText` reaches back past the user prompt.

**R3.**
- `off` printed `Council auto-review paused.`
- `ExitPlanMode` while paused: no deny, no heads-up request, no report. The
  user rejected the plan.
- `on` printed `Council auto-review on.`

**R4.**
- Typed `/council status` → `unknown_command_fallback`. Claude cited rule
  5 and ran `status` with `--data`. Three members were ok.
- The question via `/astack-council:council`:
  - the Write tool saved the question to a temp file;
  - the debating line was written;
  - `ask` ran with `run_in_background`;
  - it took 1 min 43 s, three members answered, and the advisory was
    printed (`20261212-155321-ask.md`).

Minor:
- The ask brief's context came from the previous turn, which was the
  `status` command.
- Claude wrote the heads-up line after editing a plan file under
  `~/.claude/plans`, which is outside the project, so no debate followed.

## Card check after 378f01f (session `<session-3>`)

Result: FAIL (the card was never shown).

- Claude's first card (14:06:47Z) had no message text. The transcript
  shows `thinking`, then `tool_use AskUserQuestion`. The gate turned it
  down with the 9b reason, which was correct.
- Claude's retry, with the text listing five approaches plus the card, was
  stopped by the model's safety classifier. The message has
  `stop_reason: "refusal"` and `category: "reasoning_extraction"`. The app
  then told Claude not to produce that content again, so Claude gave up and
  showed no card.
- Likely cause: the deny reason, which arrives as a tool result, asks Claude
  to list "every alternative you considered". That reads as a request to
  reveal its reasoning. The plugin's intent is only that the visible message
  names every option for the decision. Session rule 1 uses the same phrase.

## Card check after a5f0157 (session `<session-4>`)

Result: PASS, with one limitation that is a known design choice.

- No refusal and no safeguard notice anywhere in the session.
- Card (14:24:32Z): `Truncate with ellipsis`, `Reject with error`,
  `Accept unchanged`, `Ask the council`. The user chose `Ask the council`.
- The PostToolUse hook ran the `options` debate
  (`20261212-162628-options.md`). The brief has no "assistant's last
  message", because the turn had none, so no stale text appeared.
- Recommendations: Neon `Accept unchanged`; Astra `Accept unchanged`; Fable
  `Truncate with ellipsis and warn on stderr (new option A)`. A member
  proposed a new option.
- Claude re-issued the card with the council's take in each option's
  description (for example "Council: favored by Neon and Astra"),
  including the new option.
- Limitation: for the second time, Claude wrote no message above the
  first card, although the prompt asked for four approaches. An option
  Claude never writes cannot reach the council. This is enforced only by
  session rule 1. A deny gate was tried and removed because it set off the
  safety classifier; see the spec, §8.3.

## Final status of the live checks

| Check | Status |
|---|---|
| L1 plan-mode debate before approval, heads-up line | PASS (after 75bdeb6) |
| L2 plan-change on only the requested change | PASS |
| L3 plan file debated before approval | PASS |
| L4 card `Ask the council` | PASS for the card and the council's options, including a new option; text-only options depend on rule 1 |
| L5 next-step box `Ask the council` | PASS |
| L6 `/astack-council:council off`, `on`, `status`; typed `/council` | PASS (after 75bdeb6) |
| L7 no nested council | PASS |
| L8 missing member named | PASS (CLI path) |
