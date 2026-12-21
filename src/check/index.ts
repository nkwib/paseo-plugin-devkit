// `ppd check`: the host-contract checks a plugin otherwise finds out about on a phone or after install.
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import minVersion from "semver/ranges/min-version.js";
import validRange from "semver/ranges/valid.js";
import coerce from "semver/functions/coerce.js";
import compareVersions from "semver/functions/compare.js";
import satisfies from "semver/functions/satisfies.js";
import toComparators from "semver/ranges/to-comparators.js";
import { bundleRequires, disallowedClientRequires, disallowedServerRequires, formatKb, sizeReport } from "./bundle.ts";
import { olderDaemonWarning, type OlderDaemonWarning, type ServerContract, serverContextChanges, serverContract } from "./server-rules.ts";
import { compileApprox, CompileError, compileLikePaseo, compileWithHost, describeHost, findEntries, findPaseoApp, findPaseoHost, findPaseoSource, paseoHostVersion, PASEO_COMPILER, type PaseoHost, PASEO_SOURCE_MISSING } from "./compile.ts";
import { atLeast, contractChanges, rulesProvenance, SKIPS_UNSUPPORTED_0_21 } from "./client-rules.ts";
import { VERIFIED_PASEO } from "../compat.ts";
import { classSyntaxErrors, findHermes, hermesParse, hermesSmoke } from "./hermes.ts";
import { boundaryFindings, dependencyFindings, externalPackages, pluginFiles, typesNodeFinding } from "./imports.ts";
import { cleanupWarning, DEFAULT_EVAL_TIMEOUT_MS, evaluateIsolated } from "./isolate.ts";
import { hostIconNames, iconListProblem, staticIconNames } from "./lucide.ts";
import { manifestFindings } from "./manifest.ts";
import { UsageError } from "../usage.ts";

export type Status = "pass" | "warn" | "fail" | "skip";

export interface CheckResult {
  id: string;
  status: Status;
  message: string;
  details?: string[];
}

export interface CheckOptions {
  /** A Paseo checkout for the real compiler. Undefined: PASEO_SOURCE. Null: do not use one. */
  paseoSource?: string | null;
  /** A Paseo.app for the real compiler and icon list. Undefined: discover (PASEO_APP, PATH, /Applications). Null: do not use one. */
  paseoApp?: string | null;
  maxClientBytes?: number;
  maxServerBytes?: number;
  /** Kill plugin evaluation after this long (default 30 s, Paseo's plugin init timeout). */
  evalTimeoutMs?: number;
  /** Kill Paseo's compile step after this long (default 120 s). */
  compileTimeoutMs?: number;
}

export const DEFAULT_MAX_CLIENT_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_SERVER_BYTES = 32 * 1024 * 1024;

interface Manifest {
  id?: unknown;
  requirements?: { paseo?: unknown };
  build?: unknown;
  icon?: unknown;
  [key: string]: unknown;
}

/** The requirements range an app version checks the plugin against, and its key in the manifest. */
interface AppRange {
  key: "paseo" | "app";
  range: string;
}

export interface ClientContract {
  /** The app version whose registration rules the client is checked against. */
  version: string;
  /** The oldest app the requirements admit, when its contract differs from `version`'s. */
  oldest: ({ version: string } & AppRange) | null;
  /** The host when the requirements exclude it: that app would not load the plugin at all. */
  excludedHost: ({ version: string } & AppRange) | null;
}

// From 0.19.0 the app checks requirements.app instead of requirements.paseo when it is set (packages/protocol/src/
// plugin-requirements.ts assertPluginCompatibility, #11494). Older daemons parse requirements strictly
// (packages/server/src/server/plugins/manifest.ts), so no older Paseo loads a plugin that sets it.
const APP_REQUIREMENT_0_19 = "0.19.0";

/** The range the app checks, read raw from the manifest, and the app versions it admits as `||` alternatives. */
function appRequirement(dir: string): (AppRange & { alternatives: string[] }) | null {
  let raw: Record<string, unknown> | undefined;
  try {
    raw = JSON.parse(readFileSync(resolve(dir, "paseo-plugin.json"), "utf8"))?.requirements;
  } catch {}
  // An invalid range fails the manifest check; here it only stops picking a version.
  const valid = (value: unknown) => (typeof value === "string" && value.trim() !== "" && validRange(value) !== null ? value : undefined);
  const app = valid(raw?.app);
  const paseo = valid(raw?.paseo);
  if (app === undefined && paseo === undefined) return null;
  const [key, range, floor] = app !== undefined ? (["app", app, [`>=${APP_REQUIREMENT_0_19}`]] as const) : (["paseo", paseo!, []] as const);
  return { key, range, alternatives: toComparators(range).map((set) => [...set, ...floor].join(" ").trim()) };
}

/**
 * The host's version; without a host, the oldest app the requirements admit; else the verified release. Apps below
 * the range skip the plugin, so only the range's lower bound can reach older rules than the host's.
 */
export function clientContract(host: PaseoHost | null, dir: string): ClientContract {
  const requirement = appRequirement(dir);
  // Per alternative: minVersion gives up on a whole range when one alternative admits nothing.
  const lowestVersion = requirement?.alternatives
    .map((alternative) => minVersion(alternative)?.version)
    .filter((version) => version !== undefined)
    .sort(compareVersions)[0];
  const lowest = requirement && lowestVersion ? { version: lowestVersion, key: requirement.key, range: requirement.range } : null;
  const hostVersion = paseoHostVersion(host);
  // An app the range excludes skips the plugin, so its rules do not apply; the range's own lower bound does.
  // Like Paseo's assertPluginCompatibility: a prerelease is admitted when it or its stable core satisfies the range.
  const admitted = (version: string, range: string) => satisfies(version, range, { loose: true }) || satisfies(coerce(version)?.version ?? version, range);
  const excluded = hostVersion !== undefined && requirement !== null && lowest !== null && !requirement.alternatives.some((range) => admitted(hostVersion, range));
  const version = (excluded ? lowest.version : hostVersion) ?? lowest?.version ?? VERIFIED_PASEO;
  const older = lowest !== null && contractChanges(lowest.version, version);
  return { version, oldest: older ? lowest : null, excludedHost: excluded ? { version: hostVersion, key: lowest.key, range: lowest.range } : null };
}

function excludedHostNote(contract: ClientContract): string {
  const { version, key } = contract.excludedHost!;
  const reason = key === "app" && !atLeast(version, APP_REQUIREMENT_0_19) ? `predates requirements.app (Paseo ${APP_REQUIREMENT_0_19})` : `is outside requirements.${key}`;
  return `the installed Paseo ${version} ${reason}, so it would not load this plugin; checked with Paseo ${contract.version} rules instead`;
}

/** Registration errors the oldest admitted app would raise that the checked host does not, or null. */
async function olderAppRejection(bundle: string, dir: string, contract: ClientContract, icons: ReadonlySet<string> | null, timeoutMs: number): Promise<{ message: string; errors: string[] } | null> {
  if (!contract.oldest) return null;
  const outcome = await evaluateIsolated("client", bundle, dir, { timeoutMs, icons, paseoVersion: contract.oldest.version });
  const result = outcome.ok && !("error" in outcome.result) && outcome.result.target === "client" ? outcome.result : null;
  if (!result?.contractErrors.length) return null;
  return {
    message: `Paseo ${contract.oldest.version}, which requirements.${contract.oldest.key} "${contract.oldest.range}" admits, would reject this client and show none of its UI. Raise requirements.${contract.oldest.key} or use only what that release accepts`,
    errors: result.contractErrors,
  };
}

/** What the contribution does against the oldest admitted daemon's server context, when it is not the checked one. */
async function olderDaemonEvaluation(bundle: string, dir: string, contract: ServerContract, timeoutMs: number): Promise<OlderDaemonWarning | null> {
  const oldest = contract.oldest;
  if (!oldest || !serverContextChanges(oldest.version, contract.version)) return null;
  const outcome = await evaluateIsolated("server", bundle, dir, { timeoutMs, paseoVersion: oldest.version });
  const result = outcome.ok && !("error" in outcome.result) && outcome.result.target === "server" ? outcome.result : null;
  return result ? olderDaemonWarning(oldest, result) : null;
}

export async function runChecks(pluginDir: string, options: CheckOptions = {}): Promise<CheckResult[]> {
  const dir = resolve(pluginDir);
  const results: CheckResult[] = [];
  const add = (id: string, status: Status, message: string, details?: string[]) =>
    results.push({ id, status, message, ...(details?.length ? { details } : {}) });

  const manifestPath = resolve(dir, "paseo-plugin.json");
  if (!existsSync(manifestPath)) {
    add("manifest", "fail", "no paseo-plugin.json");
    return results;
  }
  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("not a JSON object");
  } catch (error) {
    add("manifest", "fail", `paseo-plugin.json is not valid JSON: ${(error as Error).message}`);
    return results;
  }
  const entries = findEntries(dir);
  const vendored = manifestFindings(manifest);
  const manifestProblems = [
    ...vendored.errors,
    !entries.client && !entries.server && "no index.client.tsx/ts or index.server.ts/tsx",
    typeof manifest.icon === "string" && !existsSync(resolve(dir, manifest.icon)) && `icon ${manifest.icon} does not exist`,
  ].filter((problem): problem is string => Boolean(problem));
  if (manifestProblems.length) add("manifest", "fail", manifestProblems.join("; "), vendored.warnings);
  else if (vendored.warnings.length) add("manifest", "warn", vendored.warnings.join("; "));
  else add("manifest", "pass", `${manifest.id}, requires paseo ${manifest.requirements?.paseo}`);
  if (!entries.client && !entries.server) return results;

  const files = pluginFiles(dir);
  const boundaries = boundaryFindings(dir, files);
  add("imports", boundaries.some((f) => f.level === "error") ? "fail" : "pass", boundaries.length ? `${boundaries.length} boundary problem(s)` : "client, server and shared boundaries hold", boundaries.map((f) => f.message));

  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = {};
  if (existsSync(resolve(dir, "package.json"))) pkg = JSON.parse(readFileSync(resolve(dir, "package.json"), "utf8"));
  const imported = externalPackages([...files.client, ...files.server, ...files.shared]);
  const deps = dependencyFindings(imported, pkg, Array.isArray(manifest.build) ? manifest.build : undefined);
  const typesNode = typesNodeFinding(pkg);
  if (typesNode) deps.push(typesNode);
  add(
    "dependencies",
    deps.some((f) => f.level === "error") ? "fail" : deps.length ? "warn" : "pass",
    deps.length ? `${deps.length} finding(s)` : imported.size ? `runtime packages declared: ${[...imported].join(", ")}` : "no runtime packages",
    deps.map((f) => f.message),
  );

  const host = findPaseoHost(options);
  const contract = clientContract(host, dir);
  let clientBundle: string | null = null;
  let serverBundle: string | null = null;
  let realHandlers: string[] | null = null;
  let realEvalError: string | null = null;
  let realEvalMs: number | null = null;
  let realCleanupWarning: string | null = null;
  if (host) {
    const real = await compileWithHost(dir, host, options.compileTimeoutMs);
    if (real.error && real.stage === "evaluate") {
      add("paseo-compile", "pass", `compilePlugin of the ${describeHost(host)} accepted the plugin`);
      clientBundle = real.clientBundle;
      serverBundle = real.serverBundle;
      realEvalError = real.error;
    } else if (real.error) {
      // A load failure is about the host, and its first line already says so (hostLoadFailure).
      const headline = real.stage === "load" ? real.error.split("\n")[0] : `Paseo ${real.stage} failed: ${real.error.split("\n")[0]}`;
      add("paseo-compile", "fail", headline!, real.error.split("\n").slice(1, 20));
    } else {
      add("paseo-compile", "pass", `compilePlugin of the ${describeHost(host)} accepted the plugin`);
      clientBundle = real.clientBundle;
      serverBundle = real.serverBundle;
      realHandlers = real.handlers;
      realEvalMs = real.evalMs;
      if (real.serverBundle && real.returnsCleanup === false) realEvalError = "Plugin contribution must return a cleanup function";
      realCleanupWarning = cleanupWarning(real);
    }
  } else {
    const why = options.paseoApp === null ? "the real compiler was turned off (--approx)" : PASEO_SOURCE_MISSING;
    add("paseo-compile", "skip", `APPROXIMATION: ${why}. Compile, evaluation and icon checks below use an esbuild replica and rules vendored from Paseo, not the host itself`);
  }
  if (!host || (!clientBundle && !serverBundle)) {
    try {
      if (entries.client) clientBundle = (await compileApprox(entries.client, "client", contract.version)).bundle;
      if (entries.server) serverBundle = (await compileApprox(entries.server, "server", contract.version)).bundle;
      add("approx-compile", "pass", `approximation: esbuild with Paseo ${contract.version}'s build options compiled both entries`);
    } catch (error) {
      const locations = error instanceof CompileError ? error.locations : [(error as Error).message];
      add("approx-compile", "fail", `esbuild compile failed: ${locations[0]}`, locations.slice(1, 20));
      return results;
    }
  }

  if (clientBundle) {
    const bad = disallowedClientRequires(clientBundle);
    add("client-requires", bad.length ? "fail" : "pass", bad.length ? `client bundle requires modules the app does not provide: ${bad.join(", ")}` : `client requires only host modules (${bundleRequires(clientBundle).join(", ") || "none"})`);
  }
  if (serverBundle) {
    const bad = disallowedServerRequires(serverBundle);
    add("server-requires", bad.length ? "fail" : "pass", bad.length ? `server bundle leaves bare requires that resolve from Paseo's install, not the plugin: ${bad.join(", ")}` : "server requires only host modules and Node built-ins");
  }

  const lucide = hostIconNames(host, dir);
  const daemon = serverContract(paseoHostVersion(host), dir);
  const evalTimeoutMs = options.evalTimeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS;
  const [serverOutcome, olderDaemon, clientOutcome, older] = await Promise.all([
    serverBundle && !realEvalError && !realHandlers ? evaluateIsolated("server", serverBundle, dir, { timeoutMs: evalTimeoutMs, paseoVersion: daemon.version }) : null,
    serverBundle && !realEvalError ? olderDaemonEvaluation(serverBundle, dir, daemon, evalTimeoutMs) : null,
    clientBundle ? evaluateIsolated("client", clientBundle, dir, { timeoutMs: evalTimeoutMs, icons: lucide?.names ?? null, paseoVersion: contract.version }) : null,
    clientBundle ? olderAppRejection(clientBundle, dir, contract, lucide?.names ?? null, evalTimeoutMs) : null,
  ]);
  if (serverBundle) {
    if (realEvalError) {
      add("server-eval", "fail", `Paseo's evaluator failed on the server bundle: ${realEvalError}`);
    } else if (realHandlers) {
      const summary = `Paseo's evaluator ran the contribution in ${realEvalMs} ms; RPCs: ${realHandlers.join(", ") || "none"}`;
      if (olderDaemon) add("server-eval", "warn", olderDaemon.message, [...olderDaemon.details, ...(realCleanupWarning ? [realCleanupWarning] : []), summary]);
      else if (realCleanupWarning) add("server-eval", "warn", realCleanupWarning, [summary]);
      else add("server-eval", "pass", summary);
    } else if (serverOutcome && !serverOutcome.ok) {
      add("server-eval", "fail", `server bundle failed to evaluate: ${serverOutcome.error}`);
    } else if (serverOutcome?.ok) {
      const result = serverOutcome.result;
      if ("error" in result) add("server-eval", "fail", `server bundle failed to evaluate: ${result.error}`);
      else if (result.target === "server") {
        realEvalMs = result.evalMs;
        if (result.contractErrors.length) add("server-eval", "fail", `Paseo would stop this plugin: ${result.contractErrors.join("; ")}`);
        else {
          const summary = `evaluated in ${result.evalMs} ms; RPCs: ${result.handlers.join(", ") || "none"} (server context of Paseo ${daemon.version})`;
          const leak = cleanupWarning(result);
          // Checked as the oldest admitted daemon: what it lacks shows in this evaluation.
          const lacking = olderDaemon ?? (daemon.oldest?.version === daemon.version ? olderDaemonWarning(daemon.oldest, result) : null);
          if (lacking) add("server-eval", "warn", lacking.message, [...lacking.details, ...(leak ? [leak] : []), summary]);
          else if (leak) add("server-eval", "warn", leak, [summary]);
          else add("server-eval", "pass", summary);
        }
      }
    }
  }

  const contributionIcons = new Set<string>();
  if (clientBundle) {
    if (clientOutcome && !clientOutcome.ok) {
      add("client-eval", "fail", `client bundle failed to evaluate: ${clientOutcome.error}`);
    } else if (clientOutcome?.ok) {
      const result = clientOutcome.result;
      if ("error" in result) add("client-eval", "fail", `client bundle failed to evaluate: ${result.error}`);
      else if (result.target === "client") {
        result.icons.forEach((icon) => contributionIcons.add(icon));
        const summary = `contributions: ${result.contributions.join(", ") || "none"} (${rulesProvenance(contract.version)})`;
        const notes = [
          ...(contract.excludedHost ? [excludedHostNote(contract)] : []),
          ...(result.setupError ? [`contribution threw under stub host modules (may be a stub limit): ${result.setupError}`] : []),
          ...(cleanupWarning(result) ? [cleanupWarning(result)!] : []),
        ];
        const skipped = result.contractWarnings;
        if (result.contractErrors.length) add("client-eval", "fail", "the app would reject this plugin client and show none of its UI", [...result.contractErrors, ...notes, summary]);
        else if (older) add("client-eval", "warn", older.message, [...older.errors, ...skipped, ...notes, summary]);
        else if (skipped.length) add("client-eval", "warn", `Paseo ${contract.version} would load this client but skip or ignore part of it`, [...skipped, ...notes, summary]);
        else if (contract.excludedHost) add("client-eval", "warn", excludedHostNote(contract), [...notes.slice(1), summary]);
        else if (result.setupError) add("client-eval", "warn", `contribution threw under stub host modules (may be a stub limit): ${result.setupError}`, [summary]);
        else if (cleanupWarning(result)) add("client-eval", "warn", cleanupWarning(result)!, [summary]);
        else add("client-eval", "pass", summary);
      }
    }

    const classErrors = await classSyntaxErrors(clientBundle);
    add("hermes-class", classErrors.length ? "fail" : "pass", classErrors.length ? `client bundle contains class syntax, which crashes plugin loading on Hermes (getpaseo/paseo#5783)` : "no class syntax in the client bundle", classErrors.slice(0, 5));

    const hermes = findHermes(dir);
    if (hermes.hermesc) {
      const parsed = hermesParse(hermes.hermesc, clientBundle);
      add("hermes-parse", parsed.ok ? "pass" : "fail", parsed.ok ? "hermesc compiles the client bundle" : "hermesc rejected the client bundle", parsed.ok ? [] : parsed.output.split("\n").slice(0, 10));
    } else {
      add("hermes-parse", "skip", "hermesc not found (install react-native as a devDependency, or set HERMESC)");
    }
    if (hermes.hermes) {
      const smoke = hermesSmoke(hermes.hermes, clientBundle);
      smoke.icons.forEach((icon) => contributionIcons.add(icon));
      if (smoke.ok) add("hermes-vm", "pass", `Hermes VM evaluated the bundle and ran the contribution (${smoke.registered.join(", ") || "no registrations"})`);
      else if (smoke.stage === "contribute") add("hermes-vm", "warn", `contribution threw under stub host modules on Hermes: ${smoke.error}`);
      else add("hermes-vm", "fail", `Hermes VM failed at ${smoke.stage}: ${smoke.error?.split("\n")[0]}`);
    } else {
      add("hermes-vm", "skip", "Hermes VM not found (react-native ships it for macOS; or set HERMES)");
    }
  }

  const staticIcons = new Set(files.client.flatMap((file) => staticIconNames(readFileSync(file, "utf8"))));
  const iconProblem = iconListProblem(host, lucide);
  if (!lucide) {
    const why = iconProblem ?? `no Lucide list (${options.paseoApp === null ? "--approx turns off the app's list" : PASEO_SOURCE_MISSING}, and the plugin has no lucide-react-native)`;
    add("lucide-icons", iconProblem ? "warn" : "skip", `${why}; icons seen: ${[...new Set([...contributionIcons, ...staticIcons])].join(", ") || "none"}`);
  } else {
    const against = lucide.exact ? `${lucide.names.size} Lucide icons of the ${host ? describeHost(host) : "host"}` : `${lucide.names.size} icons of the plugin's own lucide-react-native (approximation: may differ from the app's version)`;
    const unknownContrib = [...contributionIcons].filter((icon) => !lucide.names.has(icon));
    const unknownStatic = [...staticIcons].filter((icon) => !contributionIcons.has(icon) && !lucide.names.has(icon));
    if (unknownContrib.length && atLeast(contract.version, SKIPS_UNSUPPORTED_0_21)) {
      // From 0.21.0 the app draws a fallback; an older app the range admits still throws (client-eval names it).
      const strict = contract.oldest && !atLeast(contract.oldest.version, SKIPS_UNSUPPORTED_0_21) ? `, Paseo ${contract.oldest.version} throws at registration` : "";
      add("lucide-icons", "warn", `unknown Lucide names in contributions (Paseo ${contract.version} draws a fallback icon${strict}): ${unknownContrib.join(", ")}`);
    } else if (unknownContrib.length) add("lucide-icons", "fail", `unknown Lucide names in contributions (Paseo throws at registration): ${unknownContrib.join(", ")}`);
    else if (unknownStatic.length) add("lucide-icons", "warn", `unknown Lucide names in client source (Icon renders nothing): ${unknownStatic.join(", ")}`);
    else add("lucide-icons", iconProblem ? "warn" : "pass", `${new Set([...contributionIcons, ...staticIcons]).size} icon name(s) valid against ${against}`, iconProblem ? [iconProblem] : undefined);
  }

  const maxClient = options.maxClientBytes ?? DEFAULT_MAX_CLIENT_BYTES;
  const maxServer = options.maxServerBytes ?? DEFAULT_MAX_SERVER_BYTES;
  const sizes: string[] = [];
  let over = false;
  if (clientBundle) {
    const size = sizeReport(clientBundle);
    sizes.push(`client ${formatKb(size.bytes)} (${formatKb(size.gzipBytes)} gzip), budget ${formatKb(maxClient)}`);
    over ||= size.bytes > maxClient;
  }
  if (serverBundle) {
    const size = sizeReport(serverBundle);
    sizes.push(`server ${formatKb(size.bytes)} (${formatKb(size.gzipBytes)} gzip), eval ${realEvalMs ?? "?"} ms, budget ${formatKb(maxServer)}`);
    over ||= size.bytes > maxServer;
  }
  add("bundle-size", over ? "warn" : "pass", sizes.join("; "));
  return results;
}

const MARK: Record<Status, string> = { pass: "PASS", warn: "WARN", fail: "FAIL", skip: "SKIP" };

export function formatResults(results: CheckResult[]): string {
  const lines = results.flatMap((result) => [
    `${MARK[result.status]}  ${result.id.padEnd(16)} ${result.message}`,
    ...(result.details ?? []).map((detail) => `      ${detail}`),
  ]);
  const count = (status: Status) => results.filter((result) => result.status === status).length;
  lines.push("", `${count("pass")} passed, ${count("warn")} warnings, ${count("fail")} failed, ${count("skip")} skipped`);
  return lines.join("\n");
}

export async function checkCommand(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      "paseo-source": { type: "string" },
      "paseo-app": { type: "string" },
      approx: { type: "boolean" },
      "max-client-kb": { type: "string" },
      "max-server-kb": { type: "string" },
    },
    strict: true,
  });
  const explicit = values["paseo-source"];
  const paseoSource = values.approx ? null : explicit ? findPaseoSource(explicit) : findPaseoSource();
  if (explicit && !paseoSource) throw new Error(`${explicit} is not a usable Paseo checkout: it needs ${PASEO_COMPILER} and node_modules (run npm ci there)`);
  const app = values["paseo-app"];
  if (app && !findPaseoApp(app)) throw new Error(`${app} is not a Paseo desktop app: it needs Contents/Resources/app.asar and the Paseo Helper`);
  const paseoApp = values.approx ? null : (app ?? undefined);
  // Environment overrides that point nowhere would otherwise fall through silently.
  if (!values.approx && !explicit && process.env.PASEO_SOURCE && !paseoSource) {
    console.error(`warning: PASEO_SOURCE=${process.env.PASEO_SOURCE} is not a usable Paseo checkout (it needs ${PASEO_COMPILER} and node_modules)`);
  }
  if (!values.approx && !app && process.env.PASEO_APP && !findPaseoApp(process.env.PASEO_APP)) {
    console.error(`warning: PASEO_APP=${process.env.PASEO_APP} is not a Paseo desktop app (it needs Contents/Resources/app.asar and the Paseo Helper, as in Paseo ${VERIFIED_PASEO})`);
  }
  const kib = (flag: "max-client-kb" | "max-server-kb") => {
    const value = values[flag];
    if (value === undefined) return undefined;
    if (!/^\d+$/.test(value)) throw new UsageError(`--${flag} must be a whole number of KiB, got ${value}`);
    return Number(value) * 1024;
  };
  const maxClientBytes = kib("max-client-kb");
  const maxServerBytes = kib("max-server-kb");
  const results = await runChecks(positionals[0] ?? ".", {
    paseoSource,
    ...(paseoApp !== undefined ? { paseoApp } : {}),
    ...(maxClientBytes !== undefined ? { maxClientBytes } : {}),
    ...(maxServerBytes !== undefined ? { maxServerBytes } : {}),
  });
  console.log(values.json ? JSON.stringify(results, null, 2) : formatResults(results));
  return results.some((result) => result.status === "fail") ? 1 : 0;
}

export interface ClientCheck {
  /** Registration errors: the app would evaluate none of the plugin's client. */
  errors: string[];
  /** Warnings worth showing (stub limits, cleanup leaks), or a reason the check could not run. */
  notes: string[];
  /** Where the Lucide names came from, or null when icons were not checked. */
  iconSource: string | null;
}

/**
 * The client half of `ppd check` for commands that install: compiles the client entry and evaluates it against
 * the app's registration rules and Lucide names. Null when the plugin has no client.
 */
export async function checkClient(pluginDir: string, options: CheckOptions = {}): Promise<ClientCheck | null> {
  const dir = resolve(pluginDir);
  const entry = findEntries(dir).client;
  if (!entry) return null;
  const host = findPaseoHost(options);
  const lucide = hostIconNames(host, dir);
  const iconProblem = iconListProblem(host, lucide);
  const contract = clientContract(host, dir);
  let bundle: string;
  try {
    bundle = await compileLikePaseo(entry, "client", contract.version);
  } catch (error) {
    return { errors: [`client compile failed: ${(error as Error).message}`], notes: [], iconSource: null };
  }
  const timeoutMs = options.evalTimeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS;
  const [outcome, older] = await Promise.all([
    evaluateIsolated("client", bundle, dir, { timeoutMs, icons: lucide?.names ?? null, paseoVersion: contract.version }),
    olderAppRejection(bundle, dir, contract, lucide?.names ?? null, timeoutMs),
  ]);
  const iconSource = lucide?.source ?? null;
  if (!outcome.ok) return { errors: [outcome.error], notes: [], iconSource };
  const result = outcome.result;
  if ("error" in result) return { errors: [result.error], notes: [], iconSource };
  if (result.target !== "client") return null;
  const notes = [
    ...(contract.excludedHost ? [excludedHostNote(contract)] : []),
    ...(older && !result.contractErrors.length ? [`${older.message}: ${older.errors.join("; ")}`] : []),
    ...(result.contractErrors.length ? [] : result.contractWarnings),
    ...(result.setupError ? [`contribution threw under stub host modules (may be a stub limit): ${result.setupError}`] : []),
    ...(cleanupWarning(result) ? [cleanupWarning(result)!] : []),
    ...(iconProblem ? [iconProblem] : iconSource ? [] : ["icon names not checked: no Lucide list found"]),
  ];
  return { errors: result.contractErrors, notes, iconSource };
}
