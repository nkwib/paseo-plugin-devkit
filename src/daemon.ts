// Isolated Paseo dev daemons: temp home, safe port, plugins on, web UI on, detached with a pidfile
// so agent harness time limits cannot kill them. `down` signals only the process group it started.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import coerce from "semver/functions/coerce.js";
import gte from "semver/functions/gte.js";
import { versionNote } from "./compat.ts";
import { findPaseoBin, findWebDist, paseoVersion, runPaseo } from "./paseo.ts";
import { FAKE_AGENT_DIR, FAKE_AGENT_ID } from "./fake-agent.ts";
import { isPidAlive, isPortFree, processCommand, sleep, waitFor, which } from "./proc.ts";
import {
  assertSafeHome,
  assertSafePort,
  canonicalPath,
  commandUsesHome,
  DEFAULT_PORT_RANGE,
  devDaemonEnv,
  HOME_MARKER,
  REAL_DAEMON_PORT,
  SafetyError,
} from "./safety.ts";

export interface DaemonRecord {
  name: string;
  pid: number;
  port: number;
  home: string;
  url: string;
  paseoBin: string;
  paseoVersion: string | null;
  webDist: string | null;
  startedAt: string;
  caffeinatePid?: number;
}

export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PPD_STATE_DIR) return env.PPD_STATE_DIR;
  return join(env.XDG_STATE_HOME || join(homedir(), ".local/state"), "paseo-plugin-devkit");
}

function recordPath(name: string): string {
  if (!/^[\w.-]+$/.test(name)) throw new SafetyError(`invalid daemon name: ${name}`);
  return join(stateDir(), "daemons", `${name}.json`);
}

export function readDaemon(name = "default"): DaemonRecord | null {
  const path = recordPath(name);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as DaemonRecord) : null;
}

export function listDaemons(): DaemonRecord[] {
  const dir = join(stateDir(), "daemons");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")) as DaemonRecord);
}

function writeDaemon(record: DaemonRecord): void {
  mkdirSync(join(stateDir(), "daemons"), { recursive: true });
  writeFileSync(recordPath(record.name), `${JSON.stringify(record, null, 2)}\n`);
}

function forgetDaemon(name: string): void {
  rmSync(recordPath(name), { force: true });
}

/**
 * Agent tools go off with `daemon.mcp.enabled: false`, which also makes the Agent MCP route (`/mcp/agents`) answer
 * 404. Its 0.19.0 replacement, `daemon.tools.enabled`, forces the route on whenever it is set, and on a daemon without
 * a password the route serves the top-level tool catalog (`create_agent`, `send_terminal_keys`, ...) to any caller.
 * `mcp` is in the strict `daemon` object from v0.11.4 through v0.20.3, as COMPAT(legacyToolsConfig) from v0.18.2
 * ("remove after 2027-06-01"): packages/server/src/server/persisted-config.ts, config.ts `resolveStaticLoadConfigSettings`,
 * bootstrap.ts `runAgentMcpRequest`.
 */
const AGENT_TOOLS_OFF = { mcp: { enabled: false } };
/**
 * `daemon.usage` stops the daemon reading the user's provider accounts for the usage meters the app shows, which would
 * otherwise land in `ppd web` screenshots. Absent at v0.14.0, present from v0.15.0-beta.1 (persisted-config.ts).
 */
export const DAEMON_USAGE_SINCE = "0.15.0";

/** The config.json written into a dev home. Relay, agent tools, the Agent MCP route and usage stay off; speech is off so no models download. */
export function buildDaemonConfig(listen: string, webDist: string | null, version: string | null = null): object {
  const parsed = version ? coerce(version) : null;
  const usage = parsed === null || gte(parsed, DAEMON_USAGE_SINCE) ? { usage: { enabled: false } } : {};
  return {
    version: 1,
    daemon: { listen, relay: { enabled: false }, ...AGENT_TOOLS_OFF, ...usage },
    features: {
      dictation: { enabled: false },
      voiceMode: { enabled: false },
      ...(webDist ? { webUi: { enabled: true, distDir: webDist } } : {}),
    },
    pluginsEnabled: true,
  };
}

export async function pickPort(requested: number | undefined, isFree: (port: number) => Promise<boolean> = isPortFree): Promise<number> {
  if (requested !== undefined) {
    assertSafePort(requested);
    if (!(await isFree(requested))) throw new Error(`port ${requested} is already in use: pick another --port or omit it`);
    return requested;
  }
  for (let port: number = DEFAULT_PORT_RANGE.first; port <= DEFAULT_PORT_RANGE.last; port++) {
    if (port === REAL_DAEMON_PORT) continue;
    if (await isFree(port)) return port;
  }
  throw new Error(`no free port in ${DEFAULT_PORT_RANGE.first}-${DEFAULT_PORT_RANGE.last}; pass --port`);
}

/** The only URL ppd talks to for a dev daemon: loopback on the port the guards checked. */
export function daemonUrl(port: number): string {
  return `http://127.0.0.1:${assertSafePort(port)}`;
}

/** Live means the pid is alive and its command line names this record's home. */
export function isDaemonLive(record: DaemonRecord): boolean {
  if (!isPidAlive(record.pid)) return false;
  const command = processCommand(record.pid);
  return command !== null && commandUsesHome(command, record.home);
}

async function httpReady(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return response.status < 500;
  } catch {
    return false;
  }
}

export interface UpOptions {
  name?: string;
  port?: number;
  paseo?: string;
  webDist?: string;
  workspace?: string;
  caffeinate?: boolean;
  /** Install the credential-free fake agent provider plugin (`fake-agent`) after startup. */
  fakeAgent?: boolean;
  timeoutMs?: number;
  log?: (line: string) => void;
}

/** How ppd starts the daemon, for start failures: a Paseo release that changes these flags fails here. */
function startHint(version: string | null): string {
  const note = versionNote(version);
  return `ppd ran \`paseo daemon run --home <home>\` with PASEO_HOME and PASEO_LISTEN set and a config.json in the home${note ? `; ${note}, so the daemon's flags or config may differ` : ""}.`;
}

export async function daemonUp(options: UpOptions = {}): Promise<DaemonRecord> {
  const name = options.name ?? "default";
  const log = options.log ?? console.log;
  const existing = readDaemon(name);
  if (existing && isDaemonLive(existing)) {
    if (options.port !== undefined && options.port !== existing.port) {
      throw new Error(`dev daemon "${name}" is already running on port ${existing.port}: run \`ppd daemon down${name === "default" ? "" : ` --name ${name}`}\` first, or pass --name for a second daemon`);
    }
    log(`dev daemon "${name}" already running at ${existing.url} (pid ${existing.pid})`);
    if (options.fakeAgent) installFakeAgent(existing, log);
    return existing;
  }
  if (existing) {
    removeHome(existing.home, log);
    forgetDaemon(name);
  }

  const paseoBin = findPaseoBin(options.paseo);
  if (!paseoBin) {
    const wanted = options.paseo ?? process.env.PASEO_BIN;
    throw new Error(wanted ? `Paseo CLI ${wanted} does not exist` : "Paseo CLI not found: install Paseo, put `paseo` on PATH, or pass --paseo / PASEO_BIN");
  }
  const webDist = findWebDist(options.webDist);
  if (options.webDist && !webDist) throw new Error(`--web-dist ${options.webDist} has no index.html`);
  const port = await pickPort(options.port);
  const home = assertSafeHome(mkdtempSync(join(canonicalPath(tmpdir()), `ppd-${name}-`)));
  writeFileSync(join(home, HOME_MARKER), `created by paseo-plugin-devkit for daemon "${name}"\n`);
  const listen = `127.0.0.1:${port}`;
  const version = paseoVersion(paseoBin);
  writeFileSync(join(home, "config.json"), `${JSON.stringify(buildDaemonConfig(listen, webDist, version), null, 2)}\n`);

  const out = openSync(join(home, "daemon.out"), "a");
  const child = spawn(paseoBin, ["daemon", "run", "--home", home], {
    detached: true,
    stdio: ["ignore", out, out],
    env: devDaemonEnv(process.env, home, {
      PASEO_LISTEN: listen,
      ...(webDist ? { PASEO_WEB_UI_ENABLED: "true", PASEO_WEB_UI_DIST_DIR: webDist } : {}),
    }),
  });
  child.unref();
  if (!child.pid) throw new Error("failed to spawn the Paseo daemon");
  writeFileSync(join(home, "ppd.pid"), `${child.pid}\n`);

  const record: DaemonRecord = {
    name,
    pid: child.pid,
    port,
    home,
    url: daemonUrl(port),
    paseoBin,
    paseoVersion: version,
    webDist,
    startedAt: new Date().toISOString(),
  };
  writeDaemon(record);

  const ready = await waitFor(async () => {
    if (!isPidAlive(child.pid!)) throw new Error(`dev daemon exited early:\n${tail(join(home, "daemon.out"))}\n${startHint(record.paseoVersion)}`);
    return (await httpReady(`${record.url}/`)) ? true : null;
  }, options.timeoutMs ?? 90_000).catch(async (error: Error) => {
    await daemonDown({ name, log: () => {} });
    throw error;
  });
  if (!ready) {
    const output = tail(join(home, "daemon.out"));
    await daemonDown({ name, log: () => {} });
    throw new Error(`dev daemon did not become ready on ${listen}:\n${output}\n${startHint(record.paseoVersion)}`);
  }

  if (options.caffeinate && process.platform === "darwin" && which("caffeinate")) {
    const keepAwake = spawn("caffeinate", ["-dims", "-w", String(child.pid)], { detached: true, stdio: "ignore" });
    keepAwake.unref();
    if (keepAwake.pid) record.caffeinatePid = keepAwake.pid;
    writeDaemon(record);
  }

  log(`dev daemon "${name}" up`);
  log(`  url:   ${record.url}${webDist ? "" : " (no web UI build found: pass --web-dist)"}`);
  log(`  home:  ${home}`);
  log(`  pid:   ${record.pid}`);
  log(`  paseo: ${record.paseoVersion ?? "unknown version"}`);
  const note = versionNote(record.paseoVersion);
  if (note) log(`  note:  ${note}`);
  if (options.workspace) {
    // Paseo refuses a workspace for a missing directory, and a scratch dir is the usual target.
    if (!existsSync(options.workspace)) {
      mkdirSync(options.workspace, { recursive: true });
      log(`created ${options.workspace}`);
    }
    const result = runPaseo(paseoBin, home, ["workspace", "create", "--isolation", "local", "--path", options.workspace, "--json"]);
    if (result.status !== 0) log(`warning: could not create a workspace for ${options.workspace}: ${(result.stderr || result.stdout).trim()}`);
    else log(`workspace created for ${options.workspace}`);
  }
  if (options.fakeAgent) installFakeAgent(record, log);

  return record;
}

/** Installs (or reloads) the devkit's fake agent provider plugin. Throws unless it ends up running. */
export function installFakeAgent(record: DaemonRecord, log: (line: string) => void = console.log): void {
  const listed = runPaseo(record.paseoBin, record.home, ["plugin", "ls", "--json"], { timeoutMs: 60_000 });
  const configured = listed.status === 0 && listed.stdout.includes(`"${FAKE_AGENT_ID}"`);
  const step = configured
    ? runPaseo(record.paseoBin, record.home, ["plugin", "reload", FAKE_AGENT_ID, "--json"], { timeoutMs: 300_000 })
    : runPaseo(record.paseoBin, record.home, ["plugin", "install", FAKE_AGENT_DIR, "--id", FAKE_AGENT_ID, "--json"], { timeoutMs: 300_000 });
  const after = runPaseo(record.paseoBin, record.home, ["plugin", "ls", "--json"], { timeoutMs: 60_000 });
  let status = "unknown";
  try {
    const entries = JSON.parse(after.stdout) as Array<{ id?: string; status?: string }> | { plugins?: Array<{ id?: string; status?: string }> };
    status = (Array.isArray(entries) ? entries : entries.plugins ?? []).find((entry) => entry.id === FAKE_AGENT_ID)?.status ?? "missing";
  } catch {}
  if (step.status !== 0 || status !== "running") {
    throw new Error(`fake agent did not start (${status}): ${(step.stderr || step.stdout).trim()}`);
  }
  log(`fake agent provider "${FAKE_AGENT_ID}" ${configured ? "reloaded" : "installed"}: paseo run --provider ${FAKE_AGENT_ID} '<script JSON>'`);
}

function tail(file: string, lines = 30): string {
  if (!existsSync(file)) return "";
  return readFileSync(file, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
}

export interface DownOptions {
  name?: string;
  keepHome?: boolean;
  log?: (line: string) => void;
  /** How long SIGTERM gets before SIGKILL. */
  graceMs?: number;
}

/**
 * Stops a dev daemon's process group: SIGTERM, then SIGKILL if it outlives the grace period, but only while the
 * pid is still this daemon. The pid can exit during the wait and be reused by an unrelated process, and
 * signalGroup kills a whole process group, so ownership is re-checked right before the forced kill.
 */
export async function stopProcessGroup(
  record: DaemonRecord,
  options: {
    graceMs?: number;
    signal?: (pid: number, signal: NodeJS.Signals) => void;
    live?: (record: DaemonRecord) => boolean;
    alive?: (pid: number) => boolean;
  } = {},
): Promise<"stopped" | "killed" | "not-ours"> {
  const signal = options.signal ?? signalGroup;
  const live = options.live ?? isDaemonLive;
  const alive = options.alive ?? isPidAlive;
  signal(record.pid, "SIGTERM");
  if (await waitFor(() => (alive(record.pid) ? null : true), options.graceMs ?? 15_000, 250)) return "stopped";
  if (!live(record)) return "not-ours";
  signal(record.pid, "SIGKILL");
  return "killed";
}

export async function daemonDown(options: DownOptions = {}): Promise<boolean> {
  const name = options.name ?? "default";
  const log = options.log ?? console.log;
  const record = readDaemon(name);
  if (!record) {
    log(`no dev daemon "${name}" recorded`);
    return false;
  }
  const home = assertSafeHome(record.home);
  if (isDaemonLive(record)) {
    const outcome = await stopProcessGroup(record, { graceMs: options.graceMs });
    await sleep(250);
    if (outcome === "not-ours") log(`pid ${record.pid} outlived SIGTERM and is no longer this dev daemon: not forcing it`);
    else log(`stopped dev daemon "${name}" (pid ${record.pid})`);
  } else if (isPidAlive(record.pid)) {
    log(`pid ${record.pid} is alive but is not this dev daemon; not signalling it`);
  }
  if (record.caffeinatePid && isPidAlive(record.caffeinatePid) && processCommand(record.caffeinatePid)?.includes("caffeinate")) {
    process.kill(record.caffeinatePid, "SIGTERM");
  }
  if (!options.keepHome) removeHome(home, log);
  else {
    log(`kept ${home}`);
  }
  forgetDaemon(name);
  return true;
}

/** Removes a home ppd created (it carries HOME_MARKER and passes assertSafeHome); anything else is left alone. */
function removeHome(home: string, log: (line: string) => void): void {
  let safe: string;
  try {
    safe = assertSafeHome(home);
  } catch {
    return;
  }
  if (!existsSync(join(safe, HOME_MARKER))) return;
  rmSync(safe, { recursive: true, force: true });
  log(`removed ${safe}`);
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {}
  }
}

export interface DaemonStatus {
  record: DaemonRecord;
  live: boolean;
  http: boolean;
  plugins: unknown;
}

export async function daemonStatus(name = "default"): Promise<DaemonStatus | null> {
  const record = readDaemon(name);
  if (!record) return null;
  const live = isDaemonLive(record);
  const http = live && (await httpReady(`${daemonUrl(record.port)}/`));
  let plugins: unknown = null;
  if (live) {
    const result = runPaseo(record.paseoBin, record.home, ["plugin", "ls", "--json"], { timeoutMs: 30_000 });
    if (result.status === 0) {
      try {
        plugins = JSON.parse(result.stdout);
      } catch {
        plugins = result.stdout.trim();
      }
    }
  }
  return { record, live, http, plugins };
}

/** The record for commands that need a running dev daemon. */
export function requireDaemon(name = "default"): DaemonRecord {
  const record = readDaemon(name);
  if (!record || !isDaemonLive(record)) {
    throw new Error(`no running dev daemon "${name}": run \`ppd daemon up\` first`);
  }
  assertSafeHome(record.home);
  const url = daemonUrl(record.port);
  // Callers open record.url (ppd web); a record whose url is not its checked port was not written by ppd.
  if (record.url.replace(/\/$/, "") !== url) {
    throw new SafetyError(`refusing dev daemon "${name}": its recorded url ${record.url} is not ${url}`);
  }
  return record;
}

