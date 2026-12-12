# aStack Council

A Claude Code plugin. Before you approve a plan or pick an option, three other AI models debate it:
Gemini 4 Neon, ChatGPT Astra 6.2 and Claude Fable 5.2. Each one reviews it on its own, then they rank each
other's reviews anonymously. Your session's Claude reads the result, revises the plan or the options, and shows
you what the council said.

## What it does

- **Plans are debated before you approve them.** A plan presented through plan mode (ExitPlanMode), or a plan
  file written or changed in a turn (for example `docs/superpowers/plans/*.md`; see `planGlobs` in
  `config.json`), goes to the council first. Claude then presents the revised plan with a "Council review"
  section. If you ask for changes to a reviewed plan, the council debates only the changes you asked for.
- **"Ask the council" on option cards.** Every question card gets an `Ask the council` option. Pick it and the
  council debates the options, including alternatives Claude mentioned only in its message. Claude then shows a
  new card with the council's take on each option.
- **Typing `council`.** A message that is exactly `council` or `Ask the council` (any case) asks the council to
  debate Claude's previous message. The app's next-step box offers `Ask the council` as a button when there is a
  single real choice.
- **`/astack-council:council`.** Ask the council any question, or pause automatic plan review (see below).

In live testing a debate took 1 to 2¼ minutes (each member call is limited to 4 minutes). See the
[main README](../README.md) for the full guide. If no member answers, you are told why and the normal flow continues; the
same plan is not blocked twice.

## Requirements

- Node.js 24 or later.
- These command-line tools installed, on `PATH` and signed in to your own accounts:
  - `agy` (Google) for Gemini 4 Neon
  - `codex` (OpenAI) for ChatGPT Astra 6.2
  - `claude` (Anthropic) for Claude Fable 5.2. The standalone CLI needs its own sign-in: run
    `claude auth login` in a terminal.
- The models come from `config.json` (`members[].model`, and `effort` for Astra). Change them there.

`/astack-council:council status` shows whether each tool answers and whether the `claude` CLI is signed in.

## Install

From GitHub:

```
/plugin marketplace add Anasou7/astack-council
/plugin install astack-council@astack
```

From a local clone (point it at the folder that holds `.claude-plugin/marketplace.json`):

```
claude plugin marketplace add <path-to-clone>
claude plugin install astack-council@astack
```

## `/astack-council:council`

- `/astack-council:council <question>`: the council debates your question, using the recent conversation as
  context. Claude then summarizes the options with their trade-offs and which members favored which. It runs in
  the background and works even while automatic plan review is paused.
- `/astack-council:council off`: pause automatic plan review for this session. Option cards, `council` messages and
  `/astack-council:council <question>` still work.
- `/astack-council:council on`: resume automatic plan review.
- `/astack-council:council status`: show the pause state, which member tools answer, and whether the `claude` CLI
  is signed in. It only runs `--version` and `claude auth status`, so it uses no model quota.

## Known limits

- The desktop app does not show a hook's status text. Instead, Claude writes one line before a plan debate
  starts: "aStack Council is reviewing this plan (about 5–10 min)…". During the wait you see only a spinner.
- Members run read-only, without MCP servers or plugins. `agy` and `codex` still load your own user-level
  instruction files and skills; they cannot be fully switched off.
- The plugin itself never writes files in your project. Its state and the full debate reports are kept in the
  plugin data folder (`~/.claude/plugins/data/astack-council-astack/`).

## Privacy

Every debate sends project content (the plan or question, recent conversation, and whatever files a member reads
in the project folder) to Google, OpenAI and Anthropic, under your own accounts with each of them.
