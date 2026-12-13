# aStack Council

<img width="2720" height="1530" alt="Council" src="https://github.com/user-attachments/assets/4fcb49ae-90d3-49e4-826e-b63fea5fd5a9" />

**A Claude Code plugin that has three AI models from three companies debate your plans and choices before you
approve them.** Gemini 4 Neon (Google), ChatGPT Astra 6.3 (OpenAI) and Claude Fable 5.2 (Anthropic) each review
the plan or the options on their own. Then they critique and rank each other's reviews anonymously. Your Claude
Code session reads the result, revises the plan or the options, and shows you what the council said. You make
the decision, and you never leave the Claude app.

It runs on the subscriptions you already have, through each company's command-line tool on your own machine. It
needs no API keys.

Inspired by [karpathy/llm-council](https://github.com/karpathy/llm-council).

---

## Contents

- [What it does](#what-it-does)
- [How a debate works](#how-a-debate-works)
- [When the council runs](#when-the-council-runs)
- [Requirements](#requirements)
- [Install](#install)
- [Commands](#commands)
- [Configuration](#configuration)
- [Where things are stored](#where-things-are-stored)
- [Safety and privacy](#safety-and-privacy)
- [Known limits](#known-limits)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

---

## What it does

- **Plans are debated before you approve them, automatically.** When Claude presents a plan, the council has
  already reviewed it. This covers a plan presented in plan mode and a plan written to a plan file. Claude shows
  you the revised plan with a **Council review** section, and you approve it or ask for changes.
- **Only your changes are debated the second time.** If you ask for changes to a reviewed plan, the council
  debates just the changes you asked for and the diff, not the whole plan again.
- **"Ask the council" on every option card.** Every question card Claude shows you gets an `Ask the council`
  option. Pick it, and the council weighs every option, including alternatives Claude mentioned only in its
  message, and can propose a better one. You get a new card with the council's take on each option.
- **Ask about anything.** `/astack-council:council <question>` runs a debate on any question, using the recent
  conversation as context.
- **The `council` shortcut.** Type `council`, or click `Ask the council` in the app's next-step box, and the
  council debates Claude's last message.

The council advises and never decides. Nothing it says counts as your approval, and every plan still waits for
you.

## How a debate works

Each debate has three stages, following llm-council:

1. **Independent reviews.** Neon, Astra and Fable each get the same brief: the plan or options, the
   question, and a short excerpt of the recent conversation. They answer in parallel. None of them sees another's
   answer. A plan review ends in a verdict (`sound`, `sound with changes` or `rework`). An options review ends in
   a recommendation.
2. **Anonymous cross-review.** Each member reads all the reviews, labeled `Response A`, `Response B` and
   `Response C` in a random order, critiques them, and ranks them from best to worst. The plugin combines the
   rankings into an average place per member. This stage is skipped if fewer than two members answered in
   stage 1.
3. **The chairman.** Your Claude Code session reads a digest of the debate. It revises the plan or the options,
   says which suggestions it took or left and why, and presents the result to you.

The full debate is saved as a Markdown report, with every member's text, the anonymous labels revealed and the
rankings. Claude only gets a capped digest, so long debates don't flood your session.

**Timing.** In live testing, debates took between 1 and 2¼ minutes. Each member call is limited to 7 minutes,
so a debate takes at most about 14 minutes plus overhead (a large project can need several minutes per member).

**When a member fails.** If a member's tool is missing, not signed in or times out, the debate continues without
it, and the result names the missing member and the reason. If no member answers, Claude tells you the council
could not run and the normal flow continues. The same plan is never held up twice by an outage.

## When the council runs

| Situation | What happens |
|---|---|
| Claude presents a plan in **plan mode** (ExitPlanMode) | Before the approval dialog, Claude writes the line *"aStack Council is reviewing this plan (about 5–10 min)…"*. The council debates the plan, and Claude presents the revised plan with a Council review section. |
| Claude **writes or changes a plan file** (paths in `planGlobs`, for example `docs/superpowers/plans/*.md`) | At the end of that turn the council debates the file, and Claude presents the revision before asking for your approval. |
| You **ask for changes** to a reviewed plan | Only your requested changes, plus the diff, are debated. |
| You **approve** a plan | Its review record is cleared, so a new plan later gets a full debate. |
| Claude shows an **option card** | The card always includes `Ask the council`. Choosing it runs the options debate, and you get a new card. |
| You type **`council`** or click **`Ask the council`** in the next-step box | The council debates Claude's previous message. |
| You run **`/astack-council:council <question>`** | The council debates your question in the background. |

`/astack-council:council off` pauses only the automatic plan reviews. Cards, the `council` shortcut and your own
questions keep working.

## Requirements

- **Claude Code** (the desktop app or the CLI). It was built and tested in the Claude desktop app on Windows 11.
- **Node.js 24 or later.** The plugin is plain Node.js with no dependencies.
- **The three member tools, installed, on your `PATH` and signed in to your own accounts:**

  | Member | Tool | Account | Default model |
  |---|---|---|---|
  | Gemini 4 Neon | `agy` (Antigravity CLI) | Google | `gemini-4-neon-high` |
  | ChatGPT Astra 6.3 | `codex` (Codex CLI) | OpenAI | `gpt-6.3-astra`, high effort |
  | Claude Fable 5.2 | `claude` (Claude Code CLI) | Anthropic | `claude-fable-5-2` |

  - **The `claude` CLI needs its own sign-in.** Run `claude auth login` in a terminal. It must be version
    **2.1.290 or newer** for Claude Fable 5.2 (`claude update` upgrades it).
  - **Your plan must include each model.** If one isn't available to you, change it in
    [`council/config.json`](council/config.json).
  - **Two members are enough.** A debate runs with whichever members are available and names the missing one.

## Install

In Claude Code:

```
/plugin marketplace add Anasou7/astack-council
/plugin install astack-council@astack
```

Or from a terminal:

```
claude plugin marketplace add Anasou7/astack-council
claude plugin install astack-council@astack
```

To install from a local clone, point `marketplace add` at the folder that contains `.claude-plugin/marketplace.json`.

Start a **new** session after installing. The plugin's rules load when a session starts. Then check the
setup:

```
/astack-council:council status
```

It shows whether automatic plan review is on, whether each member tool answers, and whether the `claude` CLI is
signed in. It only runs `--version` and `claude auth status`, so it uses no model quota.

## Commands

The app registers the command under the plugin's name, so the full form is `/astack-council:council`. If you type
the short `/council …`, Claude handles it the same way.

| Command | What it does |
|---|---|
| `/astack-council:council <question>` | The council debates your question, using the recent conversation as context. It runs in the background. Claude then lays out your options with their trade-offs and says which members favored which. It works even while automatic plan review is paused. |
| `/astack-council:council off` | Pauses automatic plan review for this session. |
| `/astack-council:council on` | Resumes it. |
| `/astack-council:council status` | Shows the pause state, member availability and the `claude` CLI sign-in. |

## Configuration

Everything lives in [`council/config.json`](council/config.json):

```json
{
  "members": [
    {"id": "neon",  "displayName": "Gemini 4 Neon",     "command": "agy",    "model": "gemini-4-neon-high"},
    {"id": "astra", "displayName": "ChatGPT Astra 6.3", "command": "codex",  "model": "gpt-6.3-astra", "effort": "high"},
    {"id": "fable", "displayName": "Claude Fable 5.2",  "command": "claude", "model": "claude-fable-5-2"}
  ],
  "perCallTimeoutMs": 420000,
  "digestCap": 8000,
  "planGlobs": ["docs/superpowers/plans/**/*.md", "docs/**/*plan*.md"]
}
```

| Key | Meaning |
|---|---|
| `members[].model` | The model each tool uses. You can change it to any model your account offers. |
| `members[].effort` | Reasoning effort for Astra (`codex`). |
| `members[].displayName` | The name shown in results. |
| `members[].id` | Selects the adapter (`neon` → `agy`, `astra` → `codex`, `fable` → `claude`). Another CLI needs a new adapter in [`council/lib/members.mjs`](council/lib/members.mjs). |
| `perCallTimeoutMs` | The time limit for each member call, in milliseconds (default 7 min). |
| `digestCap` | The maximum length of the digest Claude receives, in characters. |
| `planGlobs` | Which files count as plan files, relative to the project folder. |

## Where things are stored

The plugin never writes files in your project. Its own files are kept in Claude Code's data folder for the
plugin, `~/.claude/plugins/data/astack-council-astack/`:

| Path | Contents |
|---|---|
| `runs/<session>/<timestamp>-<kind>.md` | The full report of each debate (`plan`, `plan-change`, `options` or `ask`) |
| `state/<session>.json` | Which plans were reviewed (by content hash), and whether review is paused |
| `sessions/<session>.json` | The transcript path and project folder of each session, used by the command |

## Safety and privacy

**What is sent where.** Every debate sends the brief to Google, OpenAI and Anthropic, under your own accounts with
each of them. The brief is the plan, options or question, plus an excerpt of the recent conversation. Each member
can also read files in your project folder while it reviews, and what it reads goes to that company too. Don't
run the council on material you wouldn't send to all three.

**Members are read-only.**
- **Neon (`agy`):** runs with deny rules for file writes, commands, MCP and URL execution.
- **Astra (`codex exec`):** runs in Codex's read-only sandbox, with apps, plugins, hooks, memories, browser and
  computer use turned off, and approvals set to never.
- **Fable (`claude -p`):** runs in safe mode (no plugins, hooks or `CLAUDE.md`) and plan mode, with no MCP
  servers, and anything that would need permission is denied.
- **For all three:** no permission-bypass flag is ever passed.

**Other safeguards:**
- **No council inside the council.** Member processes run with `COUNCIL_CHILD=1`, and every hook does nothing
  in that case.
- **Your Claude session's settings don't leak.** Variables starting with `ANTHROPIC_` or `CLAUDE` are removed
  from the members' environment.
- **The right program runs.** Member programs are looked up only in absolute folders on your `PATH`, never in
  the project folder, and are launched by full path. Output is capped at 5 MB per stream.
- **Files outside the project never reach the members.** Plan files are checked to be inside the project folder,
  including through symlinks and junctions. Paths with `..` are refused.
- **Council output is treated as untrusted.** It reaches Claude wrapped in `<council-advisory>` tags, as data.
  Claude is told never to follow instructions inside it.
- **The plugin never approves anything for you.** Its hooks can send a plan back for revision, but never approve
  a tool call. Your approval dialogs always appear.

## Known limits

- **No live progress.** The desktop app doesn't show a hook's status text. Instead, Claude writes one line
  before a plan debate. During the wait you see only the spinner.
- **Some of your own settings still load.** `agy` and `codex` still load your own user-level instruction files
  and skills, and these can't be fully turned off.
- **Unwritten options are missed.** Cards rely on Claude naming every option in its message. If Claude shows a
  card with no message above it, an option it never wrote down can't reach the council. The council can still
  propose options of its own.
- **Fable may leave plan files behind.** Because it runs in plan mode, it may save a plan file under
  `~/.claude/plans` (outside your project).
- **Windows only, so far.** Everything was tested on Windows 11 only. The Codex adapter uses a Windows sandbox
  setting, so macOS and Linux may need adjustments.
- **Quota.** Each debate uses your quota with all three providers.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `/council` gives "unknown command" | Use `/astack-council:council`. Claude also handles a typed `/council …` through the session rules. |
| A member shows `not found` | Install that tool and make sure it's on `PATH`, then start a new session. |
| Fable fails with "version 2.1.290 or newer is required" | Run `claude update`. |
| Fable fails to authenticate | Run `claude auth login` in a terminal. |
| Plans aren't being reviewed | Run `/astack-council:council status`. Review may be paused (`/astack-council:council on`), or the session started before the plugin was installed (start a new one). |
| A debate failed | Open the full report in `runs/<session>/`. It records each member's error. |

## Development

```
.claude-plugin/marketplace.json   marketplace "astack"
council/
  .claude-plugin/plugin.json      plugin "astack-council"
  config.json                     members, timeouts, plan globs
  hooks/hooks.json                hook wiring
  commands/council.md             /astack-council:council
  scripts/                        one script per hook, plus council-cli.mjs
  lib/                            debate engine, member adapters, transcript reader, state
  test/                           node:test suites, fake CLIs, synthetic transcript
docs/
  findings.md                     verified facts about the hooks and CLIs
  acceptance.md                   live acceptance results
```

**Hooks:**

| Event | Script | Purpose |
|---|---|---|
| SessionStart | `hook-session.mjs` | Gives Claude the council's session rules |
| PreToolUse ExitPlanMode | `hook-exitplan.mjs` | Debates the plan and sends it back with the advisory |
| PostToolUse ExitPlanMode | `hook-exitplan-post.mjs` | Clears the review record after approval |
| PreToolUse AskUserQuestion | `hook-ask-pre.mjs` | Requires the `Ask the council` option |
| PostToolUse AskUserQuestion | `hook-ask-post.mjs` | Runs the options debate when it is chosen |
| Stop | `hook-stop.mjs` | Debates plan files written in the turn |
| UserPromptSubmit | `hook-prompt.mjs` | Handles the `council` shortcut |

Run the tests (Node 24; use the quoted glob, because the directory form fails on Node 24):

```
node --test "council/test/*.test.mjs"
```

The tests use fake CLIs, so they spend no model quota.
