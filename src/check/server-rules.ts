// The daemon side of the host contract: which daemon's server context a check runs the contribution against, and
// which admitted daemons lack a member the contribution reads. The members themselves are in
// scripts/server-context.mjs, shared with the host compile script.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import coerce from "semver/functions/coerce.js";
import compareVersions from "semver/functions/compare.js";
import satisfies from "semver/functions/satisfies.js";
import minVersion from "semver/ranges/min-version.js";
import toComparators from "semver/ranges/to-comparators.js";
import validRange from "semver/ranges/valid.js";
import { atLeast, SERVER_MEMBERS } from "../../scripts/server-context.mjs";
import { VERIFIED_PASEO } from "../compat.ts";

export interface ServerContract {
  /** The daemon version whose server context the contribution runs against. */
  version: string;
  /** The oldest daemon requirements.paseo admits, or null without a usable range. */
  oldest: { version: string; range: string } | null;
}

/**
 * The host's version; without a host, the oldest daemon requirements.paseo admits; else the verified release. The
 * daemon reads requirements.paseo even when requirements.app is set (packages/protocol/src/plugin-requirements.ts
 * assertPluginCompatibility, runtime "daemon"), so requirements.app plays no part here.
 */
export function serverContract(hostVersion: string | undefined, dir: string): ServerContract {
  let range: unknown;
  try {
    range = JSON.parse(readFileSync(resolve(dir, "paseo-plugin.json"), "utf8"))?.requirements?.paseo;
  } catch {}
  const valid = typeof range === "string" && range.trim() !== "" && validRange(range) !== null ? range : null;
  // Per alternative: minVersion gives up on a whole range when one alternative admits nothing.
  const alternatives = valid ? toComparators(valid).map((set) => set.join(" ").trim()) : [];
  const lowest = alternatives
    .map((alternative) => minVersion(alternative)?.version)
    .filter((version) => version !== undefined)
    .sort(compareVersions)[0];
  const oldest = valid && lowest ? { version: lowest, range: valid } : null;
  // A daemon the range excludes does not load the plugin, so its context does not apply; the range's lower bound does.
  const admitted = (version: string) => alternatives.some((alt) => satisfies(version, alt, { loose: true }) || satisfies(coerce(version)?.version ?? version, alt));
  const excluded = hostVersion !== undefined && oldest !== null && !admitted(hostVersion);
  return { version: (excluded ? oldest.version : hostVersion) ?? oldest?.version ?? VERIFIED_PASEO, oldest };
}

/** Whether a member was added in (older, newer], so the daemon at `older` passes a smaller context. */
export function serverContextChanges(older: string, newer: string): boolean {
  return [...SERVER_MEMBERS.values()].some(({ since }) => since !== undefined && !atLeast(older, since) && atLeast(newer, since));
}

function sinceRelease(name: string): string {
  return SERVER_MEMBERS.get(name)!.since!.replace(/-.*/, "");
}

/** `server.addHook (added in 0.15.0)`. */
function describeAbsent(version: string, name: string): string {
  return `Paseo ${version} has no server.${name} (added in ${sinceRelease(name)})`;
}

/** A TypeError from using `name` while it is undefined, under any receiver name a bundler gives `server`. */
function usesMissing(error: unknown, name: string): boolean {
  if (!(error instanceof TypeError)) return false;
  if (new RegExp(`\\b${name} is not a function`).test(error.message)) return true;
  const member = SERVER_MEMBERS.get(name);
  const methods = member?.kind === "namespace" ? Object.keys(member.methods) : [];
  return methods.some((method) => error.message.includes(`(reading '${method}')`));
}

/**
 * The contribution threw. When it read a member this daemon lacks (`absent`) or one no daemon has (`unknown`), and
 * the error is from using it, the daemon would stop the plugin the same way: returns the contract error, else null.
 */
export function missingMemberError(error: unknown, version: string, absent: Iterable<string>, unknown: Iterable<string>): string | null {
  const message = (error as Error)?.message ?? String(error);
  const known = [...absent].find((name) => usesMissing(error, name));
  if (known) return `${describeAbsent(version, known)}, and the contribution threw: ${message}. Guard the call with typeof, or require a newer Paseo`;
  const other = [...unknown].find((name) => usesMissing(error, name));
  if (other) return `server.${other} is not part of Paseo's plugin server context, and the contribution threw: ${message}`;
  return null;
}

export interface OlderDaemonWarning {
  message: string;
  details: string[];
}

/**
 * What the contribution did against the context of the oldest admitted daemon: it stopped on a member that daemon
 * lacks (`contractErrors`), or it read such members and went on without them (`absent`).
 */
export function olderDaemonWarning(oldest: { version: string; range: string }, result: { contractErrors: string[]; absent: string[] }): OlderDaemonWarning | null {
  const admits = `Paseo ${oldest.version}, which requirements.paseo "${oldest.range}" admits`;
  if (result.contractErrors.length) {
    return { message: `${admits}, would stop this plugin's server. Raise requirements.paseo or use only what that release has`, details: result.contractErrors };
  }
  if (!result.absent.length) return null;
  return {
    message: `${admits}, lacks server members this plugin reads, so it runs there without them. Raise requirements.paseo if the plugin needs them`,
    details: result.absent.map((name) => describeAbsent(oldest.version, name)),
  };
}
