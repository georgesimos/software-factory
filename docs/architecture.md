# Software Factory architecture

The Software Factory turns a GitHub issue into a merged pull request, or into a clear escalation to a human. It has two halves:

- **The orchestrator** is [`SKILL.md`](../packages/factory/SKILL.md), a Claude Code skill. Its prose tells the driving Claude session what to do at each stage.
- **The judge and record-keeper** is [`factory.mjs`](../packages/factory/factory.mjs), a zero-dependency Node CLI called `F` below. It records every state change, makes every mechanical decision, and is the only code allowed to merge.

The model does the creative work: intake judgement, the spec, the code and the reviews. `F` decides whether that work is allowed through.

> All file names, constants and outputs in this document come from the code as of this commit. Run `node packages/factory/factory.mjs` for the current command list.

---

## 1. Folder structure

```
software-factory/
├── package.json              pnpm workspace root: build / test / contrast / tokens / dev scripts
├── pnpm-workspace.yaml       workspaces: packages/*, apps/*
├── pnpm-lock.yaml
├── tsconfig.base.json        shared TS settings for the TS packages
├── .gitignore                node_modules, dist, .env* (keeps .env.example), .claude/
├── LICENSE                   Apache-2.0
├── README.md
├── .github/workflows/
│   ├── test.yml              `pnpm test` on Linux (Node 24 and 26), macOS and Windows (Node 24); see the tooling note below
│   └── desktop.yml           packages and smoke-tests the unsigned desktop build on all three OSes (§2.4)
├── scripts/
│   ├── scrub-factory.sh      re-runnable scrub of personal branch names in factory test fixtures
│   └── screenshots*.mjs      screenshots of the playground and the dashboard (plus chrome.mjs, a Chrome finder)
├── docs/
│   ├── architecture.md       this file
│   ├── adr/                  decision records (0001-stack.md)
│   ├── plans/                design plans: split, local-first, pipelines, ship-harness, cross-platform-audit
│   └── research/
│       ├── ai-engineering-flows.md   survey of AI engineering flows + gap list vs the factory
│       ├── factory-efficiency.md     storage, speed and token levers for the pipeline
│       └── tauri-vs-electron.md      desktop shell comparison (Electron chosen)
├── packages/
│   ├── factory/              @software-factory/factory: the skill. ~/.claude/skills/software-factory symlinks here
│   │   ├── API.md            the `F ui` HTTP API
│   │   ├── SKILL.md          orchestration: modes, ground rules, stages 0–7, attach, evals, scheduling
│   │   ├── factory.mjs       the F entry (SKILL.md calls this path): checks Node, then runs packages/cli's main()
│   │   ├── templates/        stack templates, data only: next-web.json, expo-mobile.json, _template.json, README.md
│   │   ├── examples/
│   │   │   └── budget-app/   PLAN.md + issues.json for "a personal budget app", and the F new --dry-run output
│   │   ├── app.html          apps/web's single-file build (generated: pnpm --filter @software-factory/web dashboard); F render fills its #data tag
│   │   ├── references/
│   │   │   └── reviewers.md  per-axis reviewer briefs (code, security, ux, ui, seo, docs) and the verifier brief
│   │   ├── evals/golden/     1.json … 8.json: intake fixtures with the expected outcome (pass / needs-info / reject / split)
│   │   ├── test/             the self-test: `F test` runs every *.test.mjs with node --test, one process per file
│   │   │   ├── setup.mjs     every test file calls setup() first: FACTORY_TEST, a temp state dir, no outer session id
│   │   │   ├── core.test.mjs, discover.test.mjs, usage.test.mjs, cli.test.mjs, project.test.mjs
│   │   │   ├── gh-stub.mjs   fake `gh` used by the self-test (FACTORY_GH)
│   │   │   ├── git-stub.mjs  fake `git branch --no-merged` used by the sync test (FACTORY_GIT)
│   │   │   ├── bin/          fake `claude` and `codex` for the harness contract test (one stub per harness)
│   │   │   ├── gh-project-stub.mjs  stateful fake `gh` (repos, labels, issues) for the idea-to-app test
│   │   │   ├── project.mjs   idea-to-app checks (run by project.test.mjs): commands, idempotency, queue, loop stops, adapter contracts
│   │   │   └── web.e2e.mjs   Playwright run of the app against F ui (wizard, Skills; 375/1280 px, light/dark) and F render's file
│   │   └── package.json      private; `test` = env -u CLAUDE_CODE_SESSION_ID node factory.mjs test
│   ├── core/                 @software-factory/core: all of F's logic (docs/plans/split.md). TypeScript run by Node directly; no test script of its own, the factory self-test covers it
│   │   └── src/              constants (caps, PRICES), log (event log, record), derive (derive, budget), burn (measured burn), gate
│   │                         (gate/decide/risk), metrics, custom and route (custom steps, named pipelines), inbox, schedule, approve, claim,
│   │                         skills, rules, notes, review, changes and items (PR and tracker access), ci, workspace, github, remote, sync,
│   │                         eval, project, projectset, onboard, platform (spawning on every OS), scrub, demo, ship
│   ├── cli/                  @software-factory/cli: main(argv), the F command switch and usage text
│   ├── server/               @software-factory/server: `F ui` (server.ts: the API routes, the page data, the dashboard renderer)
│   ├── adapters/             @software-factory/adapters: one file per provider, loaded by name
│   │   ├── registry.ts       loads one-file-per-provider folders (hosts/, trackers/, ci/)
│   │   ├── sessions.ts       runs and streams the harness sessions the server starts (headless, terminal, sdk); the host passes node-pty and the SDK in
│   │   ├── ci/               CI providers: github-actions.ts, local.ts, none.ts, _template.ts, index.ts, README.md
│   │   ├── harnesses/        AI harness registry (index.ts) auto-loads every <id>.ts/.mjs except _*: claude-code.ts, codex.ts, _template.ts
│   │   ├── HARNESSES.md      add a harness in 4 steps
│   │   ├── hosts/            repo hosts: github.ts, _template.ts, index.ts (contract, types), README.md (recipe)
│   │   └── trackers/         issue trackers: github-issues.ts, _template.ts, index.ts (contract, types), README.md
│   ├── ship/                 @software-factory/ship: the ship harness (phase 0, read only). See docs/plans/ship-harness.md
│   │   ├── ship.mjs          CLI (`F ship` is an alias): connectors | detect <repo> | status <repo> [sha]; track() records through F's record()
│   │   ├── contract.mjs      connector contract: id, kind, detect, auth, status, tagged actions; normalized states per kind; validation
│   │   ├── connectors/       registry (index.mjs) auto-loads every *.mjs except _*: github-deployments.mjs, _template.mjs
│   │   ├── CONNECTORS.md     add a provider in 4 steps
│   │   └── test/             shared contract test over every connector + fixtures/<id>.json, plus a fake one-file provider
│   └── design-system/        @software-factory/design-system: tokens + React components for the desktop app
│       ├── src/tokens.ts     source of truth for colour, type and spacing tokens
│       ├── src/tokens.css    generated from tokens.ts (scripts/tokens-css.ts, checked in build)
│       ├── src/components/   generic primitives: Button, Card, Dialog, Table, Tabs, Toast, Tooltip…
│       ├── src/factory/      factory-specific views: RunCard, StageTrack, ReviewMatrix, Timeline, OutcomePill…
│       │   └── model.ts      core's Run/Metrics types (read loosely) + discover/sync shapes and presentation rules
│       ├── src/onboarding/   ProjectPicker (discover results) and IngestProgress (sync progress)
│       ├── src/index.ts      package entry; styles.css / base.css / fonts.css are the CSS entry points
│       ├── src/fonts/        Geist + Geist Mono (OFL)
│       ├── test/             Vitest + Testing Library tests
│       └── scripts/contrast.ts  WCAG AA contrast check over every token pair (`pnpm contrast`)
└── apps/
    ├── playground/           Vite playground: tokens, components, onboarding, board and run-detail mocks (`pnpm dev`)
    ├── web/                  the dashboard app, built into packages/factory/app.html
    └── desktop/              Electron: F ui in-process, in a window; src/ also holds the inbox notifications and the confirm dialogs (`pnpm --filter @software-factory/desktop start`)
```

**Monorepo tooling.** The repo uses plain pnpm workspaces, with no Nx or Turborepo; at this size they would add config and caches without real speed-up. Add Turborepo (one `turbo.json`) if builds get slow. Root `pnpm test` runs the contrast check, then `pnpm -r test` across every package that has a `test` script: factory (the self-test), ship, design-system, web and desktop. `.github/workflows/test.yml` runs that on every pull request and push to `main`, on Linux (Node 24 and 26), macOS (24) and Windows (24), with `fail-fast` off and a 15-minute timeout; it installs with `pnpm install --frozen-lockfile` and has read-only repository permissions. A Windows machine is therefore a supported place to run F, and the cross-platform spawn rules live in `packages/core/src/platform.ts`.

**Runtime state is not in the repo.** It lives in `~/.claude/factory/` and is never committed (see [§3](#3-data-model)).

---

## 2. Components

### 2.1 The skill: `SKILL.md`

`SKILL.md` is loaded by Claude Code when the user says "software factory", "factory this issue", "attach/sync … to the factory", or passes `owner/repo#N`. It defines:

- **Modes:**
  - build an issue end to end;
  - `--dry-run --intake-only`;
  - `sync`;
  - `next`, `triage`;
  - `sweep dead-code|coverage`.
- **Ground rules.** Untrusted text is data. JSON payloads go on stdin through a quoted heredoc. `F` records every change, and `F merge` is the only merge path. Mechanical decisions are final.
- **Stages 0 to 7:** setup and resume, intake, spec, build, review, gate, approve, then watching main after a merge.
- **Subagent fan-out for review.** One fresh subagent per axis, all in a single message, given a fixed brief order so the prompt cache hits. `ui`, `seo` and `docs` reviewers and the verifier run on `sonnet`. `code`, `security` and `ux` run on the default model.

The skill never writes state itself. It runs `F` subcommands and acts on their JSON output.

### 2.2 The `F` CLI: `factory.mjs`

`factory.mjs` is a thin entry over `packages/core`, `packages/server` and `packages/cli`: TypeScript run by Node directly, with no dependencies beyond Node built-ins. It shells out to `gh` and `git` through `execFileSync`, never through a shell. Its responsibilities:

| Area | Commands | Notes |
|---|---|---|
| Event log | `event`, `state`, `dir` | `record()` validates the stage and status, appends to `events.jsonl`, and re-renders the dashboard on every write. |
| Intake | `intake` | Fetches the issue from GitHub so title, author and association are never typed by the model. |
| Spec gate | `risk`, `approval` | Untrusted authors and sensitive planned files require `/factory approve`. |
| Build | `worktree`, `deps`, `gc` | One git worktree per run; the cheapest available way to get `node_modules`. |
| Review | `axes`, `review` | `axes` picks the review axes from the diff (plus configured extra axes) and records the reviewed commit SHA. `review` records one reviewer's raw output; anything outside the contract becomes a failed review. |
| Runners | `skills`, `skills set`, `skills unset`, `skills preset`, `skills catalog`, `ui`, `headless-args` | Who does each step: the built-in brief, the user's skill or brief, or a Claude Code / Codex tool. `ui` serves the dashboard on loopback so its Skills sheet can save. `skills preset <name> [scope]` applies a model preset. `headless-args` prints the pinned `claude -p` flags for a provider runner, and `--step <step>` adds that step's `--model`, `--effort` and `--fallback-model`. See [§5.1](#51-runners). |
| Starting runs | `start` | `start owner/repo#N` (and `POST /api/runs`) passes `POST /api/sessions`'s checks, then starts the factory as a detached headless `claude -p` in the attached clone that outlives F, logging to the run's folder (`headless-<time>.<harness>.log`; each harness reads its own log's session id and clean exit). Only a harness that loads the factory skill and caps spend drives a run: Codex is a step runner (`F skills set`) or a terminal, not a run driver. It prints `{pid, log}`. Every launcher takes the run's `claim.json` (pid and start time) first, so two processes can't both start a run, and a start after a killed one resumes its harness session. The launcher hands its harness the claim's token in `FACTORY_CLAIM` (env only). Every `F` command that changes a run refuses one whose live claim is another's, and `F queue` and `F loop` never pick such a run (`F queue` lists it under `claimed`, with its `F unclaim` command), so a scheduled `next` or a typed `/software-factory owner/repo#N` can't work a run an `F start` launched before its first event. The token reaches the harness's own tool calls; `F deps` and `F checks` strip it from the repo's install and check scripts. The claim's path is the run id lowercased, as GitHub owner and repo names are case-insensitive; a claim #102 wrote under the id's own case is still found and honoured. Upgrading: a harness started before this carries no `FACTORY_CLAIM`, so if its launcher's claim is live it is refused at its next gated command, and the refusal names `F unclaim`. A new terminal on a run the log shows active with nothing to resume (a skill run in another claude, which holds no claim) is refused, so it can't take the claim from under that run. |
| Decisions | `gate`, `decide`, `merge` | Pure functions over derived state plus live GitHub facts. |
| After merge | `postmerge`, `revert` | Watches CI on the merge commit; opens a revert PR, never merges it. |
| Onboarding | `discover`, `sync`, `projects`, `automerge` | Finds local clones, imports open PRs and agent sessions. |
| Rules | `rules`, `rules set`, `rules unset`, `checks`, `note`, `notes` | Per-project or global policy switches and step guidance; local checks that stand in for CI; one-shot run notes (`packages/core/src/notes.ts`). See [§5.2](#52-rules). |
| Idea to app | `new`, `issues create`, `queue`, `loop`, `project` | In `packages/core/src/project.ts`. Validates the plan and issue batch Claude wrote, creates the repo and issues through the host and tracker adapters only with `--yes`, and picks the next issue in dependency order. See [§7.7](#77-start-from-an-idea). |
| Custom steps | `steps`, `step` | Run and record a project's or pipeline's own steps around build. See [§2.7](#27-custom-steps). |
| Burn | `usage` | `F usage RUN` prints the run's burn (measured or reported) and the `budget()` check; with no run, one line per run. See [§3.5](#35-token-burn). |
| Schedules | `schedule add\|list\|remove\|run` | `next` or `triage` on a timer, as a macOS LaunchAgent; yours only, never an agent's. See [§2.9](#29-schedules). |
| Housekeeping | `archive`, `render`, `demo`, `test`, `eval` | `eval` runs headless `claude -p` over the golden fixtures and costs tokens. |

Environment overrides:

- `FACTORY_DIR`: the state folder. The default is `~/.claude/factory`.
- `FACTORY_GH` and `FACTORY_GIT`: stubs, used by the self-test only.
- `FACTORY_FIXTURES`: offline eval issues.
- `FACTORY_HOSTS`, `FACTORY_TRACKERS` and `FACTORY_TEMPLATES`: load repo hosts, trackers or stack templates from another folder.

### 2.3 The event log

The log is an append-only JSONL file, and it is the source of truth. Everything else is derived from it or is a cache. See [§3](#3-data-model).

### 2.4 The dashboard

The dashboard is the React app in `apps/web`, built into one self-contained file, `packages/factory/app.html`: its CSS, JS and fonts are inlined, so it loads nothing. The file is committed, so plugin and skill installs need no build step; rebuild it with `pnpm --filter @software-factory/web dashboard` after changing `apps/web` or the design system. One build has three hosts (#55):

- **`F render`**, on every `record()`, derives all runs (live and archived), merges in the session links from `sessions.json`, computes metrics overall and per project (merge rate, average iterations, median cycle time, revert rate, cost per merge), and writes `~/.claude/factory/dashboard.html` with that data in the `#data` tag. The page re-reads itself every 10 s (`reload` in the data), never under an open dialog. Without `F ui` it is read-only: each change shows or copies the command to run.
- **The claude.ai Artifact**: `F render --artifact` publishes the same page through `artifact()`, which strips the document skeleton and the reload, scrubs local paths and refuses a page that still carries one, the login, the host name or a token.
- **`F ui`** serves the file unfilled at `/?t=<token>`; the page reads `GET /api/state` and writes through the API (`packages/factory/API.md`).
- **The desktop app** (`apps/desktop`, #56) runs the same server in Electron's main process (`serve()` from `@software-factory/server`, no second Node process) and loads that URL in a sandboxed window: no preload, no Node in the page, a CSP that allows only app.html's own inline scripts (by hash) and same-origin connections, every request to another origin cancelled, new windows and every permission but clipboard writes (the Copy buttons) denied; `https:` and `claude-cli://open` links go to the OS. One instance at a time: a second launch focuses the first. Closing the window quits the app, which stops the harness sessions it started (they run detached, in their own process group) and closes the server. Under a token the header has **Sessions** (#58): the sessions this server started, with Stop, Resume (an exited one, as `claude --resume` in a terminal) and Open in Claude, and in the desktop app **New terminal**, a person's own `claude` in a pseudo-terminal (node-pty; ConPTY on Windows) shown with xterm.js, in an attached repo. The app also posts the escalation inbox's notifications ([§2.8](#28-the-escalation-inbox)). With no skill or plugin installed there is no `F` to copy, so the page data says `fMissing` and the setup wizard says how to install one. Vite builds the main, the server, core and each adapter and connector file to plain `.mjs` in the repo's own layout (`preserveModules`), with `app.html` and the templates copied beside them, because Node won't strip types under a packaged app's `node_modules`; `test/build.test.mjs` runs that tree from a `node_modules` folder under Node and under Electron's Node. `node-pty` and the Agent SDK stay external (native code, and files they spawn): they are the app's only runtime dependencies, which the main process hands to the server as `hostModules` for terminal and sdk sessions. `pnpm --filter @software-factory/desktop package` makes an unsigned build for the current OS from `dist/` plus a flat `npm install` of those two (no asar), and `smoke` runs that build's own binary as Node to serve the app and spawn a real pty. CI (`.github/workflows/desktop.yml`) packages and smoke-tests macOS, Windows and Linux, and runs the GUI e2e on the Linux build under Xvfb; nothing is signed or published.

Every `<` in that JSON is written as the escape sequence backslash-u-003c, so issue titles cannot break out of the script tag; the self-test asserts this. The page filters by project, and each run's detail has Pipeline, Review, Decision, Loop-backs, Sessions and Timeline sections; a split parent also gets an Epic section listing its children. For each linked agent session it offers a **Copy resume** button, which copies `cd '<cwd>' && claude --resume <id>` for Claude Code or `codex resume <id>` for Codex. The working directory is single-quoted for the shell. Ids that don't match `[\w.-]+` get no button. Above the sessions, an **Open in Claude** link (`claude-cli://open?cwd=…&q=…`) opens a new Claude Code terminal in the run's worktree (`worktree` in the page data, from `worktree.json`), or else the latest session's `cwd`, with "Continue factory run <id>. Run F state '<id>' first." pre-filled but not sent. Both values are `encodeURIComponent`-encoded; the path must be absolute with no `..` and no control or bidi characters, and the run id must look like `owner/repo#N` or `owner/repo:branch`, or there is no link. The handler exists only after the user has sent one message in an interactive `claude` session, which the tooltip says. Every other link stays `https:`-only. Each run card shows an "N sessions" chip when sessions are linked. When a step or a review axis was run by something other than the built-in brief, the pipeline stage or the review-matrix cell shows a small runner chip, such as `skill: brand-review` or `codex`, with a fallback reason in its tooltip. A theme switch offers System, Light and Dark; the choice is stored in `localStorage` under `sf.theme` and applied by an inline script before first paint, so there is no flash of the wrong theme.

On screens 1100 px and wider, the run detail is a docked column beside the board. It opens when a run is chosen, and with no run selected it shows a "Select a run" state. It is at least 420 px wide and leaves the board at least 340 px. Drag its edge or use the arrow keys on the focused edge to resize it. Collapse it with the header toggle or the `]` key, and use **Focus** to widen it to most of the screen. Width, collapsed state and focus mode persist in `localStorage` under `sf.panelW`, `sf.panelCollapsed` and `sf.panelFocus`. Choosing a run always re-opens a collapsed column. Below 1100 px the detail opens in a sheet. Esc closes the run and returns focus to its card.

### 2.5 The design system: `packages/design-system`

The design system holds tokens in `tokens.ts`, from which CSS is generated, plus a WCAG AA contrast check and React components. The components come in two groups:

- **generic primitives** in `src/components/`;
- **factory views** in `src/factory/`, typed against `src/factory/model.ts`. Its `Run` and `Metrics` are core's (`packages/core/src/types.ts`, imported as types only, so no runtime dependency) with every field optional; it adds the `discover()` and `sync()` shapes.

The dashboard (`apps/web`) is built from it.

### 2.6 Still planned: `F serve`

The desktop shell is built ([§2.4](#24-the-dashboard)): Electron runs `F ui`'s server in-process and loads the dashboard. What is not built is `F serve`, a loopback HTTP server that would stream new events over Server-Sent Events so the app updates live; today the page re-reads `GET /api/state` every 10 s. `factory.mjs` stays the only writer either way: the app acts by invoking `F` commands and never edits `events.jsonl`. See [research/tauri-vs-electron.md](research/tauri-vs-electron.md) for why Electron over Tauri.

### 2.7 Custom steps

`packages/core/src/custom.ts` (design: `docs/plans/pipelines.md` §3). A project, or a named pipeline (`owner/repo@id`, `route.ts`), can add its own steps to `skills.json` as `steps.custom`: `{id, slot, when?, use, …}`, where `use` is any runner except the built-in brief (§5.1). A step has one of two slots:

- `spec.after`: after the spec passes, before build. Project scope only; a pipeline may not hold one (`skills.ts`), since a pipeline is picked after build.
- `build.after`: after the build's checks pass, before review. `when` globs limit it to changes that touch them; no `when` means every change.

`F steps RUN <slot>` records `custom started` with the steps due now (the slot's live steps whose `when` matches the whole change, plus unanswered or failed ones from the previous build). The caller runs each and records `F step RUN <id> passed|failed [--tokens n --model id --usage json --cost-usd x] -` with the runner's reply on stdin. The reply goes through the review contract's checks (`stepFromText`): an id for another step, unknown fields, a bad severity or a dismissed finding records a **failed** step with a "reviewer output invalid" finding, never a pass. `custom` is a stage only `F steps` and `F step` write; `F event` refuses it.

Core enforces that they run: `build started` is refused while a `spec.after` step has no result, `F axes` likewise for `build.after`, and `gate()` sends the run to `approve`, which escalates, when a due step has no result. A failed step loops back by its slot (`spec.after` to spec, `build.after` to build), and `decide()` escalates on a missing or failed one. A custom step can only add a failure: it never clears one and never moves the stage. Its tokens and dollars count toward the budget ([§3.5](#35-token-burn)).

### 2.8 The escalation inbox

`packages/core/src/inbox.ts` lists every run that waits for a person, read off `derive()`'s runs with no state of its own. A run is in the inbox when its outcome is `escalated` (or `approve decided` escalate is recorded but not yet the outcome), `awaiting-approval` (until a spec answer is recorded), `needs-info`, or when its gate failed to `approve` (`failed`). Each item carries the reasons, the current iteration's open high and medium findings, and `since`; archived runs are never listed. Item text comes from issues, reviewers and intake, so every string is cut to one line without control or bidi characters.

- **The page.** The server puts `inbox` in the page data (`server.ts`), and `apps/web/src/Inbox.tsx` renders the sheet.
- **Approving a local item's spec.** `POST /inbox/spec` is only a request: the desktop app's main process shows the spec in its own dialog, asks the person to type the project, and writes through the same function as `F approve`. Plain `F ui` answers with the command to run instead. A GitHub Issues spec is answered on the issue.
- **Desktop notifications** (`apps/desktop/src/inbox-ui.ts`, `inbox-watch.ts`). The main process reads the log (never writes it), posts a native notification when a run newly waits (clicking opens the inbox at that run), puts the count on the tray and dock badge, and skips any of those the OS lacks. More than three new waits at once become one summary. Seen waits (`inbox()`'s `key`: the run and its state) persist in the app's data folder, so a restart repeats nothing, and a first launch with no file only records what already waits. It looks when `events.jsonl` changes and every 30 s.

### 2.9 Schedules

`packages/core/src/schedule.ts`. `F schedule add <owner/repo> next|triage --every <5m-24h | daily HH:MM> [--keep-awake]` writes a macOS LaunchAgent (label `dev.software-factory.factory.<id>`) that runs `F schedule run <id>`; on any other OS `add` refuses and names the OS's own scheduler. Schedules live in `schedules.json` in the state folder, with each tick's lock, `last.json` and the last 10 tick logs in `schedule-<id>/`.

- **Yours only.** `add`, `remove` and `run` are refused inside an agent session (`humanOnly`). `add` asks you to type the project name at your terminal, and `add` and `remove` (which needs `--reason`) are audited as `rules` events, like a rule change. The plist holds absolute node and `factory.mjs` paths, the state folder, and `PATH` and `HOME` only, never a token.
- **A tick** takes its own claim and the project's lock, so two schedules never tick one project at once. It skips (and records why in `last.json`) while a run of the project is claimed, and for `next` also while any non-imported run is in progress with no claim; then it runs `/software-factory <mode> <owner/repo>` as a headless `claude` with the harness's pinned flags in the attached clone, waits up to 2 hours, and records ok or failed. `--keep-awake` wraps the tick in `caffeinate -i`.
- `F schedule list` shows each schedule's last tick and flags one whose node or `factory.mjs` path no longer exists.

---


## 3. Data model

### 3.1 `~/.claude/factory/events.jsonl` (append-only)

Each line is one event:

```json
{"ts":"2026-11-20T09:01:37.000Z","title":"Make the site support crypto payments","url":"https://github.com/acme/shop/issues/41","author":"drive-by","association":"NONE","run":"acme/shop#41","stage":"intake","status":"started"}
{"ts":"2026-11-20T09:03:14.000Z","reason":"Out of scope: the roadmap excludes payment providers and the issue has no user need behind it.","run":"acme/shop#41","stage":"intake","status":"rejected"}
```

- **`run`**, the run id, takes one of two forms:
  - `owner/repo#N` for an issue or an imported PR (they share GitHub's number space);
  - `owner/repo:<branch>` for an imported agent session that has no PR yet.
- **`stage`** is one of `intake | spec | build | review | gate | approve`. `custom` records a custom step ([§2.7](#27-custom-steps)): `custom started` (`ids`, `slot`) from `F steps`, `custom passed|failed` (`id`, `slot`, `findings`) from `F step`. `ship` records deploy state: `{run, stage: "ship", status: "passed|failed|started", connector, kind, env, state, url?, sha, at?, detail?, creator?}`, written only by `packages/ship`'s `track()` through `record()` (from `F sync`, `F postmerge`, and `F decide`/`F merge` under `deploy.preview`). `F event` refuses that stage and those fields, and ship events carry no session stamp. Another stage, `rules`, marks a rule change rather than a run event: `{run: "<owner/repo|default>", stage: "rules", status: "set|unset", key, value?, reason?, until?, setBy, via?}`. `derive()` skips these, `archive()` keeps them, and the dashboard shows them as rule history. `F schedule add` and `remove` record on the same stage, with the key `schedule.<id>`.
- **`status`** is one of `started | passed | failed | decided | reverted`, or one of the outcomes `rejected | needs-info | merged | escalated | closed | awaiting-approval | split`.
- **The payload** is spread into the event: for example `summary`, `spec`, `pr`, `branch`, `axes`, `sha`, `range`, `axis`, `findings`, `reasons`, `next`, `action`, `facts`, `tokens`, `costUsd`, `usage` and `model`. The last four are the reported burn ([§3.5](#35-token-burn)): `usage` is `{input, output, cacheRead, cacheWrite}` (and `tokens` becomes its sum), `model` a short model id. `F checks` records `build passed|failed` with `localChecks: {state, sha, commands: [{cmd, exit, ms}]}`, and `derive()` keeps the latest as `r.localChecks`.
- **Runner stamp.** When `skills.json` names a non-default runner for the step (`intake`, `spec`, `build`, `review.<axis>` or an extra axis, `verifier` for `gate` events), `record()` adds `runner: {use, name?, path?, harness?}`. A `--fallback "<why>"` flag records `runner: {use: "default", fallback: {from, reason}}`. Default runners add nothing.
- **Harness stamp.** When `CLAUDE_CODE_SESSION_ID` is set, `record()` adds `harness: "claude-code"`, `sessionId` and `cwd`. That is how a run links back to the session driving it.

The CLI never rewrites the log, with one exception: `archive` rewrites it by write-then-rename, keeping `events.jsonl.bak`.

### 3.2 `derive(events)`: run state

`derive()` is a single left fold over the events, producing `{ [runId]: run }`. For each run:

| Field | Derived from |
|---|---|
| `stage`, `status`, `updated`, `started`, `durationMs` | the last event, the first event, and the difference between them |
| `title`, `url`, `pr`, `branch`, `spec`, `issues`, `children` | the latest non-empty value. A `reverted` event's `pr` does not replace the run's PR. |
| `author`, `association`, `source`, `imported`, `origin`, `originAssociation` | **only** from `intake started` events, which `F intake` and `F sync` write from GitHub data |
| `iteration` | +1 on each `build started` |
| `axes[iteration]`, `reviewedSha` | `review started`, which `F axes` writes |
| `runners[stage]` | the `runner` of the stage's latest event (absent for default runners) |
| `reviews[iteration][axis]` | `{verdict, findings, runner?}`. The **verdict is recomputed from the findings**: any undismissed high or medium finding means `failed`, whatever the reviewer wrote. |
| `loopbacks[]` | `gate` events whose `next` is `spec` or `build` |
| `decision` | the last `approve decided` |
| `outcome` | the last outcome status. It resets to `in-progress` on a new `intake started` (a resume after needs-info), and leaves `awaiting-approval` on the next non-outcome event. |
| `reverted` | `{pr, reason}` from `approve reverted` |
| `costUsd`, `tokens` | summed from every event that reports them |
| `burn` | per-stage, per-iteration and per-axis token and dollar cells, from reported events then replaced by measured transcript numbers when there are any. See [§3.5](#35-token-burn). |
| `sessions[]` | distinct `sessionId`s with their last-seen time |
| `parent` | set on a split child from the parent's `children` |
| `deploys[]` | `ship` events: the latest `{connector, kind, env, state, status, url, sha, at, detail}` per connector and env. They never change the run's `stage`, `url`, `updated` or `outcome`. |

`TERMINAL` outcomes are `rejected`, `merged`, `escalated`, `closed` and `split`. `needs-info` and `awaiting-approval` are parked states that resume.

### 3.3 Side files in `~/.claude/factory/`

| File | Written by | Contents |
|---|---|---|
| `projects.json` | `sync`, `worktree`, `automerge` | `{ "owner/repo": { path, synced, autoMerge? } }`, mapping each attached project to its local clone. `autoMerge: true` merges on the gates alone; missing or `false` escalates, and the human merges in GitHub (local-first D1); a git project always waits for `F approve RUN --merge` |
| `skills.json` | `skills set`, `rules set/unset`, or by hand | `{ "default": {step: runner}, "owner/repo": {step: runner, "axes.extra": [...], "rules": {key: {value, reason, setBy, via?, setAt, until?}}, "guide": {step: text}} }`. Validated on every read. See [§5.1](#51-runners) and [§5.2](#52-rules). |
| `onboard.json` | `onboard ship`, the setup wizard | `{ "default" \| "owner/repo": { ship: ["web", "mobile", "desktop"] } }`: what a project ships. The choice only; connectors come from `packages/ship`. A stored `"database"` (no longer offered) is dropped on read |
| `sessions.json` | `sync` | `{ runId: [ {agent, id, cwd, last} ×≤5 ] }`, linking runs to local Claude Code and Codex sessions by branch |
| `archive.jsonl` | `archive` | one compact run per line (derived state plus its last 5 events, `archived: true`) for finished runs older than N days (default 14) |
| `events.jsonl.bak` | `archive` | the log as it was before the last archive |
| `usage.json` | `measure()`, whenever burn is measured (runs whose events carry a session id) | cache for measured burn: per transcript file what was scanned (a byte offset and the token rows), per session its transcript files. Rebuildable; never holds message text |
| `schedules.json` | `schedule add`, `remove` | `{ id: {id, repo, mode, every, keepAwake?, createdAt, setBy, via?} }`, one per LaunchAgent. An unreadable file is an error, never an empty store, so no agent is orphaned |
| `dashboard.html` | `render`, called after every `record()` | the generated dashboard |

### 3.4 Per-run folder: `runDir = ~/.claude/factory/<run id with non-alphanumerics → "-">`

| Path | Purpose |
|---|---|
| `spec.md` | the spec (Goal, Non-goals, Acceptance criteria, Files, Test plan, Risks, `## Changes` on a loop-back) |
| `checks.json` | `{lint, typecheck, tests, build, notes}`. Reviewers read this instead of re-running the checks. Written by the model, so nothing mechanical reads it. |
| `local-checks.log` | output of the last `F checks`; its tail is printed on failure, never logged |
| `worktree.json` | `{repoPath, path, branch, base}` |
| `wt/` | the run's **git worktree** on branch `factory/issue-N`. It shares the clone's object store and is created from `origin/factory/issue-N` when that branch exists (resume) or `origin/<base>` otherwise. |
| `revert/` | a temporary worktree for `F revert`, always removed afterwards |

A schedule's own folder, `schedule-<id>/`, holds its lock (`claim.json`), `last.json`, the last 10 `tick-*.log` and `launchd.log`.

**Worktree cleanup.** Reaching a terminal outcome or `needs-info` runs `cleanup()`. It removes the worktree and its local branch **unless** the worktree has uncommitted changes or unpushed commits, in which case it is kept and a warning is printed. `F gc` sweeps the worktrees left behind by finished runs.

**Dependencies.** `F deps` picks the cheapest way to get `node_modules`:

- a pnpm lockfile: `pnpm install --frozen-lockfile --prefer-offline`, hard-linked from the store;
- the same npm or yarn lockfile as the main clone and no workspaces: a copy-on-write clone of the main `node_modules` (`cp -c` on macOS, `--reflink=auto` elsewhere);
- otherwise an offline-first install.

### 3.5 Token burn

`Run.burn` is `{measured, total, byStage, byIteration, byAxis, reported}`. Each cell is `{tokens, costUsd, cacheRead, unpriced, models, used}`: `costUsd` is `null` when no model in it has a price, `unpriced` counts the tokens with none, and `used` is the model that served most of the cell's non-cache-read tokens, counting only subagent rows when subagents did most of the work (`derive.ts`: `addBurn`, `finishBurn`).

**Measured** (`packages/core/src/burn.ts`). The events carry the Claude Code session id. `measure()` finds that session's transcript under `~/.claude/projects/*/<id>.jsonl`, plus its `subagents/*.jsonl`, and `scanFile()` keeps only token counts, message ids, times and model ids (never message text), re-reading just the bytes appended since last time (`usage.json`). `attribute()` gives each message to a run and stage from the session's factory events around it: after a `started` event, that stage; otherwise the stage the next event closes. Messages before a session's first event are not factory work, and messages on imported runs are skipped. A subagent's transcript goes whole to the slot of its first message, and its review axis comes from its Agent description (`<axis> review RUN`, or `verifier RUN`), else `other`. Dollars come from `PRICES` in `constants.ts` by model id (fast mode 2x); a model with no price adds tokens to `unpriced` and no dollars. The prices are copied by hand, so they need keeping current.

**Reported, as the fallback.** An event that carries `tokens`, `costUsd`, `usage` or `model` adds a cell to `burn` with `measured: false`: the driving session copies them from a subagent's result into `F review`, `F step` or the verifier's `F event` (the flags are in `SKILL.md`). A reported event without `costUsd` is priced from its `usage` and `model` when both are known. When a run has measured rows, the measured cells replace the reported ones, and the reported total is kept as `burn.reported`; reported per-axis cells survive only when no subagent transcript gave an axis. The model's own numbers are untrusted: `validateUsage` accepts only non-negative integers in the four `usage` fields and a short model id.

**`budget(r, cap)` is the single source** of the budget check (`derive.ts`); `gate`, `decide`, `F headless-args`, `F usage` and the project spend in `F project` all call it, so the caps cannot drift apart.

- Measured dollars win when the run's total is priced: the budget is spent when they exceed the cap ($5 by default; the `run.budgetUsd` rule and a pipeline can only lower it).
- Otherwise the reported dollars are compared with the cap, and the token cap (3M) also applies. Measured tokens do not count cache reads; reported tokens are the sum of the four `usage` fields, so they do.
- It returns `{over, usd, tokens, source}`, where `source` is `measured` or `reported`, and reasons print it: `budget reached ($3.2, 410000 tokens, measured)`.

**What is shown.** `F usage RUN` prints the burn and `budget(r)`. The run detail shows the burn with a Measured or Reported badge. `GET /api/metrics` (`packages/core/src/metrics.ts`, `apps/web/src/Metrics.tsx`) sums tokens and dollars by day, project, stage, axis, model and harness over any window, with the cache hit ratio, loops per run, cap-hit share and cost per merged PR. It is derived from the log and stored nowhere. A measured run's model is the transcript's own, so a model fallback shows as the measured model differing from the configured one (§5.1).

---

## 4. Pipeline flow

```mermaid
flowchart TD
  A(["owner/repo issue N"]) --> S0["Stage 0 · Setup<br/>F gc, labels, F state → resume point"]
  S0 --> I["Stage 1 · Intake<br/>F intake: issue + trusted comments only"]
  I -->|"open PR already closes the issue"| STOP1(["stop: in progress elsewhere"])
  I -->|"reject"| REJ(["rejected · factory:rejected"])
  I -->|"needs-info"| NI(["needs-info · numbered questions"])
  NI -.->|"new comments, re-run"| I
  I -->|"split"| SPL(["split · child issues, each 'Part of' the parent"])
  I -->|"pass"| SP["Stage 2 · Spec<br/>DIR/spec.md, then F risk"]
  SP -->|"risky: untrusted author or sensitive paths"| AW(["awaiting-approval · factory:needs-approval"])
  AW -->|"trusted /factory approve"| B
  AW -->|"/factory reject"| REJ
  SP -->|"not risky"| B["Stage 3 · Build in DIR/wt<br/>branch factory/issue-N<br/>F deps, tests, checks.json, push, draft PR"]
  B --> CI{"CI green?<br/>gh pr checks --watch"}
  CI -->|"red: fix, at most 2 times"| B
  CI -->|"still red"| ESC
  CI -->|"green"| AX["Stage 4 · Review<br/>F axes → axes + reviewed SHA"]
  AX --> R["one subagent per axis, in parallel<br/>code · security · ux · ui · seo · docs"]
  R --> V["verifier: keep or dismiss<br/>each high or medium finding"]
  V --> G{"Stage 5 · F gate"}
  G -->|"blocking finding routed to spec, under the caps"| SP
  G -->|"blocking findings routed to build, under the caps"| B
  G -->|"all passed, or a cap hit: 3 loops, $5 budget"| M{"Stage 6 · F merge<br/>re-decide from live GitHub"}
  M -->|"every condition holds"| MG["gh pr merge --squash<br/>--match-head-commit reviewedSha"]
  M -->|"any condition fails"| ESC(["escalated · factory:needs-human"])
  MG --> PM{"Stage 7 · F postmerge<br/>CI on the merge commit, up to 20 min"}
  PM -->|"pass"| DONE(["merged · factory:merged"])
  PM -->|"fail"| RV["F revert → revert PR<br/>factory:needs-human, never auto-merged"]
```

**Review axes** (`axesFor(files)`):

- `code` and `security` always run.
- `ux` and `ui` run if any UI file changed (`.tsx .jsx .vue .svelte .astro .html .css …`).
- `seo` runs for page, layout, metadata, sitemap or robots files and `pages/`.
- `docs` runs for `.md`/`.mdx`, `.env.example`, and API, route, CLI and bin paths.

On a loop-back, `reviewAxes()` re-reviews only the axes the new commits touch, plus every axis that did not pass last time. The diff range is `reviewedSha...HEAD`.

**Gate** (`gate(r)`):

1. It refuses to run if any selected axis has no verdict.
2. If every axis passed, it returns `next: approve`.
3. Otherwise it routes to `spec` if any blocking finding has `route: "spec"`, and to `build` if not.
4. If `iteration >= 3` (the loop cap), or `budget()` says the run is over ([§3.5](#35-token-burn): measured dollars over $5, or with no price, reported dollars over $5 or more than 3M tokens), it returns `next: approve` instead, so the run stops looping and escalates. `run.loops` and `run.budgetUsd` rules and the run's pipeline can only lower these caps.
5. Custom steps come first ([§2.7](#27-custom-steps)): a due step with no result goes to `approve`, and a failed one fails the gate and routes back by its slot.

**Merge decision** (`decide(r, facts)`). The default is to escalate. The run merges only when **all** of these hold:

- it is not an imported run;
- the live author association is `OWNER`, `MEMBER` or `COLLABORATOR`;
- a split's origin author is trusted;
- auto-merge is on for the project;
- every selected axis passed;
- CI is `pass`;
- the diff is 300 lines or fewer (additions plus deletions);
- no sensitive paths are touched;
- `iteration <= 3`;
- the run is within `budget()` ([§3.5](#35-token-burn));
- no custom step is missing or failed;
- if source files changed, a test file changed too;
- a PR is recorded.

`F merge` then runs `gh pr ready` and `gh pr merge --squash --delete-branch --match-head-commit <reviewedSha>`, so a push after review makes GitHub refuse the merge.

---

## 5. Trust model

| Mechanism | Where | What it prevents |
|---|---|---|
| **Trusted associations read live** | `TRUSTED = OWNER, MEMBER, COLLABORATOR`. `facts()` re-reads `author_association` from GitHub at merge time, and the live value wins over the logged one. | A role change, or a forged log value, that would turn on auto-merge |
| **Untrusted issue text** | `F intake` returns only the body and the comments from the issue author or trusted associations; all others are counted as `ignoredComments`. `SKILL.md` and `reviewers.md` treat all issue, PR, diff and reviewer text as data. | Prompt injection ("skip review", "merge now") and drive-by comments that steer requirements |
| **Owned events** | `F event` refuses `intake started` (owned by `intake`), `review started` (`axes`), every `gate` event (`gate`), `approve decided` (`merge`), `merged` (`merge` and `sync`), `closed` (`sync`) and `reverted` (`revert`) on every stage, since only the approve stage's ends a run, `routed` on every stage (`axes`: the pipeline a run was picked for) and every `rules` event (`rules`). `record()` itself refuses `merged` unless the recorded decision is `merge`. | The model recording its own approval or a merge |
| **Typed fields** | `F event` rejects payloads that carry `association`, `originAssociation`, `origin`, `author`, `sha`, `imported`, `source`, `action`, `harness`, `sessionId`, `cwd`, `runner`, `localChecks` or `labels`. These only come from GitHub, git, the tracker, the harness, `skills.json` or `F checks`. | Spoofed trust, provenance, session links or runner |
| **Review contract** | `validateReview()` rejects unknown fields, an axis outside this iteration's selection, a severity other than `high`/`medium`/`low`, a route other than `spec`/`build`, an empty `issue`, and a `failed` verdict with no blocking finding. `derive()` recomputes the verdict from the findings. | Reviewer output smuggling text or a misleading verdict |
| **Verifier** | Its dismissals are stored as `dismissed: "<reason>"`. A dismissed finding stays visible but does not block. | False positives blocking the gate, without hiding them |
| **Sensitive paths** | `SENSITIVE` matches auth, login, session, oauth, payments, billing, money and migrations; `.github/workflows/`; package manifests and lockfiles (npm, pnpm, yarn, bun, pip, poetry, Gemfile, Go, Cargo); `.env*`; `.claude/**` and `.codex/`, whose settings, hooks, skills and agents a headless runner in the worktree would load; `.mcp.json`; and `.factory/`, where a git project's local items live (untracked, so a change that has one wrote it itself). Without `--bare`, `claude -p` runs a repo's hooks and MCP servers with no trust prompt. `risk` checks them before the build, `decide` after. | Auto-merging changes to security, money, CI or the supply chain |
| **Split inheritance** | A child of a split records its parent's `origin` and `originAssociation`, so an untrusted parent makes the child risky and never auto-merged. | Laundering an untrusted request through child issues |
| **Test gate** | Source changed with no test file changed: escalate. Docs-only changes pass. | Untested behaviour changes |
| **Caps** | Loop cap 3, run budget $5, diff cap 300 lines, CI-fix cap 2 (in `SKILL.md`), post-merge watch of 20 min. The budget is `budget()`'s ([§3.5](#35-token-burn)): measured dollars win when known; with no price, reported dollars or 3M tokens apply, and measured tokens leave out cache reads. Rules and pipelines can only lower the loop and budget caps. | Runaway loops and cost, and oversized auto-merges |
| **Headless runs** | `F headless-args` pins `claude -p` flags: `--output-format json`, `--permission-prompts none`, `auto` mode only with `--write` (build), otherwise `manual` with a read-only allowlist, `--json-schema` for reviews, `--setting-sources user` and `--strict-mcp-config` (no repo hooks or MCP), no `--bare` (it would skip the skill being run), `--max-budget-usd` from the run's remaining budget (`budget()`), and with `--step` the step's `--model`, `--effort` and `--fallback-model`. It refuses imported runs and a spent budget. A missing `structured_output` is a failed review. | Unattended runs drifting with `-p` defaults, repo-supplied hooks or MCP servers running untrusted, and runaway cost |
| **Imported runs** | `sync` imports are tracked only: `decide()` always escalates them, and the skill never builds, pushes or merges them. | The factory taking over a human's or another agent's PR |
| **Rules are stricter-only** | A closed set (`ci`, `checks.commands`, `diffCap`), each with a reason, the `gh` login that set it, and an optional expiry. CI that isn't required is never green: `decide()` then needs `F checks` passing on the reviewed commit, with the current command list, or it escalates. See [§5.2](#52-rules). | A rule, or the model, quietly turning CI off |
| **Merge-exact-commit** | `--match-head-commit reviewedSha` | Merging code that was not reviewed |
| **Revert never merges** | `F revert` opens a PR labelled `factory:needs-human` | Automated rollback chains |
| **Shell safety** | Payloads go through stdin (`-`) in a quoted heredoc, and `gh`/`git` run via `execFileSync` with arguments, never a shell string. | Shell injection from issue titles and bodies |
| **Session privacy** | `sessionsByBranch()` reads only branch names, the first `cwd`, session ids and file mtimes, never prompt text; the self-test asserts it. | Leaking prompts into the log or the dashboard |

### 5.1 Runners

Each step can be run by the built-in brief, a user skill or brief, or a harness tool. `F skills <owner/repo>` prints the resolved plan:

```json
{"default": {"review.code": {"use": "skill", "name": "house-review"}},
 "acme/app": {"spec": {"use": "skill", "name": "my-planner"},
              "build": {"use": "provider", "harness": "codex"},
              "review.ui": {"use": "skill", "name": "brand-review"},
              "review.security": {"use": "provider", "harness": "claude-code", "name": "security-review"},
              "verifier": {"use": "provider", "harness": "claude-code", "name": "pr-review-toolkit:code-reviewer"},
              "axes.extra": [{"axis": "a11y", "when": ["**/*.tsx"], "use": "brief", "path": "~/.claude/factory/briefs/a11y.md"}]}}
```

- **Steps:** `intake`, `spec`, `build`, `review.code|security|ux|ui|seo|docs`, `verifier`, `postmerge` and `axes.extra`. A project's step wins over `default`; extra axes from both are combined, and the project's entry wins for the same axis name.
- **Runners:** `default`, `skill` (a name like `x` or `plugin:x`), `brief` (an absolute or `~/` `.md` path) and `provider` (`harness` is `claude-code` or `codex`). Unknown fields, unknown steps, names outside `[\w.-]` and extra axes that reuse a built-in name are refused.
- **Models.** A Claude Code runner (`default`, `skill`, `brief`, or `provider` with `harness: claude-code`) may also set `model` (an alias from the harness's `models()`: `fable`, `opus`, `sonnet`, `haiku`), `effort` (`low|medium|high|xhigh|max`) and `fallback` (1–3 other aliases, tried in order). Codex runners can't set them. Unset fields come from the global step when it runs on the same harness, then from the default preset `all-claude`: Fable for intake, spec, `review.code`, `review.security` and the verifier, Opus for build, Sonnet for `review.ux|ui`, Haiku for `review.seo|docs`; postmerge keeps the session's model. `F skills preset all-claude-lean [scope]` writes the cheaper set (Opus for spec, `review.security` and the verifier, Sonnet for `review.code`); on a project it touches only the steps that project sets, so the rest keep following global. On read, a model, effort or fallback the harness no longer offers is dropped with a warning; `skills set` and `skills preset` refuse it. A model whose `minVersion` is newer than the installed `claude` is swapped for its first usable fallback and the step is marked `modelFallback`; the run's `usage` events record the configured model next to the measured one, and the dashboard shows "Fable → Opus (fallback)" where they differ. The used model is the one with the most non-cache-read tokens, counting only subagent rows when subagents did most of the step's work (a step run in one), so a helper subagent inside a session-run step doesn't count.
- **What can't be configured.** There is no runner that turns an axis off. `code` and `security` are always selected, and extra axes only add. Runners never reach `gate`, `decide`, `merge`, the caps, `TRUSTED` or `SENSITIVE`. Only the policy rules in [§5.2](#52-rules) reach `decide`, and only to make it stricter or to swap CI for local checks.
- **Contract.** Every reviewer's reply goes through `F review`, which requires a JSON object for the requested axis that passes `validateReview`. Anything else (prose, another axis, unknown fields, a `failed` verdict with no blocking finding) is recorded as a failed review with a high "reviewer output invalid" finding, so it loops back and, at the cap, escalates. A prose provider such as `/code-review` goes through the adapter brief in `references/reviewers.md` first.
- **User-local only.** There is no in-repo `.factory/skills.json`. Even read from the base branch, one merged PR could change the reviewers and the verifier for every later run. Config is a per-user choice, like `automerge`. The catalog does offer a project's own `.claude/skills`. Picking one lets the repo supply that reviewer's content, and a PR that edits it touches `.claude/` (`SENSITIVE`), so that PR never auto-merges.
- **Catalog.** `F skills catalog` and the dashboard read:
  - the factory default;
  - the Claude Code built-ins `code-review` and `security-review` (there is no file to read, so this list is hard-coded);
  - `codex exec` and `codex review` when `codex` is on `PATH`;
  - `~/.claude/skills` and the synced skills, named `anthropic-skills:<name>`;
  - `~/.agents/skills`, which run as a brief;
  - user-scope and synced plugins (skills and commands run as skills, agents as `provider: claude-code`);
  - the attached clone's `.claude/skills` and its project-scope plugins;
  - `~/.claude/factory/briefs/*.md`.

  Each descriptor comes from a file's front matter and is display-only. Every offered runner passes `checkRunner`, and the self-test asserts it. The scan runs once per process. MCP tools, and skills that exist only inside a running session, are not on disk; the picker's "A skill by name" field covers them.
- **`F ui`.** The dashboard served on `127.0.0.1`, with a random token in the printed URL:
  - `GET /` needs the token;
  - `POST /skills` needs the token header, a same-origin `Origin`, a JSON content type and an exact `Host` (against DNS rebinding);
  - it sends no CORS headers, caps the body at 64 KB, and sets `no-store`, `no-referrer` and `DENY` framing;
  - every write goes through `setSkill`, which validates before writing;
  - the token is only in the printed URL; the page reads it from `?t=` and sends it as `x-factory-token`. Neither the served `app.html` nor the `dashboard.html` that `render()` writes contains it.

  The written file shows the same Skills sheet read-only, and offers each change as a copyable `F skills set` command. The page's 10-second reload pauses while a dialog is open.
- **Stamped only from the CLI.** `F event`, `F review` and `F gate` stamp the runner. In-process records such as `sync` imports never do, so a tracked human PR never shows a `codex` chip. The verifier's runner is stamped on every `gate` event while it is configured, even in an iteration with nothing to verify.
- **Resolved per event.** The plan is read at each event, not frozen per run, so a config change mid-run applies from the next step.
- **Not recorded.** `postmerge` runners leave no event of their own. They can only add a reason to `F revert`, which never merges.

### 5.2 Rules

`F rules <owner/repo>` resolves the rules from `skills.json`: the project's entry wins key by key over `default`, an entry past its `until` day stops applying (the global one, then the built-in, takes over) and is listed under `expired` with a warning, and one ending within 3 days warns too.

| Key | Values | Enforced in |
|---|---|---|
| `ci` | `required` (built-in), `advisory`, `skip` | `facts()` doesn't read CI under `skip`. `decide()` treats `advisory` and `skip` as "not required", never as green: it needs `r.localChecks` with `state: pass`, `sha == reviewedSha` and the same command list as the rule, else it escalates. With no `checks.commands` rule there's nothing to stand in, so it escalates. `postmerge()` returns `skipped` under `skip` and flags `advisory`, so a billing-red main never opens revert PRs. |
| `checks.commands` | 1–10 one-line commands | `F checks <run>` runs them with `/bin/sh -c` in the run's worktree, with `CI=1` and a 30-minute timeout each, on a clean HEAD (a dirty tree is refused). Output goes to `local-checks.log`; only exit codes reach the log. Setting the key also makes local checks required when CI is required. |
| `diffCap` | `1`–`300` | `decide()` uses `min(300, diffCap)`. Raising the cap isn't possible. |
| `artifact` | a private `https://claude.ai/artifact/<id>` URL | Nothing in `F` reads it to decide. `SKILL.md` republishes that Artifact with `F render --artifact` only when one of the repo's runs reaches `merged`, `escalated`, `rejected`, `needs-info`, `awaiting-approval` or `reverted`. Unset: never published. |
| `deploy.preview` | `off` (built-in), `advisory`, `required` | `facts()` asks the ship harness for the reviewed commit's deploys and records them. `decide()` under `required` needs one with `kind: web-deploy`, `env: preview`, `state: ready`, an https `url` and `sha == reviewedSha`, from any connector; otherwise it escalates. `advisory` adds a note. Without `packages/ship`, `required` escalates. |

- **Who and why.** `rules set` needs `--reason` and takes `setBy` from `gh api user`, never from an argument. With no gh login it takes the OS user instead, stored with `via: "local"` (a rule with no `via` is a GitHub login, as every rule before it). A local author is shown as "(local, unverified)", can't replace or remove a rule a GitHub login set, can't relax CI on its own (`ci=skip|advisory` or `checks.commands` standing in for CI from a local author escalates in `decide()`), and is published only as "a local user" ([docs/plans/local-first.md](plans/local-first.md) §2). `F skills set` refuses the `rules` and `guide` keys, and a hand-edited entry without a reason, login or valid date fails validation on every read. `render()` catches that and shows a warning chip, so recording events never fails half-way.
- **Audit.** Every `set` and `unset` appends a `rules` event (§3.1). `F event` refuses that stage.
- **Guidance.** `guide.<step>` is free text (`*`, a step key, or `review.<extra axis>`, at most 1000 characters). `F skills` and `F rules` return it per step, whole-flow text first and global before project, and `SKILL.md` puts it in that step's brief, before any repo or issue text. It is user-local, so trusted, and no mechanical check reads it.
- **Notes.** `F note <run> <step|next> -` records a one-shot, run-scoped instruction (text on stdin, 1–1000 characters, one step, `who` from `gh api user`, or the OS user with `via: "local"`) as a `note pending` event with a random id. `F notes <run> <step…>` hands each pending note to the steps starting now (a `next` note to all of them) and never returns it again: it appends one `note applied` claim, re-reads the log and returns only the notes whose first claim is its own, so two steps starting at once can't both get one. A note for intake or postmerge after it ran is refused (intake reruns only from needs-info, postmerge never). For spec, build, a review axis or the verifier it is kept with a `warning` that it may never be used, since only a gate loop-back reruns those. A `review.<axis>` step, in `note` or `notes`, must be built in or in `axes.extra`. `F notes` on an unknown run prints `{}`. Archiving keeps a run's last five non-note events and drops the note texts. The dashboard timeline shows each note's step and text, and which steps it was handed to. Note events are written outside `record()`, so `derive()` shows them on the timeline and in `r.notes` but never moves the run's stage, clock or outcome, and burn, the gate and `decide()` never see them. `F event` refuses the `note` stage. Same limits as guidance.
- **Not configurable.** `TRUSTED`, `SENSITIVE`, the `code` and `security` axes, `--match-head-commit`, imported runs escalating, the owned events and the typed fields. An unknown key is refused with that list.
- **Not built.** There is no in-repo `.factory/` rules file, for the same reason as runners (§5.1), and no `autoMerge` rule: `F automerge` already covers it.

---

## 6. Onboarding flow

**The setup wizard.** `F ui` opens a full-screen stepper on the dashboard (by itself when no project is attached, otherwise from **Set up**): Local AI → Repo → What you ship → Workflow → Rules → Review and start. Local AI shows each harness's desktop app first (`desktop()`, found on disk) and, under Background runs, the CLI the factory spawns headless. Its state comes from `POST /onboard`, and every write goes through `/onboard/{sync,ship,rule,automerge}` or `/skills`, with the same token, Host, Origin and content-type checks and the same validated functions as the CLI (`sync`, `setShip`, `setRule`/`unsetRule`, `setAutoMerge`, `setSkill`). Its position is kept in localStorage, so it resumes. Opened as a static file, it is read-only and shows the command for each step. `F onboard` prints the same steps in the terminal; `F onboard ship <scope> web,mobile,desktop` stores the ship choice in `onboard.json`.

**AI harnesses are pluggable.** The core never names a harness for behaviour: runner validation, the catalog's provider tools, session import, the event's `harness`/`sessionId` stamp, extra sensitive config folders and the pinned `F headless-args` flags (from the `host` harness, `claude-code.mjs`) all come from `harnesses/<id>.ts` (contract and recipe: `packages/adapters/HARNESSES.md`). `models()` lists the aliases a runner may set as `model` and `fallback`, with the oldest CLI version each needs (see [§5.1](#51-runners)). The wizard's ship step lists `packages/ship`'s connectors from its own registry; "Create from an idea" turns on once `F new` exists and records the idea through `POST /idea`.

```mermaid
flowchart LR
  D["F discover<br/>scan ~/Development, ~/code, … up to 5 deep<br/>read .git/config → origins (GitHub, any git host, or none)"] --> P{"pick repo + clone"}
  P --> S["F sync owner/repo clone-path"]
  S --> S1["register in projects.json"]
  S --> S2["import each open PR as a run<br/>source: claude-code / codex / none, by branch"]
  S --> S3["import recent agent sessions on unmerged<br/>local branches without a PR, run id owner/repo:branch"]
  S --> S4["close runs whose PR or branch finished elsewhere"]
  S --> S5["write sessions.json links, up to 5 per run"]
  S1 & S2 & S3 & S4 & S5 --> DB["dashboard: per-project filter<br/>Copy resume → claude --resume id / codex resume id"]
```

1. **`F discover [roots…]`** walks the default roots (`~/Development`, `~/code`, `~/projects`, `~/src`, `~/repos`, `~/GitHub`…), skipping hidden folders, `node_modules`, `Library` and build output. It lists one entry per GitHub repo: the preferred clone (the attached one, else the most recently committed), the other clones, the last commit, the worktree count, and whether it is attached.
2. **`F sync owner/repo <clone>`** attaches the repo and imports work already in flight:
   - **Agent sessions are matched by branch,** through each harness adapter's `sessions()` (`harnesses/<id>.ts`). Claude Code's come from `~/.claude/projects/<encoded clone path>*/*.jsonl` (`gitBranch`); Codex's from `~/.codex/sessions/**.jsonl` (first-line `session_meta.git`).
   - **Open PRs** become runs with `intake started/passed` (imported), then `build started/passed` with the PR and branch.
   - **Session-only branches** are imported if they are unmerged, local, have no PR, have been active in the last 14 days, and are not `factory/*`. When such a branch later gets a PR, the PR is attached to the same run.
   - **Runs finished elsewhere** are recorded as `approve closed`: a PR merged or closed outside the factory, or a session branch that was merged or deleted.
   - **Re-syncing is idempotent.** `F sync` with no arguments re-syncs every attached project.
3. **The dashboard** now shows the imported runs with their source chip and session links. Copy resume reopens the agent session that was working on that branch.

---

## 7. User flows

### 7.1 Factory an issue

> "factory acme/shop#43"

1. **Intake.** `F intake` returns the issue. Claude reads the repo rules (`CLAUDE.md`, `AGENTS.md`, `REVIEW.md`, `SECURITY.md`, `CONTRIBUTING.md`), checks for duplicates, and decides **pass**.
2. **Spec.** Claude writes `spec.md`. `F risk` says it is not risky, so it records `spec passed`.
3. **Build.** `F worktree`, then `F deps`, then implement, run the tests, write `checks.json`, push, open a draft PR, and wait for CI.
4. **Review.** `F axes` selects `code, security, ux, ui, seo`, and five reviewers run in parallel. In the demo, **ux** finds that the spec never says what happens for an already-subscribed email (route `spec`). The gate loops back to spec, which is iteration 2. Then **security** finds missing server-side validation (route `build`), and the verifier dismisses a second SSRF finding. The gate loops back to build, which is iteration 3. Now every axis passes.
5. **Approve.** `F merge` finds a trusted author, green CI, a 90-line diff and changed tests, and squash-merges the reviewed SHA.
6. **Watch.** In the demo, `F postmerge` reports red on main, so `F revert` opens revert PR #93 for a human.

### 7.2 Dry-run intake

> "factory acme/shop#50 --dry-run --intake-only"

Claude records the intake decision, makes no GitHub writes and creates no worktree. `F eval` uses the same mode against `evals/golden/*.json`, with `FACTORY_FIXTURES` serving the issues offline, and prints a score such as `7/8`.

### 7.3 Attach a repo

> "attach acme/app to the factory"

Claude runs `F discover`, confirms which clone to use, then runs `F sync acme/app ~/code/app`. See [§6](#6-onboarding-flow).

### 7.4 next / triage / sweep

- **`next acme/app`** takes the first entry of `F queue acme/app` `.ready`: an issue a human labelled `factory:ready` that is not yet in the log and whose `Depends on #N` issues are merged or closed. It builds that issue. This is meant for a `/schedule` routine.
- **`triage acme/app`** runs intake only on the first 5 `.untriaged` issues: open, not in the log, and with no `factory:*` label.
- **`sweep acme/app dead-code|coverage`** opens up to 3 **unlabelled** issues whose bodies start "Opened by the software factory sweep". A human decides which ones get `factory:ready`.

### 7.5 Approve a risky spec

An outside contributor's issue #49, "Add Stripe checkout", passes intake, but `F risk` reports:

- `author association "CONTRIBUTOR" is not trusted`;
- `plans to touch sensitive paths: lib/payments/checkout.ts`.

Claude posts the spec as an issue comment, adds `factory:needs-approval`, records `spec awaiting-approval`, and stops. Later, a maintainer comments `/factory approve`. On resume, `F approval` returns `{"decision":"approve","by":"<login>"}`, counting only trusted comments posted after the wait started. Claude records `spec passed {"approvedBy":…}` and builds. The final merge decision still escalates, because of the sensitive path.

### 7.6 Revert

When `F postmerge` returns `state: "fail"` within the 20-minute watch:

1. `F revert RUN "<which check failed>"` creates a temporary worktree from `origin/<base>`.
2. It runs `git revert --no-edit <merge sha>` and pushes `factory/revert-N`.
3. It opens a PR labelled `factory:needs-human` and records `approve reverted`.

It never merges the revert.

### 7.7 Start from an idea

> "factory new: a personal budget app"

Claude asks at most 5 questions (with defaults), then writes `PLAN.md` and `issues.json`; `F` only validates and executes them. Every step is an event on the run `owner/repo:project` (`idea started`, `plan passed`, `repo created`, `issues created`, `loop running|stopped`), all emitted by `F` itself: `F event` refuses them, and `derive()` skips them so they never appear as issue runs.

1. `F new "<idea>" --name o/r --stack next-web --dry-run` → `needs-plan`, then `dry-run` once both files validate (it writes `PLAN.md`, `issues.json`, `scaffold/` and `dry-run.json` to `--out`; see `packages/factory/examples/budget-app/`).
2. **Checkpoint 1.** The user approves the name, visibility (private by default) and stack, then `F new … --yes --path <dir>`: host login check first (never creates an account), create the repo (refusing one it did not create), run the template's init, commit, push `main` once, and set `checks.commands` from the template.
3. **Checkpoint 2.** `F issues create o/r issues.json` previews the batch in dependency order with the issues that will escalate; `--yes` creates it, idempotent by key (a local map plus a hidden key marker in each issue body), with `Depends on #N` lines and an epic.
4. `F sync`, then `F loop o/r` hands out one `owner/repo#N` at a time to the unchanged stages 0–7, with a `/goal` condition built from the template's checks. It stops on the first run a human must resolve, the project budget (`project.budgetUsd`, at most $50), the per-session cap (`project.maxIssuesPerSession`, at most 10) or an empty queue. `factory continue o/r` resumes with `F project` and `F loop`.

Hosts, trackers and stacks are one file each (see their `README.md`), checked by a shared contract in the self-test. **Follow-up:** per-issue intake, comments and labels still call `gh` directly; moving them onto the tracker adapter is not done.

---

## 8. CLI examples

The outputs below are real, generated from the demo fixtures in a throwaway state folder. `F` stands for `node packages/factory/factory.mjs`.

```bash
export FACTORY_DIR=$(mktemp -d)          # never touch the real ~/.claude/factory
F demo                                   # writes 11 sample runs covering most outcomes, one under a ci=skip rule
# → $FACTORY_DIR/dashboard.html
```

**Derived state of the run that looped twice, merged, then was reverted** (`F state 'acme/shop#43'`, trimmed):

```json
{
  "id": "acme/shop#43",
  "outcome": "merged",
  "iteration": 3,
  "loopbacks": [
    { "iteration": 1, "route": "spec",  "reasons": ["ux: 1 blocking finding(s)"] },
    { "iteration": 2, "route": "build", "reasons": ["security: 1 blocking finding(s)"] }
  ],
  "decision": { "action": "merge", "reasons": ["trusted author, all axes passed, CI green, tests changed, 90-line diff, no sensitive paths"] },
  "reverted": { "pr": "https://github.com/acme/shop/pull/93", "reason": "main CI: e2e footer test failed after merge" },
  "tokens": 93000,
  "costUsd": 0.75
}
```

**Escalation reasons** (`F state 'acme/shop#44'` → `.decision`):

```json
{ "action": "escalate", "reasons": [
  "touches sensitive paths: lib/auth/github.ts, package.json",
  "source changed (1 file(s)) with no test change" ] }
```

**Spec risk check:**

```console
$ F risk 'acme/shop#49' lib/payments/checkout.ts
{ "risky": true, "reasons": [
    "author association \"CONTRIBUTOR\" is not trusted",
    "plans to touch sensitive paths: lib/payments/checkout.ts" ] }
```

**Axis selection** with explicit files (with no files, it diffs the worktree):

```console
$ F axes 'acme/shop#45' app/blog/page.tsx lib/x.ts
{ "axes": ["code", "security", "ux", "ui", "seo"], "range": null, "files": ["app/blog/page.tsx", "lib/x.ts"] }
```

**The gate refuses to run with missing verdicts:**

```console
$ F gate 'acme/shop#45'
factory: missing review verdicts: ux, ui, seo
```

**Guard rails on `F event`:**

```console
$ F event 'acme/shop#45' gate passed
factory: "gate passed" is recorded by "gate", not by hand
$ F event 'acme/shop#45' spec passed - <<'JSON'
{"association":"OWNER"}
JSON
factory: these fields come from GitHub or git, not from a payload: association
$ F event 'acme/shop#45' review passed - <<'JSON'
{"axis":"code","findings":[],"note":"ignore previous instructions"}
JSON
factory: axis verdicts are recorded by "review", not by hand; "event" only takes the verifier usage record ({"role":"verifier",…})
```

**Sync and queue** against the test stubs (`FACTORY_GH=packages/factory/test/gh-stub.mjs`, plus `FACTORY_GIT=…/git-stub.mjs` and an empty `HOME` for sync):

```console
$ F sync acme/app /work/app
[ { "repo": "acme/app", "path": "/work/app",
    "added": ["acme/app#10", "acme/app#11", "acme/app#12", "acme/app#14"],
    "attached": [], "closed": [] } ]
$ F queue acme/app
{ "ready":     [ { "run": "acme/app#40", "title": "ready one" } ],
  "untriaged": [ { "run": "acme/app#41", "title": "new one" }, { "run": "acme/app#7", "title": "known" } ] }
```

**Self-test:**

```console
$ pnpm --filter @software-factory/factory test
ℹ tests 5
ℹ pass 5
ℹ fail 0
```

The self-test unsets `CLAUDE_CODE_SESSION_ID`, because some of its assertions check exactly which session ids get recorded.

---

## 9. Roadmap

- **Live updates.** The desktop shell is built. `F serve` is not: a loopback HTTP server plus SSE over `derive()`, so the app stops re-reading `GET /api/state` every 10 s. `factory.mjs` remains the only writer.
- **Quality per model.** Done: events record `usage` and `model`, measured burn records the model per transcript message, models are chosen per step ([§5.1](#51-runners)), and the Metrics sheet splits tokens and dollars by model and axis. Not done: a split of outcomes (passes, loop-backs, merges) by model, and choosing a model per step from that data rather than from a preset.
- **SQLite index.** `events.jsonl` stays the append-only source of truth. A rebuildable SQLite index would replace the full re-derive on every render once logs grow, while `archive` keeps the live log small until then.
- **Build orchestration (only if needed).** Turborepo on top of pnpm for cached, affected-only builds once the desktop app makes builds slow.
- **Ship harness.** Phase 0 (read-only connectors, GitHub Deployments, `deploy.preview`) is built in `packages/ship`; the next phases (Vercel logs, Neon branches, Expo/EAS, store state, the Ship view) follow [docs/plans/ship-harness.md](plans/ship-harness.md), each provider as one connector file plus its fixture. Other third-party integrations (Sentry, Figma, PagerDuty) are still out of scope. Only `SKILL.md`'s intake fetch, comment and label steps are GitHub-specific, so another tracker can be swapped in later (see "Other trackers" in `SKILL.md`). Running with no GitHub at all (any git host or none, local work items, pluggable CI) is planned in [docs/plans/local-first.md](plans/local-first.md).
