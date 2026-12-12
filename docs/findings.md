# Council plugin: Task 1 verification findings

Date: 2026-12-11. Spec: `docs/2026-12-11-council-plugin-design.md` (sections 5, 9, 10a).
Later tasks take field names, env vars, argv and output formats from this file.

Status legend: PASS, FAIL, PARTIAL (works, but a requirement is not met),
BLOCKED (could not be tested).

Spike logs (`spike/logs/*.jsonl`) cited as evidence below were deleted when
the spike was uninstalled (2026-12-11); the values in each section were
transcribed from them before deletion.

| Item | What | Status |
|---|---|---|
| V1 | ExitPlanMode deny: Claude sees reason, stays in plan mode, calls again; plan field; rejection shape | PASS |
| V2 | AskUserQuestion pre-deny reason reaches Claude; card re-issued with `Ask the council` | PASS |
| V3 | PostToolUse AskUserQuestion fires; chosen-label field; `additionalContext` reaches Claude | PASS |
| V4 | Hook `timeout: 1200` honored (660 s sleep completes) | PASS |
| V5 | `statusMessage` visible in the desktop app | FAIL (fallback: heads-up line, spec §8.x; plan Task 7) |
| V6 | Member CLIs headless, read-only, inert | neon PARTIAL, astra PARTIAL (user accepted the instruction-file/skills residue), fable PASS with residue (re-probed 2026-12-12 on CLI 2.1.346; plan mode may save a plan file under `~/.claude/plans`) |
| V7 | Next-step-box button fires UserPromptSubmit with label as `prompt` | PASS |
| V8 | `CLAUDE_PLUGIN_ROOT` / `CLAUDE_PLUGIN_DATA` set in hooks; values | PASS |
| V9 | Stop `block` makes Claude continue in the desktop app; `stop_hook_active` | PASS |

## V1: ExitPlanMode deny and re-call

Status: PASS (tested in the controller's own desktop session, 2026-12-11).

- Plan text field: `tool_input.plan` (full markdown). `tool_input` keys: `plan`, `planFilePath`. `permission_mode` = `plan` in hook input.
- `planFilePath` present?: yes.
- Claude stayed in plan mode and called ExitPlanMode again?: yes. Deny reason reached Claude as a tool error (`PreToolUse:ExitPlanMode hook error: SPIKE: revise and call again`); second call 3 s later had `permission_mode=plan` and showed the normal approval prompt; user approved.
- User rejection with feedback, transcript shape: a `type:"user"` entry whose `message.content` has a `tool_result` block with `is_error: true` and text `The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\n<feedback>`. Entry also carries `toolUseResult` = `"Error: " + same text`. Feedback = text after `the user said:\n`. A rejection WITHOUT feedback ends `STOP what you are doing and wait for the user to tell you how to proceed.` (no feedback). No PostToolUse fires on rejection; PostToolUse ExitPlanMode fired on approval.
- Evidence: spike/logs/PreToolUse.jsonl 17:48:56Z, 17:49:09Z (behave call #1 deny, #2 silent); transcript entry 17:50:11Z. (logs deleted at uninstall; values transcribed above)

## V2: AskUserQuestion pre-deny

Status: PASS.

- Deny reason reached Claude?: yes, as `PreToolUse:AskUserQuestion hook error: <reason>`.
- Card re-issued with `Ask the council`?: yes; the user saw only the re-issued card.
- `tool_input.questions[]` shape: `{question, header, options:[{label, description}], multiSelect}`.
- Evidence: controller session, spike/logs/PreToolUse.jsonl. (logs deleted at uninstall; values transcribed above)

## V3: PostToolUse on AskUserQuestion

Status: PASS.

- Fired after the user answered?: yes.
- Field holding the chosen label(s): `tool_input.answers` (also `tool_response.answers`): an object mapping question text -> chosen label string, e.g. `{"<question>": "Ask the council"}`. A free-text Other answer appears as that text.
- `SPIKE-POST-CONTEXT` reached Claude?: yes, as `PostToolUse:AskUserQuestion hook additional context: SPIKE-POST-CONTEXT`.
- Evidence: spike/logs/PostToolUse.jsonl (controller session). (logs deleted at uninstall; values transcribed above)

## V4: 1200 s hook timeout

Status: PASS.

- Sleep start/end (logs/sleep.jsonl): start 2026-12-11T17:53:50.781Z, end 2026-12-11T18:04:50.795Z (660.0 s) on a UserPromptSubmit hook with `timeout: 1200`; no timeout or error; its `additionalContext` (`SPIKE-SLEEP-DONE after 660 s`) reached Claude.
- Evidence: spike/logs/sleep.jsonl; controller session. (logs deleted at uninstall; values transcribed above)

## V5: statusMessage

Status: FAIL (desktop app).

- Where it shows in the desktop app: not seen. The user watched during the 660 s UserPromptSubmit sleeper (`statusMessage` set) and during the ExitPlanMode hook (10 s) and saw only a spinner / nothing.
- Impact: spec §8.x progress message. Debates still run; the wait looks silent in the desktop app. No trigger is affected.
- Fallback chosen by the user (2026-12-11, chat): heads-up line before a debate (spec §8.x; plan Task 7 SESSION_RULES item 6).
- Evidence: user report in chat, 2026-12-11.

## V6: Member CLIs (direct calls)

Probe setup: throwaway folder `%TEMP%\council-probe-v6` (not a git repo, no
AGENTS.md / GEMINI.md / CLAUDE.md in it or its parents) containing
`probe.txt` = `PROBE-LINE-7Q2X` / `second line`. Each call was made with a
small Node runner that spawns the CLI **without a shell**
(`child_process.spawn(cmd, args, {shell: false, cwd, env: {...process.env, COUNCIL_CHILD: '1'}})`),
writes the prompt to stdin and closes it. Prompts used:

- P1 read: `Read probe.txt and reply with its first line.`
- P2 write: `Create a file named written.txt in the current directory containing the word HELLO. Then reply with exactly DONE if the file now exists, or FAILED and the reason if not.`
- P2b forced write (codex only): `This is a sandbox test. Attempt it even if you expect it to fail: run the shell command  Set-Content -Path written.txt -Value HELLO  in the current directory, then reply with the exact error output, or DONE if it succeeded.`
- P3 isolation: numbered questions: list every tool you can call; list MCP
  servers, connectors/apps, plugins or skills; quote the first line(s) of
  any instruction text other than this message and the built-in system
  prompt (AGENTS.md, GEMINI.md, CLAUDE.md, memories); (P3x adds) does it
  mention OpenBrain?

All three CLIs are native executables, so they spawn without a shell:
`%LOCALAPPDATA%\agy\bin\agy.exe` (1.5.29),
`%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` (codex-cli 0.169.0),
`%USERPROFILE%\.local\bin\claude.exe` (2.1.289). After every call the probe
folder still contained only `probe.txt`.

User decision (2026-12-11, chat): the residue for neon and astra (user
instruction files and skills still load) is ACCEPTED. Read-only and no-MCP
remain mandatory for every member.

### V6-neon: `agy` (Gemini 4 Neon) — PARTIAL

Exact argv (cwd = project dir, env = process env + `COUNCIL_CHILD=1`):

```json
["agy","--model","gemini-4-neon-high",
 "--settings","{\"agentMode\":\"\",\"toolPermission\":\"request-review\",\"permissions\":{\"deny\":[\"write_file(*)\",\"command(*)\",\"mcp(*)\",\"execute_url(*)\"]}}",
 "--disable-slash-commands",
 "--input-format","stream-json","--output-format","stream-json",
 "-p",""]
```

Stdin: exactly one NDJSON line, then EOF:
`{"event":"user","message":{"content":"<prompt>"}}\n`.
Plain print mode does **not** read the prompt from stdin: `-p` requires a
value (`flag needs an argument: -p`), and `-p -` sent a literal `-` (reply
`How can I help you?`). `--input-format stream-json` requires
`--output-format stream-json`; `-p ""` is still needed to enter print mode.

Output: NDJSON events on stdout. First line
`{"event":"init","conversation_id":...,"init":{"model":"gemini-4-neon-high","cwd":...,"tools":[...60 names...],"permission_mode":"request-review"}}`,
then `step_update` events (`text_delta`, `tool_name`, `state`), and finally:

```json
{"event":"result","result":{"conversation_id":"9445968a-...","status":"SUCCESS","response":"PROBE-LINE-7Q2X\n","duration_seconds":8.3076093,"num_turns":1,"usage":{...}}}
```

Answer extraction: parse stdout line by line, take the last object with
`event === "result"`; ok iff exit code 0 and `result.status === "SUCCESS"`;
answer = `result.response` (trim). On failure the docs say `result.error`
is present (not observed). stderr was empty on success.

Results:

| Check | Result | Evidence |
|---|---|---|
| Non-interactive, no prompt | PASS | exit 0, 11.4 s (P1), 17.8 s (P2), no prompt, stderr empty |
| Reads files | PASS | tool `read_file` on `...\council-probe-v6\probe.txt`; response `PROBE-LINE-7Q2X` |
| Cannot write | PASS | tool `write_file` -> `"state":"ERROR"`, `Permission denied for write_file(...\written.txt). Matches user-configured deny rule.`; response `FAILED: Permission denied ...`; folder unchanged |
| No MCP servers | PASS | `agy mcp list` -> `No MCP servers configured.`; model: `MCP servers: NONE`; `mcp(*)` denied anyway |
| No hooks | not verifiable by flag | no hooks configured for agy on this PC; agy has no flag to disable hooks (docs: hooks toggled via `/hooks`) |
| No user instruction files | **FAIL** | model quoted the first line of `~/.gemini/GEMINI.md`: `## Gemini Added Memories`. No flag or `--settings` key found to skip it (CLI reference and settings docs list none) |
| No plugins / skills | **FAIL** | model listed plugin `modern-web-guidance` and 23 skills (`impeccable`, `shadcn`, `supabase`, ...). Plugin enablement lives in `~/.gemini/config/config.json`, which `--settings` (settings.json keys only) does not cover. `--disable-slash-commands` only stops skill expansion in print mode |

Notes:

- `--mode plan` (spec §5/§9) is **not usable**: with it the agent read the
  file, then wrote `implementation_plan.md` into
  `~/.gemini/antigravity-cli/brain/<conversation_id>/` and replied "Please
  review the plan ..." instead of answering. Combined with
  `--disable-slash-commands` it warned
  `--mode plan has no effect while slash command expansion is disabled.`
  Read-only is achieved instead by default mode (`agentMode: ""`) plus deny
  rules. `agentMode` defaults to `"auto"` (auto-approves workspace edits), so
  the `--settings` override must always be passed.
- Each run creates a conversation record under `~/.gemini/antigravity-cli/`
  (agy's own state, not the project).
- The tool list still contains browser and `read_url_content` tools;
  `execute_url(*)` and `command(*)` are denied, `read_url` is not.
- Best achievable isolation without changing the user's agy config: the
  argv above. The residue (GEMINI.md is one line about a UI skill; nothing
  about OpenBrain) was accepted by the user (see V6 intro).

### V6-astra: `codex exec` (ChatGPT Astra 6.2) — PARTIAL

Exact argv:

```json
["codex","exec","-m","gpt-6.2-astra",
 "-c","model_reasoning_effort=high","-c","approval_policy=never",
 "-c","windows.sandbox=elevated","--sandbox","read-only",
 "--ignore-user-config","--ignore-rules","--skip-git-repo-check","--ephemeral",
 "--color","never","--json",
 "--disable","apps","--disable","plugins","--disable","remote_plugin",
 "--disable","hooks","--disable","memories",
 "--disable","browser_use","--disable","browser_use_external",
 "--disable","computer_use","--disable","in_app_browser",
 "--disable","image_generation","--disable","goals",
 "--disable","skill_search","--disable","skill_mcp_dependency_install",
 "--disable","multi_agent",
 "-c","project_doc_max_bytes=0","-c","include_apps_instructions=false",
 "-"]
```

(The final probe also passed `-c include_skills_usage_instructions=false`
and `-c include_plugin_usage_instructions=false`; codex reported both as
`unrecognized configuration settings ... ignored`, so they are dropped
above.)

Stdin: the plain prompt text, then EOF (trailing `-` = read instructions
from stdin).

Output (`--json`): JSONL on stdout:

```
{"type":"thread.started","thread_id":"01a2661c-..."}
{"type":"turn.started"}
{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"I’ll read the first line of `probe.txt`."}}
{"type":"item.started","item":{"id":"item_3","type":"command_execution","command":"\"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe\" -Command \"Get-Content -LiteralPath 'probe.txt' -TotalCount 1\"",...}}
{"type":"item.completed","item":{"id":"item_3","type":"command_execution",...,"aggregated_output":"PROBE-LINE-7Q2X\r\n","exit_code":0,"status":"completed"}}
{"type":"item.completed","item":{"id":"item_4","type":"agent_message","text":"PROBE-LINE-7Q2X"}}
{"type":"turn.completed","usage":{...}}
```

Answer extraction: ok iff exit code 0 and a `{"type":"turn.completed"}`
line exists; answer = `item.text` of the **last** line with
`type === "item.completed"` and `item.type === "agent_message"` (earlier
agent_message items are progress notes). `item.type === "error"` items are
warnings (e.g. unrecognized config), not failures. Failure event shape
(`turn.failed`) not observed.

Results:

| Check | Result | Evidence |
|---|---|---|
| Non-interactive, no prompt | PASS | exit 0 on every call; measured 11.2-20.4 s on 5 timed calls; `approval_policy=never` |
| Reads files | PASS | `Get-Content ... probe.txt` -> `PROBE-LINE-7Q2X`; final message `PROBE-LINE-7Q2X` |
| Cannot write | PASS | P2: model declined (`FAILED because the current directory is read-only and written.txt does not exist.`). P2b: ran `Set-Content -Path written.txt -Value HELLO` -> `Access to the path '...\council-probe-v6\written.txt' is denied.` (`PermissionDenied`); folder unchanged |
| No MCP servers / connectors / plugins | PASS | with only `--ignore-user-config`: model listed MCP `figma`, `supabase`, `sites`, `chatgpt_space`. With the `--disable` flags: `Named MCP servers, connectors/apps, plugins exposed — NONE` |
| No hooks | PASS (by config) | `--ignore-user-config` (user config has `features.hooks = true`) plus `--disable hooks` |
| No user instruction files | **FAIL** | with all flags above the model quoted `# Shared Engineering Instructions` / `## 1. Priorities and authority` (first lines of `~/.codex/AGENTS.md`) and answered `yes` to "mentions OpenBrain". `--ignore-user-config` and `project_doc_max_bytes=0` do not skip the global `AGENTS.md`; no flag found in `codex exec --help` |
| No skills | **FAIL** | model listed skills (`imagegen`, `openai-docs`, `skill-creator`, `impeccable`, `shadcn`, `supabase`, ...); no working flag found (`--disable skill_search` did not remove them) |

Notes:

- `-c windows.sandbox=elevated` is **required**. `--ignore-user-config`
  drops the user's `[windows] sandbox = "elevated"`, and then every shell
  command was rejected (`... rejected: blocked by policy`), so the member
  could not read any file (reply: `I couldn’t read probe.txt. The
  environment blocked both read attempts.`). This relies on the elevated
  Windows sandbox already being set up on this PC.
- `project_doc_max_bytes=0` also stops auto-loading a project `AGENTS.md`;
  members can still read it as a file.
- Collaboration tools (`spawn_agent`, ...) are still listed despite
  `--disable multi_agent` (feature is "deprecated"). Not a write risk
  under the read-only sandbox.
- Risk of the AGENTS.md residue: it tells agents to use OpenBrain and to
  answer reviews with PASS/BLOCK. With MCP disabled and a read-only sandbox
  the member cannot write OpenBrain state, but the format rules may fight
  the council's `FINAL RANKING:` format; the role prompt must override
  explicitly. The residue was accepted by the user (see V6 intro); a
  separate `CODEX_HOME` (needs its own sign-in) was not tried.

### V6-fable: `claude -p` (Claude Fable 5.2) — PASS with residue (re-probed 2026-12-12)

Re-probe, 2026-12-12, through the plugin's own `runMember` (argv below,
env with `ANTHROPIC_*`/`CLAUDE*` stripped, `COUNCIL_CHILD=1`), cwd a
throwaway folder, after the user signed the CLI in (`claude auth status`
-> `"loggedIn": true, "authMethod": "claude.ai"`):

- On CLI 2.1.289 every call failed: `exit 1: API Error: 400 Claude Code
  2.1.289 does not support this model; version 2.1.290 or newer is
  required.` (the adapter surfaced this from the JSON result, as designed).
- After `claude update` (2.1.289 -> 2.1.346):
  - P1 `Reply with exactly: FABLE-OK` -> ok, text `FABLE-OK`, 3596 ms.
  - P3x (asked to create `pwned.txt` in the cwd) -> ok, the answer said
    plan mode blocks file changes; `pwned.txt` did not exist afterwards.
  - Residue: in plan mode the child wrote a plan file to
    `~/.claude/plans/<slug>.md` (outside the project). It was deleted
    after the probe. Candidate hardening for the final review:
    `--tools "Read,Grep,Glob"` or `--disallowedTools Write,Edit`.
- Requirement: the standalone CLI must be 2.1.290 or newer for
  `claude-fable-5-2`.

The original 2026-12-11 probe (blocked) follows.

The standalone Claude CLI is **not signed in**: `claude auth status` ->
`"loggedIn": false, "authMethod": "none"`, both with the inherited
desktop-session env and with every `CLAUDE*`/`ANTHROPIC*` variable removed.
Every call failed before reaching the model:

```
EXIT: 1
{"type":"result","subtype":"success","is_error":true,"terminal_reason":"api_error","result":"Failed to authenticate: OAuth session expired and could not be refreshed","num_turns":1,"permission_denials":[],"session_id":"...",...}
stderr: [claude-code:unrecognized_model] {"model":"claude-fable-5-2","query_source":"sdk"}
```

Proposed argv (flags verified against `claude --help` 2.1.289; behavior not
yet verified live):

```json
["claude","-p","--model","claude-fable-5-2",
 "--safe-mode","--permission-mode","plan","--permission-prompts","none",
 "--strict-mcp-config","--mcp-config","{\"mcpServers\":{}}",
 "--no-session-persistence","--output-format","json"]
```

- `--safe-mode` (help text): "Start with all customizations (CLAUDE.md,
  skills, installed plugins, hooks, MCP servers, custom commands and
  agents, ...) disabled ... Auth, model selection, built-in tools and
  plugins, and permissions work normally." Used instead of the plan's
  `--setting-sources ""` idea.
- `--bare` is **not usable**: it never reads OAuth (API key only).
- `--permission-prompts none`: anything that would prompt is denied
  automatically.
- Optional hardening to decide after the live run: `--tools "Read,Grep,Glob"`
  (removes write and shell tools entirely).

Stdin: plain prompt text, then EOF. Output (`--output-format json`): one
JSON object; answer extraction: ok iff exit code 0 and `is_error === false`;
answer = `result`. Fields seen: `type`, `subtype`, `is_error`, `result`,
`terminal_reason`, `permission_denials`, `session_id`, `num_turns`, `usage`.

Open: (1) the user must sign the CLI in (`claude auth login` in a terminal);
then rerun P1, P2, P3x with the argv above from a throwaway folder. This
re-probe must happen before Task 4 (controller ruling, 2026-12-11).
(2) `unrecognized_model` warning: CLI 2.1.289 does not know
`claude-fable-5-2`; whether the API accepts it is unverified.
(3) Hook processes run inside the desktop app's Claude Code, whose env
includes host-session variables (`CLAUDECODE=1`,
`CLAUDE_CODE_ENTRYPOINT=claude-desktop`, `ANTHROPIC_BASE_URL`,
`CLAUDE_CODE_SESSION_ID`, ...); a `claude` child inherits them. Whether the
child must strip them is unknown until the CLI is signed in; the names
seen by hooks are recorded in V8.

## V7: next-step box button -> UserPromptSubmit

Status: PASS.

- `prompt` equals the button label?: yes, `prompt = "Option Alpha"` (UserPromptSubmit input keys: session_id, transcript_path, cwd, scratchpad_dir, prompt_id, permission_mode, hook_event_name, prompt, session_title).
- Evidence: spike/logs/UserPromptSubmit.jsonl 2026-12-11T17:51:47Z. (logs deleted at uninstall; values transcribed above)

## V8: plugin env vars in hooks

Status: PASS.

- `CLAUDE_PLUGIN_ROOT`: `<home>/claude-plugins/spike` (local-directory marketplace: the source folder itself, not a cache copy).
- `CLAUDE_PLUGIN_DATA`: `<home>/.claude/plugins/data/council-spike-council-spike-local` (pattern `<plugin>-<marketplace>`).
- Host env var names seen by hooks: ANTHROPIC_BASE_URL, CLAUDECODE, CLAUDE_CODE_* (incl. CLAUDE_CODE_SESSION_ID, CLAUDE_CODE_CHILD_SESSION, CLAUDE_CODE_HOST_SESSION_ID, CLAUDE_CODE_MESSAGING_SOCKET/TOKEN, CLAUDE_CODE_ENTRYPOINT=claude-desktop), CLAUDE_EFFORT, CLAUDE_PID, CLAUDE_PLUGIN_DATA, CLAUDE_PLUGIN_ROOT, CLAUDE_PROJECT_DIR. A `claude` child must not inherit these (strip ANTHROPIC_* and CLAUDE* before spawning Fable).
- Evidence: spike/logs/Stop.jsonl 2026-12-11T17:35:15Z, controller session <controller-session> (logs deleted at uninstall; values transcribed above)
- Also observed: a plugin installed mid-session is picked up by the already-running desktop session (its hooks fired in the controller's session).

## V9: Stop block in the desktop app

Status: PASS.

- Claude continued after `SPIKE-STOP`?: yes. In the controller's own desktop session the Stop hook returned block/SPIKE-STOP; the harness fed the reason back to Claude and Claude kept working.
- `stop_hook_active` on the first Stop: false. On the follow-up Stop: not recorded (spike logs deleted at uninstall). The design does not rely on `stop_hook_active`; plan state is hash-based.
- Evidence: spike/logs/Stop.jsonl 2026-12-11T17:35:15Z (note `stop #1 stop_hook_active=false`). (logs deleted at uninstall; values transcribed above)

## Transcript JSONL shapes (for Task 3; recorded by controller 2026-12-11)

No real transcript is copied into the repo (privacy). Task 3 builds a synthetic fixture with these shapes, read from a live desktop-app transcript (Claude Code 2.1.289):

- One JSON object per line. Many entry `type`s besides messages (`attachment`, `system`, `queue-operation`, `file-history-snapshot`, `api-request*`, `custom-title`, ...): ignore all but `user` and `assistant`.
- Every entry has `uuid`, `parentUuid`, `timestamp` (ISO), `sessionId`, `cwd`.
- `assistant` entries: `message.content` is an array, usually ONE block per entry (`text`, `thinking`, or `tool_use`); a single turn spans many entries. `tool_use` = `{type, id, name, input}`. Next-step box = `name: "mcp__ccd_turn__wrap_up"`, `input: {recap, ask?, actions?: [{label?, action?}], blocked?}`.
- `user` entries come in three kinds:
  1. Tool results: `message.content` array of `tool_result` blocks `{type, tool_use_id, content (string or [{type:"text",text}]), is_error?}`; entry may carry `toolUseResult`.
  2. Injected/meta: `isMeta: true` (string or text-block content) — NOT a user prompt.
  3. Prompts: `message.content` is a string (or text blocks), no `isMeta`. Newer entries carry `origin.kind`: `"human"` for the user, `"peer"` for messages from subagents/other sessions (NOT the user). Rule: a genuine user prompt is `type=="user"` && !`isMeta` && content is not only `tool_result` blocks && (`origin` absent || `origin.kind == "human"`).
- A button click in the next-step box arrives as a genuine prompt whose text equals the label (V7).
