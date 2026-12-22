# paseo-plugin-devkit

[![CI](https://github.com/nkwib/paseo-plugin-devkit/actions/workflows/ci.yml/badge.svg)](https://github.com/nkwib/paseo-plugin-devkit/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/paseo-plugin-devkit)](https://www.npmjs.com/package/paseo-plugin-devkit) ![Node >= 22.18](https://img.shields.io/badge/node-%3E%3D22.18-brightgreen) ![License: MIT AND Apache-2.0](https://img.shields.io/badge/license-MIT%20AND%20Apache--2.0-blue)

> **[Docs site](https://paseo-plugin-devkit.pages.dev/)** · **[Getting started](https://paseo-plugin-devkit.pages.dev/docs/getting-started)** · **[Commands](https://paseo-plugin-devkit.pages.dev/docs/commands)** · **[Fake agent](https://paseo-plugin-devkit.pages.dev/docs/fake-agent)** · **[Safety model](https://paseo-plugin-devkit.pages.dev/docs/safety)**

**Test, verify and ship [Paseo](https://github.com/getpaseo/paseo) plugins without touching your real Paseo.**

`ppd` is a CLI, a set of vitest helpers and a Claude Code skill. One command gives you an isolated dev daemon, another checks your plugin against the host's runtime rules, others drive the web UI, an Android phone, releases and the registry.

An unofficial community project, not affiliated with or endorsed by the Paseo team.

## Why

Built while shipping a real plugin (a PDF and Office viewer). Each of these cost days, and each is now a check, a guard or one command:

- **Hand-built isolated daemons.** Testing a plugin means a temp home, a free port, plugins and the web UI on, relay off. One wrong flag and you restart or reconfigure your real daemon on port 6767. `ppd daemon up` does it safely in one line.
- **Host-contract surprises found late.** An icon name the app's Lucide build lacks makes the button silently vanish. `class` syntax in a dependency passes on web and crashes on phones (Hermes). A module the host does not provide throws only at load. `ppd check` finds these before install.
- **Registry submission gotchas.** Issues filed with `gh issue create` miss the `submission` label and are ignored. Git listings never get automatic update PRs. The validator fails on macOS temp paths. `ppd registry` handles all three.
- **Device testing friction.** `adb reverse`, which device, is the phone unlocked, and never pressing keys on someone's phone. `ppd android up` connects it and reports state, read-only.

## Quick start

Requires Node 22.18+ and, for the daemon commands, the Paseo CLI (the desktop app ships it).

**Start a new plugin:**

```sh
npx --package paseo-plugin-devkit ppd create ~/code/my-plugin    # panel template: workspace panel + one RPC
cd ~/code/my-plugin && npm install
npm run check && npm test                                         # ppd check, unit tests, host-contract suite
npx ppd daemon up --workspace ~/code/my-plugin                    # isolated dev daemon
npx ppd dev                                                       # install, reload on every change
npx ppd daemon down
```

`--template agent-hook` gives an `agent.turn.after` hook with a timeline card instead (needs Paseo 0.16 or later); start its daemon with `--fake-agent`. Inside the plugin, `npx ppd` runs the devkit that `create` added as a devDependency. Outside a project, always write `npx --package paseo-plugin-devkit ppd ...`: the npm name `ppd` belongs to an unrelated package.

`ppd create` runs `paseo plugin init` (SDK versions matching your Paseo) and adds what init leaves out: tsconfig `node` types, an `@types/node` ~22 pin, `.gitignore`, vitest, `npm run check`, a README. The result passes `ppd check` and installs as is. The devkit dependency is the npm release that created the plugin (`^0.1.0`); pass `--devkit file:/path/to/clone` for a local checkout.

**Add it to an existing plugin:**

```sh
npm install -D paseo-plugin-devkit
npx ppd check                                     # plugin in cwd
```

**Try it on the bundled example plugin:**

```sh
git clone https://github.com/nkwib/paseo-plugin-devkit.git
cd paseo-plugin-devkit
npm ci                                   # installs and builds
npx ppd doctor                           # what is installed, what is missing
npx ppd check examples/hello-plugin      # host-contract checks with the installed Paseo app's compiler
npx ppd registry precheck examples/hello-plugin

# needs the Paseo CLI:
npx ppd daemon up --workspace /tmp/demo-workspace
npx ppd install examples/hello-plugin    # rerun after edits, or: npx ppd dev examples/hello-plugin
npx ppd web --command "Open Hello panel" --click Greet --shot out/hello.png
npx ppd daemon down
```

`ppd check` compiles and evaluates with the installed Paseo app's own compiler and evaluator, and checks icon names against the app's Lucide set (read from `app.asar` and the web bundle in `Paseo.app/Contents/Resources`). Order: `PASEO_SOURCE` (a [getpaseo/paseo](https://github.com/getpaseo/paseo) checkout with `npm ci` done, to test against unreleased Paseo), then the app (`--paseo-app`, `PASEO_APP`, the app behind `paseo` on PATH, `/Applications/Paseo.app`), then an esbuild replica. Replica results are labeled `APPROXIMATION`; `--approx` forces it.

## Demo

Real output from the commands above (paths shortened):

```console
$ npx ppd check examples/hello-plugin
PASS  manifest         hello-plugin, requires paseo >=0.11.2
PASS  imports          client, server and shared boundaries hold
PASS  dependencies     no runtime packages
PASS  paseo-compile    compilePlugin of the Paseo 0.22.2 app (/Applications/Paseo.app) accepted the plugin
PASS  client-requires  client requires only host modules (@getpaseo/plugin, @getpaseo/plugin/client, react, react-native, react/jsx-runtime, zod)
PASS  server-requires  server requires only host modules and Node built-ins
PASS  server-eval      Paseo's evaluator ran the contribution in 0 ms; RPCs: hello.greet
PASS  client-eval      contributions: addWorkspacePanel, addCommandCenterItem (checked as Paseo 0.22.2, rules read from 0.22.3)
PASS  hermes-class     no class syntax in the client bundle
SKIP  hermes-parse     hermesc not found (install react-native as a devDependency, or set HERMESC)
SKIP  hermes-vm        Hermes VM not found (react-native ships it for macOS; or set HERMES)
PASS  lucide-icons     2 icon name(s) valid against 6354 Lucide icons of the Paseo 0.22.2 app (/Applications/Paseo.app)
PASS  bundle-size      client 3 KiB (1 KiB gzip), budget 2.0 MiB; server 2 KiB (1 KiB gzip), eval 0 ms, budget 32.0 MiB

11 passed, 0 warnings, 0 failed, 2 skipped

$ npx ppd daemon up --workspace /tmp/demo-workspace
dev daemon "default" up
  url:   http://127.0.0.1:7800
  home:  $TMPDIR/ppd-default-Ge5lyh
  pid:   34605
  paseo: 0.22.2
  note:  ppd was verified on Paseo 0.22.3; this is 0.22.2
workspace created for /tmp/demo-workspace

$ npx ppd install examples/hello-plugin    # rerun after edits, or: npx ppd dev examples/hello-plugin
installing examples/hello-plugin as hello-plugin into http://127.0.0.1:7800
hello-plugin: running (installed)
client: passes the app's registration rules
--- plugin logs
TIME                      STREAM    MESSAGE
2026-12-22T09:33:59.771Z  stdout    [paseo] Loading plugin
2026-12-22T09:33:59.994Z  stdout    [paseo] Plugin ready

$ npx ppd web --command "Open Hello panel" --click Greet --shot out/hello.png
opened workspace demo-workspace (wks_7ca8e12410b289d0)
screenshot: out/hello.png
console errors: none
plugin evaluation errors: none

$ npx ppd daemon down
stopped dev daemon "default" (pid 34605)
removed $TMPDIR/ppd-default-Ge5lyh
```

The screenshot `ppd web` took: the example's panel, served by the isolated daemon, after its RPC round trip.

![Hello plugin panel in the Paseo web UI](docs/hello-plugin-web.png)

## Commands

Every command has `ppd <command> --help`.

| Command | What it does |
| --- | --- |
| `ppd create <dir>` | New plugin that passes `ppd check` and installs as is. `--template panel` (default: workspace panel, Command Center item, one RPC) or `agent-hook` (`server.addHook("agent.turn.after")` appends a timeline card; client renderer and a screen it opens; needs Paseo 0.16 or later). Wraps `paseo plugin init`, built-in base without it (`--no-init`). `--id`, `--name`, `--devkit`. |
| `ppd doctor` | Node, Paseo CLI and version, web UI build, check compiler (app or checkout), browser, Hermes, adb, Xcode, gh, disk, running dev daemons. |
| `ppd daemon up` | Detached daemon in a fresh home under `$TMPDIR` on a free port (7800-7899): plugins and web UI on; relay, agent tools, provider usage and speech off. `--workspace DIR`, `--port`, `--name`, `--caffeinate`, `--fake-agent` (installs the scripted provider below). |
| `ppd daemon down` / `status` | Stops the daemon and removes its home / shows it with installed plugins. |
| `ppd install [dir]` | Installs a plugin into the dev daemon, or reloads (same directory) or replaces an installed one, so rerun it after edits. Checks the client against the app's registration rules: an unknown icon or bad id makes the app drop the whole client with only a console warning, so `ppd install` reports `client-rejected` and exits 1. `--git` installs committed HEAD through the manifest `build`, like a registry install; a plugin in a repo subfolder is installed with `--path`. |
| `ppd dev [dir]` | Installs, then watches: every change reloads the plugin (`paseo plugin reload`), re-checks the client and prints the result; plugin log lines stream as they appear. |
| `ppd paseo -- <args>` | Any Paseo CLI call against the dev daemon, e.g. `plugin reload <id>`, `plugin logs <id>`. |
| `ppd web` | Web UI in Chrome via Playwright: opens the workspace, prints console errors and plugin clients the app failed to evaluate (exit 1 if a client failed). `--shot`, `--viewport 390x844`, `--command "<Command Center item>"`, `--click "<aria label>"`, `--headed`. |
| `ppd android up\|down\|status` | `adb reverse` to the dev daemon for a phone running the Paseo app. Read-only device checks (lock, screen, foreground app). |
| `ppd check [dir]` | Host-contract checks, below. `--json`, `--paseo-app`, `--paseo-source`, `--approx`, `--max-client-kb`, `--max-server-kb`. |
| `ppd registry precheck` | OVERVIEW.md lint, media and icon paths, lockfile sync, `build` sanity, listing files committed. |
| `ppd registry submit` | Prints the prefilled registry form URL (a `tree/<ref>/<path>` URL for a plugin in a repo subfolder) and what to verify after. |
| `ppd registry update --registry <fork>` | Record-edit branch for a Git release in your registry fork, runs the validator, prints push and PR commands. `--yes` runs them. |
| `ppd release <patch\|minor\|major\|X.Y.Z>` | Checks the remote first (origin exists, tag not on origin, `git push --dry-run` passes), then bumps, writes the changelog section, commits, tags, pushes and creates the GitHub release. For a package published to npm it waits for the registry to serve the new version first, so a release page never names a version nobody can install. Rerun after a failed push resumes from the push. `--dry-run` prints the commands. |

### What `ppd check` verifies

| Check | How |
| --- | --- |
| Compile | Paseo's own `compilePlugin`, from the installed app or `PASEO_SOURCE`; an esbuild replica (labeled `APPROXIMATION`) with the build options of the checked release only when neither is found; on 0.22.2 its client bundle matches the app's byte for byte. Compile errors carry file:line:col. |
| Client modules | Bundle requires only host-provided modules; no gesture handler, reanimated, safe-area or Lucide imports. |
| Server bundle | Requires only host modules and Node built-ins; evaluated in a child process (Paseo's evaluator inside the 120 s compile step with the app or a checkout, a replica with a 30 s limit on the approximation); registered RPCs listed; the returned cleanup is called and handles it leaves open (servers, timers) are warnings. A `process.exit` or a hang fails. The contribution gets the server context the daemon passes at the checked version: a member that version lacks (`server.addHook` before 0.15) is undefined, and when `requirements.paseo` admits a daemon without a member the plugin reads, that is a warning. |
| Client eval | Factory runs in a child process against stub host modules, with the registration rules of the checked Paseo version (the app's or checkout's; without either, the oldest release that `requirements.app`, else `requirements.paseo`, admits): ids, contexts, labels, callbacks, duplicates, icons, file panel selectors, cleanup. A method or other client member that version lacks (`client.subscribe` before 0.16, `client.workspaceLayout` before 0.19) is undefined, as are names outside the client context, as in the app. Any violation fails, because the app then drops the whole client. From 0.21.0 the app skips one contribution it cannot place (an unknown context, panel location, `when` key, timeline item type or file matcher, or a theme its schema refuses) and keeps the rest, so those are warnings. When the range admits an older release whose rules reject the client, that is a warning. |
| Hermes | No class syntax; `hermesc` parse and a smoke run in the Hermes VM when the binaries are found. |
| Icons | Every contribution icon exists in the app's Lucide set (read from the app bundle). An unknown name fails before 0.21.0 and is a warning from 0.21.0, where the app draws a fallback. |
| Size, deps, boundaries | Bundle sizes, runtime deps in `dependencies`, client/server import boundaries, `@types/node` range. |

### In your test suite

```ts
// test/host-contract.test.ts: one vitest test per check
import { fileURLToPath } from "node:url";
import { describeHostContract } from "paseo-plugin-devkit/vitest";

describeHostContract(fileURLToPath(new URL("..", import.meta.url)));
```

```ts
import { assertWithinRpcBudget } from "paseo-plugin-devkit/testing";
await assertWithinRpcBudget(() => handlers.get("doc.render")!(worstCaseInput)); // < 15 s, < 8 MiB
```

`paseo-plugin-devkit/web` exports the `PaseoWeb` Playwright page object for your own browser tests.

File-panel tests can use the real Files tree and native tab menu:

```ts
const ui = await PaseoWeb.launch({ url: daemon.url });
try {
  await ui.openWorkspace(serverId, workspaceId);
  await ui.openFile("reports/live.csv", { panel: "Viewer \u2014 paseo-doc-viewer", remember: true });
  await ui.pinFile("reports/live.csv");
  await ui.reload();
  await ui.openWith("reports/live.csv", "Source \u2014 Paseo");
  await ui.closeFile("reports/live.csv");
} finally {
  await ui.close();
}
```

Paths are workspace-relative, use `/`, and must not contain `.` or `..` segments. Tab helpers use the full relative path, even when the visible tab shows only its basename. `openFile` focuses an existing tab, otherwise opens through Files, scrolling long trees to find the row. Pass `panel` when a picker is expected; the helper waits up to 10 s for it (`pickerTimeoutMs` changes this) even when the tab appears first, then fails with a clear error. Panel names accept a unique title or the full host label (`"Viewer \u2014 paseo-doc-viewer"`); a title several plugins offer fails with the matching labels instead of choosing a plugin. Omit `panel` when reopening with a saved association; use `openWith` to change it. These helpers target desktop file tabs; compact file sheets can be exercised through `ui.page`.

The CLI accepts the same opening step: `ppd web --workspace <id> --open-file report.pdf --shot report.png`. Add `--with Viewer` for files with a panel picker, and `--picker-timeout MS` to wait longer than 10 s for it. `PPD_E2E=1 npx vitest run test/file-panels-e2e.test.ts` exercises duplicate folder and file names, a file below 400 others, a nested CSV, a panel requested without a picker, a panel title two plugins share, remembered panel choice, rewrite, deletion, restoration, app reload and tab closure on a fresh isolated daemon; it removes the daemon and temporary workspace on failure too.

## Fake agent

Agent-facing plugins (hooks, timeline cards, injected MCP tools) need agent turns to test. `ppd daemon up --fake-agent` installs `fake-agent`, a credential-free provider plugin ([`assets/fake-agent`](assets/fake-agent)) that runs a scripted turn per prompt. It emits the timeline items real adapters produce, does the file effects for real in the agent's cwd, and calls tools on the MCP servers in its session config (what plugins inject with the `agent.create.before` hook), over HTTP or stdio. Paseo's own mock provider needs a development build and supports no MCP servers; this replaces it.

```sh
mkdir -p /tmp/ws
npx ppd daemon up --fake-agent
npx ppd paseo -- run --provider fake-agent --cwd /tmp/ws '{"steps":[{"write":{"path":"notes.md","content":"hi"}},{"say":"done"}]}'
```

`paseo run --cwd` creates a workspace for that directory, so leave `--workspace` off `daemon up` here: with two workspaces, `ppd web` needs `--workspace` to know which one to open.

A prompt is a script when it is JSON (`{"steps":[...]}` or a bare array) or contains a ` ```fake-agent ` fenced block. Otherwise the agent reads turn N from `<cwd>/.fake-agent.json` (`{"turns":[script, ...]}`, the last one repeats), else echoes the prompt as one assistant message. Steps, one key each, run in order:

| Step | Effect | Timeline item |
| --- | --- | --- |
| `{"say": "text"}` | | `assistant_message` |
| `{"think": "text"}` | | `reasoning` |
| `{"write": {"path", "content"}}` | writes the file (relative to cwd), creating directories | `tool_call` `Write`, `detail: {type: "write", filePath}` (absolute) |
| `{"edit": {"path", "old", "new"}}` | replaces the first `old` | `tool_call` `Edit`, `detail: {type: "edit", filePath, oldString, newString}`; `failed` if the file or string is missing |
| `{"bash": {"command", "output"?, "exitCode"?, "run"?}}` | with `run: true`, runs `sh -c` in cwd (60 s) and reports real output; only in a daemon `ppd daemon up` started (its home has `.ppd-home`), elsewhere the step fails the turn without running | `tool_call` `Bash`, `detail: {type: "shell", command, cwd, output, exitCode}`; `failed` if exit code is not 0 |
| `{"mcp": {"server", "tool", "arguments"?}}` | `initialize` then `tools/call` on that server (`"*"`: every server; none configured: nothing) | `tool_call` `mcp__<server>__<tool>`, `detail: {type: "unknown", input, output}`; `failed` on errors or an unknown server |
| `{"sleep": ms}` | waits (an interrupt cancels the turn) | |
| `{"fail": "message"}` | ends the turn as failed | `error` |

`"stepDelayMs": N` next to `steps` pauses before every step. A turn emits `user_message`, then the steps, then ends `completed`, `failed` (a `fail` step or an invalid script) or `canceled`, so `agent.turn.before` and `agent.turn.after` fire as with a real provider. Like real adapters, a file a shell command writes is not attributed to it.

From tests (`paseo-plugin-devkit`):

```ts
import { agentTimeline, pluginRows, runFakeAgentTurn, sendFakeAgentTurn } from "paseo-plugin-devkit";

const { agentId, status } = runFakeAgentTurn([{ write: { path: "a.ts", content: "x" } }, { say: "done" }], { cwd: workspace });
sendFakeAgentTurn(agentId, [{ mcp: { server: "my-tools", tool: "show_to_human", arguments: { title: "hi" } } }]);
const cards = pluginRows(agentTimeline(agentId), "turn-summary"); // plugin rows, which `paseo logs` omits
```

`agentTimeline` reads the canonical timeline with the Paseo client inside the installed app (it is not on npm), so it needs the desktop app or `PASEO_APP`. Appended plugin rows live in daemon memory; hooks run asynchronously, so poll briefly after a turn. [`test/create-e2e.test.ts`](test/create-e2e.test.ts) is a complete example.

## Safety model

`ppd` is built to run next to your real Paseo and next to coding agents.

- Port 6767 is refused everywhere (daemon, android), and so is any home overlapping `~/.paseo` or a non-temp `PASEO_HOME`.
- Dev homes are created under `$TMPDIR` (`os.tmpdir()`, a `/var/folders/...` path on macOS, not `/tmp`), must sit strictly inside a temp dir and carry a marker file. Only marked homes are ever deleted, including the home of a daemon that died.
- The dev daemon and every Paseo CLI call aimed at it get a scrubbed env: inherited `PASEO_*` variables (`PASEO_HOME`, `PASEO_AGENT_ID`, `PASEO_CLI`, ...) are dropped (the daemon keeps only `PASEO_NODE_ENV`), so running `ppd` inside a Paseo agent cannot reach the parent daemon.
- Every Paseo CLI call aimed at a dev daemon gets `--home <dev home>` (only `paseo --version` and `paseo plugin init` run without it); `--host` and `--home` passthrough are rejected.
- `daemon down` signals a pid only if its command line carries that dev home.
- `android` never sends input, never presses BACK or HOME and never changes settings. It refuses to guess between several devices.
- `release` and `registry update` print commands by default; public actions need a TTY confirmation or `--yes`.

Safety violations exit with code 3.

## Claude Code skill

`skills/paseo-plugin-dev` teaches an agent the isolated-daemon loop, the hard rules above, the host-contract table, device testing (Android, iOS simulator), registry rules and habits for long runs. Claude Code loads it when you work on a Paseo plugin, for example "verify my plugin on a dev daemon and screenshot the panel".

Install it for all projects:

```sh
mkdir -p ~/.claude/skills
cp -R node_modules/paseo-plugin-devkit/skills/paseo-plugin-dev ~/.claude/skills/
```

Or for one plugin repo: copy the same directory into the repo's `.claude/skills/`. From a clone of this repo, the source is `skills/paseo-plugin-dev`.

## CI

[`examples/ci.yml`](examples/ci.yml) is a drop-in workflow for a plugin repo:

```yaml
- run: npm ci
- run: npm test
- run: npx ppd check              # APPROXIMATION on Linux runners (no Paseo app); eval, imports, Hermes, sizes
- run: npx ppd registry precheck
```

It also has a weekly job that checks out Paseo main, sets `PASEO_SOURCE` and runs `ppd check` with the latest SDK, so upstream changes break your CI before they break your users. This repo's own [CI](.github/workflows/ci.yml) runs typecheck, tests, a CLI smoke test and a package check on Node 22 and 24, builds the docs site, and every week runs the test suite against Paseo main and checks that ppd is verified on the latest Paseo release.

## Compatibility

Verified on macOS with Paseo 0.22.2 (desktop app compiler, CLI and served web UI). CI runs on Linux without Paseo, where daemon tests skip and `ppd check` runs as an approximation. The file-panel lifecycle test uses a real isolated daemon and Chrome; it does not verify the native iOS or Android app.

### React Native, React and Dependabot

Paseo supplies React Native, React, the plugin SDK, TanStack Query and Zod at runtime. A plugin's development dependencies provide local types and tooling; upgrading them does not upgrade the app's renderer. Keep their versions aligned with the oldest Paseo app you support. `requirements.paseo` declares supported daemon versions, and app versions too unless `requirements.app` (Paseo 0.19.0 and later) narrows them; there is no separate React Native requirement in the plugin manifest. An SDK peer range is an installation constraint, not a tested runtime compatibility matrix.

Do not automatically merge React Native minor-series upgrades. React Native can introduce breaking changes in `0.x` minor releases. Review React, React Native and SDK updates together, run an ordinary dependency install without bypassing peers, then typecheck, test, compile against the supported host and exercise the changed UI. Passing `ppd check` alone does not establish matching types or renderer compatibility. Use the oldest supported host's Hermes binaries through `HERMESC` and `HERMES` when validating that host; a newer development dependency's engine is not equivalent.

Exact pins do not stop Dependabot from proposing manifest changes. To keep automated version PRs within the current React Native series, add this under the relevant npm entry in `dependabot.yml`:

```yaml
ignore:
  - dependency-name: react-native
    update-types:
      - version-update:semver-minor
      - version-update:semver-major
```

Review a series upgrade explicitly when the supported host and its React/SDK constraints permit it. This snippet does not configure auto-merge. See the [compatibility guide](https://paseo-plugin-devkit.pages.dev/docs/compatibility#host-dependencies) for the dependency experiment and evidence limits.

`ppd` relies on parts of Paseo that are not a public API. When one of them moves in a new Paseo release, `ppd` says what it expected instead of blaming your plugin:

| Relies on | Used by | When it changes |
| --- | --- | --- |
| `compiler.js`, `bundle-evaluator.js`, `manifest.js` in `Paseo.app/Contents/Resources/app.asar/node_modules/@getpaseo/server/dist/server/server/plugins` | `ppd check` (real compile and server evaluation) | `paseo-compile` fails with "could not load Paseo's plugin compiler", the expected path, and the verified and found versions. `ppd check --approx` or `PASEO_SOURCE` works around it. |
| The icon list in the app's web bundle (`app-dist/_expo/static/js/web/*.js`): `LUCIDE_BASE_NAMES` from 0.20.0, the Lucide exports before | icon checks | `lucide-icons` warns and falls back to the plugin's own `lucide-react-native`. |
| `@getpaseo/client` and `ws` inside `app.asar` | `agentTimeline` | the call fails naming the modules it looked for. |
| `paseo daemon run --home`, `PASEO_HOME`, `PASEO_LISTEN` and the `config.json` keys (`daemon.mcp`, the only key that turns the Agent MCP route off, which Paseo keeps as a legacy key until after 2027-06-01; `daemon.usage` from 0.15.0) | `ppd daemon up` | a start failure prints the daemon output and how it was started. |
| Accessible names in the web UI ("New workspace", "Open menu", "Workspace actions") and the Command Center's `command-center-input` test id | `ppd web`, `PaseoWeb` | a timeout names the label it waited for. |
| The `@paseo:plugin-execution-approval-bypass` localStorage key (0.19.0 and later) that skips the "Allow plugin in this app?" prompt in the dev browser | `ppd web`, `PaseoWeb` | plugin clicks time out behind the prompt. |
| Rules vendored from Paseo (client registration, manifest schema, build options) | `ppd check` without the app | drift shows up in the weekly CI job against Paseo main. |

`ppd daemon up` prints a note when the installed Paseo is not the verified version; `ppd doctor` shows the same text as a warning on its `paseo CLI` line.

## Limitations

- **Stubbed:** client eval and the Hermes smoke run use stub host modules, not the real app. They catch load-time failures, not rendering bugs. Use `ppd web` and a device for those.
- Without the Paseo app or `PASEO_SOURCE` (Linux CI) the compile is an approximation and icon names are checked only against the plugin's own `lucide-react-native`, if any.
- Time limits are 30 s per evaluated bundle and 120 s for the real compile, server evaluation included. There is no CLI flag; `runChecks` and `describeHostContract` take `evalTimeoutMs` and `compileTimeoutMs`.
- The 32 MiB relay budget comes from field experience, not from Paseo source; direct connections allow 100 MiB.
- `ppd web` needs Google Chrome or a Playwright Chromium matching `playwright-core`. Its selectors were exercised on Paseo 0.22.2 and may need updates when the app changes.
- No iOS command: the simulator build is manual (see the skill). No multi-touch injection for Android.
- `ppd release` and `ppd registry update` are tested against local Git repos and a stub validator, not yet end to end against GitHub and the live registry.
- The daemon end-to-end tests are opt-in (`PPD_E2E=1 npm test`, `PPD_E2E_PORT` to pin the port) because CI has no Paseo CLI.
- macOS and Linux only. Tested on macOS with Paseo 0.22.2 (see [Compatibility](#compatibility)).

## Roadmap

Devkit:

- `ppd ios` for the simulator.
- A fake-host harness for RPC integration tests.
- A provider template for `ppd create`.

Most remaining pain needs Paseo changes. Upstream asks:

- An abort signal for plugin RPC handlers on timeout or disconnect.
- Respawn of crashed plugin children (with backoff).
- A safe-area insets export in the plugin client SDK.
- Registration of plugin horizontal scroll views so swipes do not open the sidebar.
- A previewer hook for the Files tree.
- Prebuilt iOS simulator builds of the app.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Short version: `npm ci && npm run typecheck && npm test`, one focused change per PR, and nothing may ever touch port 6767 or `~/.paseo`.

## License

[MIT](LICENSE). Some files adapt code from [Paseo](https://github.com/getpaseo/paseo) (Apache-2.0, Copyright (c) 2025-present Mohamed Boudra); those portions stay under Apache-2.0. Each such file starts with a notice, and [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) lists them with the full license text.
