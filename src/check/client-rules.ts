// Portions adapted from Paseo (https://github.com/getpaseo/paseo) at commit 9e2f43e3f0a61fbfe9745934d6b805b0875ccd9b:
//   packages/app/src/plugins/{evaluate.ts, client-runtime.ts, actions.ts, icons.ts, themes/index.ts, themes/palette.ts,
//   shortcuts/ids.ts}, packages/app/src/keyboard/shortcut-string.ts, packages/plugin/src/icons.ts
// That is tag v0.22.2; a rule added after v0.15.4 applies from the first release that has it. The 0.13 to 0.15.4 rules
// are from commit d34d17a9072149320ace35ec2a2e5c7dcd992cb3 (v0.13.0), the pre-0.13 rules from commit
// 9bd58f66b2dfc195898bf1178e84f02933c0d41e, whose evaluate.ts is the one released in 0.11.2 and 0.12.0.
// Copyright (c) 2025-present Mohamed Boudra. Licensed under the Apache License, Version 2.0; see THIRD_PARTY_NOTICES.
// Modified: the registration checks are rewritten as a standalone class with no app or React dependencies, take the
// icon set and host version as parameters, and collect every violation instead of throwing on the first. The combo
// parser keeps only the grammar, to tell whether a combo parses. The client context's non-registration members
// (client-runtime.ts, and createPluginCapabilities in actions.ts) are kept as names with the release that added them.
//
// The app's client registration rules. The app throws on the first violation and the whole plugin client fails
// to evaluate; the only trace is a console.warn("[Plugins] Failed to evaluate ..."). Here every violation is
// collected instead.
import coerce from "semver/functions/coerce.js";
import compareVersions from "semver/functions/compare.js";
import parse from "semver/functions/parse.js";
import { VERIFIED_PASEO } from "../compat.ts";

/** The release the 0.13 rules were copied from, and the last release whose rule sources were read. */
export const RULES_CAPTURED = "0.13.0";
export const RULES_CONFIRMED_THROUGH = "0.22.3";
/** The 0.13.0 rule sources are byte-identical through this release; 0.16.0-beta.1 changed them. */
const RULES_013_CONFIRMED_THROUGH = "0.15.4";

/**
 * The upstream files this one copies, with their SHA-256 at RULES_CONFIRMED_THROUGH. A copy with no alarm goes
 * stale silently, and `ppd check` would keep passing plugins against rules nobody has re-read, so
 * test/rules-drift.test.ts compares these against a Paseo checkout whenever PASEO_SOURCE is set.
 *
 * When one of these fails: read the upstream file, update the rules below if they changed, then record the new
 * digest here and set RULES_CONFIRMED_THROUGH to the release that was read.
 */
export const RULES_SOURCES: Readonly<Record<string, string>> = {
  "packages/app/src/plugins/evaluate.ts": "e62bf089f7cf7855e6cc662ee157c96058dd6d6556dd372c5518cc78705c5ec4",
  "packages/app/src/plugins/client-runtime.ts": "61cbb8e20e7e92a759ab9977d13b3e878bb837bf35d479c410ba45ffb53e0988",
  "packages/app/src/plugins/actions.ts": "35587146cdc4d0f9380d70cf4dc2dda5f804cdff24e8508b30eecbb660fd3f74",
  "packages/app/src/plugins/icons.ts": "6a9e6af414986e9f3f7272aa2210073d16d9764bea54abc99d5262e6c47595bf",
  "packages/app/src/plugins/themes/index.ts": "d60d788a6e5d852da24130ac253ad8064e5491800e6706076ed162cca4dfd501",
  // The theme schema moved here from themes/index.ts in 0.21.0.
  "packages/app/src/plugins/themes/palette.ts": "42890a78957d9b8864315dc0adf816ef9ba2f9beefef00467935d3db9485cbbb",
  "packages/plugin/src/icons.ts": "a63be14cdcf53e56871178cade18e30e27fd1009c18be643b969f245be43e04c",
  "packages/app/src/plugins/shortcuts/ids.ts": "33d7fe0b62398596200d91d95e31c992542b9e7395ad72d96a4149471b0ff004",
  "packages/app/src/keyboard/shortcut-string.ts": "fe5fff0ed64959dc6c4e00c6efdde9d22a800f47f0549103861fdfd3dccde62e",
};

/** The pre-0.13 rules in this file are the evaluator released in these two versions. */
export const RULES_CAPTURED_LEGACY = "0.11.2 and 0.12.0";

/**
 * How the rules relate to the version they are applied as. `ppd check` used to print "(Paseo <host> rules)",
 * which claims the host's own rules were applied; they are a copy, and a host released after
 * RULES_CONFIRMED_THROUGH may have rules nobody has read into this file.
 */
export function rulesProvenance(appliedAs: string): string {
  if (!hasContract013(appliedAs)) return `checked as Paseo ${appliedAs}, rules copied from the ${RULES_CAPTURED_LEGACY} release`;
  if (!atLeast(appliedAs, SURFACES_0_16)) return `checked as Paseo ${appliedAs}, rules copied from ${RULES_CAPTURED} and confirmed through ${RULES_013_CONFIRMED_THROUGH}`;
  const note = `checked as Paseo ${appliedAs}, rules read from ${RULES_CONFIRMED_THROUGH}`;
  const normalized = coerce(appliedAs)?.version ?? appliedAs;
  return compareVersions(normalized, RULES_CONFIRMED_THROUGH) > 0 ? `${note}; newer rules unchecked` : note;
}

const CONTRIBUTION_ID = /^[a-z][a-z0-9-]*$/;
// packages/app/src/plugins/shortcuts/ids.ts: action, keybinding and scope ids may have dotted segments.
const BARE_ID = /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*$/;
const PANEL_LOCATIONS = ["workspace", "explorer"];
const TIMELINE_ITEM_TYPES = ["user_message", "assistant_message", "reasoning", "tool_call", "todo", "error", "compaction"];
const ACTION_CONTEXTS = ["global", "workspace", "agent"];
const THEME_KEYS = ["id", "name", "appearance", "colors"];
const THEME_APPEARANCES = ["light", "dark"];
const THEME_COLORS = ["background", "foreground", "raised", "control", "border", "mutedForeground", "ring"];
const THEME_OPTIONAL_COLORS = ["accent"];
// themes/index.ts:43-48 at v0.20.3, added in v0.16.0; themes/palette.ts:37-42 at v0.22.2.
const THEME_OPTIONAL_COLORS_0_16 = ["accent", "sidebar", "sidebarHover", "sidebarSelected", "surface3", "surface4", "foregroundExtraMuted"];
const THEME_NAME_MAX = 60;
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const HEX_SHAPES = "#rgb, #rrggbb or #rrggbbaa";
/** File panels, translated labels, `{ svg }` and component icons, and the notification timeline item. */
export const CONTRACT_0_13 = "0.13.0-beta.1";
/** Agent panels, and workspace panels without `context`. */
export const PANELS_0_13 = "0.13.0-beta.2";
// The releases below are where evaluate.ts and themes/index.ts (themes/palette.ts from 0.21.0) first carry each
// rule, read tag by tag from v0.15.4 to v0.22.2. None of them has an earlier prerelease tag with the rule unless
// noted.
/** Composer items, New workspace items and sidebar views. */
export const SURFACES_0_16 = "0.16.0-beta.1";
/** Workspace row badges, and six more optional theme colors. Neither is in the 0.16.0 betas. */
export const ROW_BADGES_0_16 = "0.16.0";
export const NOTIFICATION_OPEN_0_18 = "0.18.0";
/** client.workspaceLayout (client-runtime.ts); not in 0.18.2. */
export const WORKSPACE_LAYOUT_0_19 = "0.19.0-beta.1";
/** Actions, keybindings, composer pill items, Command Center action items, and panel minWidth, params and identity. */
export const ACTIONS_0_20 = "0.20.0";
/** Not in 0.20.0 to 0.20.2. */
export const CHAT_FOOTER_0_20_3 = "0.20.3";
/**
 * From 0.21.0 the app skips one contribution with a console warning, where it used to throw and drop the whole
 * client, when a value is one a newer SDK could send: a context, panel location, `when` key or timeline item type it
 * does not support, a file panel whose only matchers it does not know, a theme its schema refuses, or an action
 * skipped that way (its keybindings and Command Center items are skipped too). Unknown file matcher and theme keys
 * are ignored, and an unknown Lucide name is drawn as a fallback (icons.ts). The app also adds client.sidebarView.
 */
export const SKIPS_UNSUPPORTED_0_21 = "0.21.0";
/**
 * Not in 0.22.0 or 0.22.1, which were cut from a release branch without it. The nightlies from
 * 0.22.2-nightly.20261219.1 have it (so does 0.21.7-nightly.20261218.2, which this cannot express).
 */
export const SIDEBAR_FOOTER_ICON_0_22_2 = "0.22.2-nightly.20261219.1";
/** Releases that changed a rule without adding a client member, for contractChanges. */
const RULE_RELEASES = [SKIPS_UNSUPPORTED_0_21];
const LABEL_ERROR = "Plugin label must be a non-empty string or a translation message";
const SVG_ICON_MAX_BYTES = 64 * 1024;
const EXTERNAL_HREF = /\s(?:href|xlink:href)\s*=\s*(?:(["'])(.*?)\1|([^\s>]+))/gi;

type Contribution = Record<string, unknown>;

/** A registration (client.addX): the app's checks for one call. */
interface Registration {
  /** The first release that defines it. Older apps leave it undefined, so calling it throws. */
  since?: string;
  /** `c` is the first argument when it is an object, `args` all of them. */
  check(rules: ClientRules, c: Contribution, args: unknown[]): void;
  /** It returns a button handle (PluginButtonRegistration) rather than a cleanup. */
  handle?: true;
}

/** Anything else the app puts on the context, which the check stubs: a function (rpc, subscribe) or an object (i18n). */
interface Capability {
  since?: string;
  capability: "function" | "object";
}

/** One member of the client context the app hands a plugin's contribution. */
export type ClientMember = Registration | Capability;

// packages/app/src/keyboard/shortcut-string.ts KEY_MAP. It is a plain object, so the app's lookup also finds
// Object.prototype members ("toString", "constructor"), and so does this one.
const KEY_MAP: Record<string, unknown> = {};
for (let i = 0; i < 26; i++) KEY_MAP[String.fromCharCode(65 + i)] = true;
for (let i = 0; i <= 9; i++) KEY_MAP[String(i)] = true;
for (let i = 1; i <= 12; i++) KEY_MAP[`F${i}`] = true;
for (const key of ["Digit", "-", "=", "\\", "[", "]", ";", "'", ",", ".", "`", "/", "?", "Space", "Enter", "Backspace", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Tab", "Delete", "Home", "End", "PageUp", "PageDown", "Insert"]) {
  KEY_MAP[key] = true;
}
const MODIFIERS = ["Cmd", "Ctrl", "Alt", "Shift", "Mod"];

/** parseShortcutString: modifiers and exactly one KEY_MAP key, joined by "+", with no empty part. */
function parsesAsShortcut(combo: string): boolean {
  const parts = combo.split("+");
  if (parts.some((part) => part === "")) return false;
  const keys = parts.filter((part) => !MODIFIERS.includes(part));
  return keys.length === 1 && Boolean(KEY_MAP[keys[0]!]);
}

/** parseChordString: shortcuts separated by single spaces. */
function parsesAsChord(chord: string): boolean {
  return chord.split(" ").every(parsesAsShortcut);
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const isFunction = (value: unknown): boolean => typeof value === "function";
const isComponentType = (value: unknown): boolean =>
  typeof value === "function" || (typeof value === "object" && value !== null && "$$typeof" in value);
const isSvgIcon = (icon: unknown): icon is { svg: string } =>
  typeof icon === "object" && icon !== null && !("$$typeof" in icon) && typeof Reflect.get(icon, "svg") === "string";
const selectorEntries = (entries: unknown, extension: boolean): entries is string[] =>
  Array.isArray(entries) &&
  entries.every((entry) => typeof entry === "string" && entry.trim() === entry && entry.length > 0 && !/[\\/*?]/.test(entry) && (!extension || !entry.includes(".")));

/** A file panel's `files`: only `extensions` (no dots) and optional `filenames`, plain names, at least one in all. */
function validFileSelector(files: unknown): boolean {
  if (!files || typeof files !== "object") return false;
  const { extensions, filenames, ...rest } = files as Record<string, unknown>;
  return Object.keys(rest).length === 0 && selectorEntries(extensions, true) && (filenames === undefined || selectorEntries(filenames, false)) &&
    extensions.length + (Array.isArray(filenames) ? filenames.length : 0) > 0;
}

/** findSvgIconProblem: why the app refuses an inline SVG icon, or null. */
export function svgIconProblem(svg: string): string | null {
  if (Buffer.byteLength(svg) > SVG_ICON_MAX_BYTES) return "exceeds 64 KiB";
  if (!/^\s*<svg(?:\s|>)/i.test(svg)) return "not an SVG document";
  if (/<script(?:\s|>)/i.test(svg)) return "script elements are not allowed";
  if (/<foreignObject(?:\s|>)/i.test(svg)) return "foreignObject elements are not allowed";
  if (/<style(?:\s|>)/i.test(svg)) return "style elements are not allowed";
  if (/\son[a-z0-9_-]*\s*=/i.test(svg)) return "event-handler attributes are not allowed";
  if (/javascript\s*:/i.test(svg)) return "javascript URLs are not allowed";
  for (const match of svg.matchAll(EXTERNAL_HREF)) {
    if (!(match[2] ?? match[3] ?? "").startsWith("#")) return "external href references are not allowed";
  }
  return null;
}

/** Whether `version` (an app or source version; a prerelease sorts below its release) is at least `since`. */
export function atLeast(version: string, since: string): boolean {
  const parsed = parse(version) ?? coerce(version);
  return parsed !== null && compareVersions(parsed, since) >= 0;
}

/** Whether `version` has the 0.13 client contract. */
export function hasContract013(version: string): boolean {
  return atLeast(version, CONTRACT_0_13);
}

/**
 * Whether the app at `newer` judges a client differently from the app at `older`: some member's first release
 * or a rule's (RULE_RELEASES) lies in (older, newer]. Every versioned rule is gated on such a release.
 */
export function contractChanges(older: string, newer: string): boolean {
  const releases = [...[...ClientRules.members.values()].map(({ since }) => since), ...RULE_RELEASES];
  return releases.some((since) => since !== undefined && !atLeast(older, since) && atLeast(newer, since));
}

/**
 * A TypeError from using `name` while it is undefined, under any receiver name a bundler gives `client`: calling it,
 * or for an object member reading through it (`client.i18n.locale`), which V8 reports without the member's name.
 */
function usesMissing(error: unknown, name: string): boolean {
  if (!(error instanceof TypeError)) return false;
  if (new RegExp(`\\b${name} is not a function`).test(error.message)) return true;
  const member = ClientRules.members.get(name);
  return member !== undefined && "capability" in member && member.capability === "object" && /^Cannot (?:read|destructure) propert/.test(error.message);
}

/**
 * Validates registrations like the evaluate.ts of the app at `paseoVersion` (default: the verified release).
 * `icons` is the app's Lucide name set; null skips the icon-name rule (no icon list available).
 */
export class ClientRules {
  readonly errors: string[] = [];
  /**
   * What the app (0.21.0 and later) logs with console.warn and works around: a contribution it skips, keys it
   * ignores, an icon it draws as a fallback. The rest of the client loads.
   */
  readonly warnings: string[] = [];
  private readonly ids = new Map<string, Set<string>>();
  /** Actions skipped for an unsupported context (0.21.0): their ids stay taken, and what runs them is skipped. */
  private readonly skippedActions = new Set<string>();
  private readonly surfaces = new Set<string>();
  private readonly legacySidebarSurfaces: { id: string; surface: string }[] = [];
  private readonly absentRead = new Set<string>();

  private readonly icons: ReadonlySet<string> | null;
  readonly paseoVersion: string;
  private readonly modern: boolean;
  private readonly flatPanels: boolean;
  /** The app skips what it does not support instead of rejecting the client (SKIPS_UNSUPPORTED_0_21). */
  private readonly skips: boolean;
  private readonly isMessage: (value: unknown) => boolean;

  /**
   * `isMessage` recognizes the translation messages the SDK's `message()` creates. The evaluator stubs the SDK, so it
   * passes its stub check; without one, no value is a message.
   */
  constructor(icons: ReadonlySet<string> | null, paseoVersion: string = VERIFIED_PASEO, isMessage: (value: unknown) => boolean = () => false) {
    this.icons = icons;
    this.paseoVersion = paseoVersion;
    this.modern = hasContract013(paseoVersion);
    this.flatPanels = atLeast(paseoVersion, PANELS_0_13);
    this.skips = atLeast(paseoVersion, SKIPS_UNSUPPORTED_0_21);
    this.isMessage = isMessage;
  }

  /** `client.<name>` in the app at this version, or undefined. A read of a missing one is remembered. */
  member(name: string): ClientMember | undefined {
    const member = ClientRules.members.get(name);
    if (member && (member.since === undefined || this.at(member.since))) return member;
    this.absentRead.add(name);
    return undefined;
  }

  has(name: string): boolean {
    return this.member(name) !== undefined;
  }

  private at(since: string): boolean {
    return atLeast(this.paseoVersion, since);
  }

  private fail(message: string): void {
    this.errors.push(message);
  }

  /** The app's console.warn text, without its "[Plugins] " prefix. */
  private warn(message: string): void {
    this.warnings.push(message);
  }

  /**
   * Skips a contribution (0.21.0): the app warns and records nothing, so its id is free again unless an earlier
   * contribution holds it (`recorded` is false for a duplicate, which already failed).
   */
  private skip(message: string, scope?: string, id?: string, recorded = true): void {
    if (scope !== undefined && id !== undefined && recorded) this.ids.get(scope)?.delete(id);
    this.warn(message);
  }

  private id(value: unknown, label: string): string | null {
    const id = text(value);
    if (!CONTRIBUTION_ID.test(id)) {
      this.fail(`Invalid ${label}: ${String(value)}`);
      return null;
    }
    return id;
  }

  /** requireBareId: like `id`, with dotted segments. */
  private bareId(value: unknown, label: string): string | null {
    const id = text(value);
    if (!BARE_ID.test(id)) {
      this.fail(`Invalid ${label}: ${String(value)} (expected a lowercase id like "list.next")`);
      return null;
    }
    return id;
  }

  /** Records `id` in `scope` and returns whether it was already there. */
  private taken(scope: string, id: string): boolean {
    const seen = this.ids.get(scope) ?? new Set<string>();
    this.ids.set(scope, seen);
    const duplicate = seen.has(id);
    seen.add(id);
    return duplicate;
  }

  /** Records `id` in `scope`, failing a duplicate. Returns whether this call recorded it. */
  private unique(scope: string, id: string, duplicate: string): boolean {
    if (!this.taken(scope, id)) return true;
    this.fail(`${duplicate}: ${id}`);
    return false;
  }

  /**
   * resolveRegisteredAction: an action this plugin added earlier in setup, by its trimmed id. From 0.21.0 an action
   * the app skipped skips the caller too (`skipped`); before, there are none.
   */
  private knownAction(value: unknown): { action: string } | { skipped: string } | null {
    const action = text(value);
    if (this.skippedActions.has(action)) return { skipped: action };
    if (this.ids.get("action")?.has(action)) return { action };
    this.fail(`Unknown action "${String(value)}": add it with client.addAction first`);
    return null;
  }

  /**
   * A label: a non-empty string, and from 0.13 a translation message too. From 0.13 a value that is neither throws
   * the SDK's own message (requirePluginText); an empty string gets `missing`, like before 0.13.
   */
  private label(value: unknown, missing: string): void {
    if (typeof value === "string" ? value.trim() !== "" : this.modern && this.isMessage(value)) return;
    this.fail(this.modern && typeof value !== "string" ? LABEL_ERROR : missing);
  }

  private component(value: unknown, owner: string): void {
    if (!isComponentType(value)) this.fail(`${owner} is not a component`);
  }

  /** normalizePanelMinWidth (from 0.20.0). */
  private minWidth(value: unknown, owner: string): void {
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value <= 0)) this.fail(`${owner} minWidth must be a positive finite number`);
  }

  /** A Lucide name in the app's list. From 0.21.0 an unknown one is drawn as a fallback instead of throwing. */
  private lucide(name: unknown, owner: string): void {
    if (!this.icons) return;
    const icon = text(name);
    if (this.icons.has(icon)) return;
    if (this.skips) this.warn(`${owner} uses unknown Lucide icon "${icon}"; rendering fallback`);
    else this.fail(this.modern ? `${owner} has an invalid icon: unknown Lucide icon "${icon}"` : `Unknown Lucide icon: ${String(name)}`);
  }

  /** The icon rule: before 0.13 a non-empty Lucide name; from 0.13 parsePluginIcon (`serializable` refuses components). */
  private icon(owner: string, icon: unknown, serializable = false): void {
    if (!this.modern || typeof icon === "string") {
      if (!text(icon)) this.fail(`${owner} has no icon`);
      else this.lucide(icon, owner);
      return;
    }
    if (!serializable && isComponentType(icon)) return;
    if (!isSvgIcon(icon)) {
      this.fail(`${owner} has an invalid icon: expected a Lucide icon name${serializable ? " or { svg }" : ", { svg }, or a component"}`);
      return;
    }
    const problem = svgIconProblem(icon.svg.trim());
    if (problem) this.fail(`${owner} has an invalid icon: ${problem}`);
  }

  /**
   * The theme shape. Before 0.21.0 the app parses the contribution through a strict zod schema inside `addTheme`, so
   * one bad color, one missing key or one extra key throws and the whole client is dropped with no theme-specific
   * message. From 0.21.0 (themes/palette.ts) the schema strips unknown keys with a warning, and a theme it refuses
   * is skipped alone. The pre-0.13 schema differs only in `name`, and 0.16.0 adds six optional colors.
   */
  private theme(id: string, c: Contribution, recorded: boolean): void {
    const problems: string[] = [];
    const extra = Object.keys(c).filter((key) => !THEME_KEYS.includes(key));
    if (extra.length && !this.skips) problems.push(`Theme ${id} has keys the app does not accept: ${extra.join(", ")}`);

    if (typeof c.name === "string") {
      const name = c.name.trim();
      if (!name) problems.push(`Theme ${id} has no name`);
      else if (name.length > THEME_NAME_MAX) problems.push(`Theme ${id} has a name of ${name.length} characters: the app allows ${THEME_NAME_MAX}`);
    } else if (!(this.modern && this.isMessage(c.name))) {
      problems.push(`Theme ${id} has no name: ${this.modern ? "expected a string of 1 to 60 characters or a translation message" : "expected a string of 1 to 60 characters"}`);
    }

    if (typeof c.appearance !== "string" || !THEME_APPEARANCES.includes(c.appearance)) {
      problems.push(`Theme ${id} has an invalid appearance: expected "light" or "dark"`);
    }

    const optional = this.at(ROW_BADGES_0_16) ? THEME_OPTIONAL_COLORS_0_16 : THEME_OPTIONAL_COLORS;
    const colors = c.colors;
    let unknown: string[] = [];
    if (typeof colors !== "object" || colors === null || Array.isArray(colors)) {
      problems.push(`Theme ${id} has no colors: expected ${THEME_COLORS.join(", ")} and the optional ${optional.join(", ")}`);
    } else {
      const entries = colors as Record<string, unknown>;
      const missing = THEME_COLORS.filter((key) => !(key in entries));
      if (missing.length) problems.push(`Theme ${id} is missing colors: ${missing.join(", ")}`);
      unknown = Object.keys(entries).filter((key) => !THEME_COLORS.includes(key) && !optional.includes(key));
      if (unknown.length && !this.skips) problems.push(`Theme ${id} has colors the app does not accept: ${unknown.join(", ")}`);
      // An optional color left undefined is absent to the schema; a required one left undefined is not a hex color.
      const invalid = [...THEME_COLORS, ...optional].filter(
        (key) =>
          key in entries &&
          !(optional.includes(key) && entries[key] === undefined) &&
          !(typeof entries[key] === "string" && HEX_COLOR.test(entries[key] as string)),
      );
      if (invalid.length) problems.push(`Theme ${id} has colors that are not hex colors (${HEX_SHAPES}): ${invalid.join(", ")}`);
    }

    if (!this.skips) {
      problems.forEach((problem) => this.fail(problem));
    } else if (problems.length) {
      this.skip(`Skipping unsupported theme ${id}: ${problems.join("; ")}`, "theme", id, recorded);
    } else {
      if (extra.length) this.warn(`Theme ${id} ignored unknown fields: ${extra.join(", ")}`);
      if (unknown.length) this.warn(`Theme ${id} colors ignored unknown fields: ${unknown.join(", ")}`);
    }
  }

  private sidebarItem(section: "header" | "footer", c: Contribution): void {
    const id = this.id(c.id, `sidebar ${section} item id`);
    if (!id) return;
    this.unique(`sidebar-${section}`, id, `Duplicate sidebar ${section} item`);
    this.label(c.title, `Sidebar item ${id} has no title`);
    this.component(c.Component, `Sidebar item ${id}`);
  }

  private panel(c: Contribution, context: unknown): void {
    const contexts = this.flatPanels ? [undefined, "workspace", "agent"] : ["workspace", "agent"];
    // addWorkspacePanel skips an unsupported context before it reads anything else.
    if (this.skips && typeof context === "string" && !contexts.includes(context)) {
      this.skip(`Skipping workspace panel ${String(c.id)}: unsupported context "${context}"`);
      return;
    }
    const id = this.id(c.id, "workspace panel id");
    if (!id) return;
    const recorded = this.unique("workspace-panel", id, "Duplicate workspace panel");
    this.label(c.title, `Workspace panel ${id} has no title`);
    this.icon(`Workspace panel ${id}`, c.icon);
    if (!contexts.includes(context as string)) this.fail(`Workspace panel ${id} has invalid context`);
    if (!isFunction(c.Component)) this.fail(`Workspace panel ${id} is not a component`);
    const fields = this.at(ACTIONS_0_20);
    if (fields && c.params !== undefined && (!c.params || typeof (c.params as { safeParse?: unknown }).safeParse !== "function")) {
      this.fail(`Workspace panel ${id} has invalid params schema`);
    }
    if (fields && c.identity !== undefined && !isFunction(c.identity)) this.fail(`Workspace panel ${id} has invalid identity function`);
    if (c.locations !== undefined) {
      const locations = c.locations;
      if (!Array.isArray(locations) || locations.length === 0) this.fail(`Workspace panel ${id} must support at least one location`);
      else if (!this.skips) {
        for (const location of locations) if (!PANEL_LOCATIONS.includes(location)) this.fail(`Workspace panel ${id} has invalid location: ${String(location)}`);
        if (new Set(locations).size !== locations.length) this.fail(`Workspace panel ${id} has duplicate locations`);
      } else if (locations.some((location) => typeof location !== "string")) {
        this.fail(`Workspace panel ${id} has invalid location`);
      } else if (new Set(locations).size !== locations.length) {
        this.fail(`Workspace panel ${id} has duplicate locations`);
      } else {
        const unsupported = locations.filter((location) => !PANEL_LOCATIONS.includes(location));
        if (unsupported.length) this.warn(`Workspace panel ${id} ignored unsupported locations: ${unsupported.join(", ")}`);
        if (unsupported.length === locations.length) {
          this.skip(`Skipping workspace panel ${id}: no supported locations`, "workspace-panel", id, recorded);
          return;
        }
      }
    }
    if (fields) this.minWidth(c.minWidth, `Workspace panel ${id}`);
  }

  /**
   * A file panel's `files`. Returns false when the app skips the panel (0.21.0): it ignores matcher keys it does not
   * know, and a selector left with no extension or filename matchers then skips the panel instead of throwing.
   */
  private fileSelector(id: string, files: unknown, recorded: boolean): boolean {
    const invalid = () => this.fail(`File panel ${id} has invalid selector`);
    if (!this.skips) {
      if (!validFileSelector(files)) invalid();
      return true;
    }
    if (!files || typeof files !== "object" || Array.isArray(files)) {
      invalid();
      return true;
    }
    const { extensions, filenames, ...rest } = files as Record<string, unknown>;
    const unknown = Object.keys(rest);
    if (unknown.length) this.warn(`File panel ${id} ignored unknown matcher keys: ${unknown.join(", ")}`);
    if (extensions === undefined ? unknown.length === 0 : !selectorEntries(extensions, true)) {
      invalid();
      return true;
    }
    if (filenames !== undefined && !selectorEntries(filenames, false)) {
      invalid();
      return true;
    }
    if ((Array.isArray(extensions) ? extensions.length : 0) + (Array.isArray(filenames) ? filenames.length : 0) > 0) return true;
    if (!unknown.length) {
      invalid();
      return true;
    }
    this.skip(`Skipping file panel ${id}: no supported file matchers`, "file-panel", id, recorded);
    return false;
  }

  /** An id, a duplicate check and a component: composer, New workspace and chat footer items. */
  private componentItem(c: Contribution, label: string, scope: string, owner: string): void {
    const id = this.id(c.id, `${label} id`);
    if (!id) return;
    this.unique(scope, id, `Duplicate ${label}`);
    this.component(c.Component, `${owner} ${id}`);
  }

  /**
   * The app's PluginClientContext by name: the registrations evaluate.ts defines and the runtime it spreads in
   * (client-runtime.ts, createPluginCapabilities in actions.ts). A name outside it is undefined in the app and throws
   * when called; a member with `since` is undefined in older apps.
   */
  static readonly members: ReadonlyMap<string, ClientMember> = new Map<string, ClientMember>([
    ["paseo", { capability: "object" }],
    ["rpc", { capability: "function" }],
    ["openSettings", { capability: "function" }],
    ["openScreen", { capability: "function" }],
    ["openSurface", { capability: "function" }],
    ["openPanel", { capability: "function" }],
    ["playAudio", { capability: "function" }],
    // Not in the SDK's PluginClientContext type, but the app spreads its runtime, hosts included, into the context.
    ["hosts", { capability: "object" }],
    ["i18n", { since: CONTRACT_0_13, capability: "object" }],
    ["composers", { since: SURFACES_0_16, capability: "function" }],
    ["subscribe", { since: SURFACES_0_16, capability: "function" }],
    ["workspaceLayout", { since: WORKSPACE_LAYOUT_0_19, capability: "function" }],
    // evaluate.ts builds it per plugin (sidebar-view/selection.ts): isActive, select, selectDefault, toggle, subscribe.
    ["sidebarView", { since: SKIPS_UNSUPPORTED_0_21, capability: "object" }],
    // Runtime fields the app spreads into the context with the rest of client-runtime.ts, like `hosts`.
    ["lifetimeSignal", { since: SKIPS_UNSUPPORTED_0_21, capability: "object" }],
    ["sidebarViewStore", { since: SKIPS_UNSUPPORTED_0_21, capability: "object" }],
    [
      "addSettingsScreen",
      {
        check: (r, c) => {
          const id = r.id(c.id, "settings screen id");
          if (!id) return;
          r.unique("settings-screen", id, "Duplicate settings screen");
          r.label(c.title, `Invalid settings screen: ${id}`);
          if (r.modern) r.icon(`Settings screen ${id}`, c.icon);
          else r.lucide(c.icon, `Settings screen ${id}`);
        },
      },
    ],
    ["addScreen", { check: (r, c) => r.screen(c) }],
    ["addSurface", { check: (r, _c, args) => r.screen({ id: args[0], title: args[0], Component: args[1] }) }],
    ["addSidebarHeaderItem", { check: (r, c) => r.sidebarItem("header", c) }],
    ["addSidebarFooterItem", { check: (r, c) => r.sidebarItem("footer", c) }],
    // The footer item rules with an icon presentation; footer icons and footer items share one id namespace.
    ["addSidebarFooterIcon", { since: SIDEBAR_FOOTER_ICON_0_22_2, check: (r, c) => r.sidebarItem("footer", c) }],
    [
      "addSidebarItem",
      {
        check: (r, c) => {
          const id = r.id(c.id, "sidebar item id");
          if (!id) return;
          r.icon(`Sidebar item ${id}`, c.icon);
          const surface = r.id(c.surface, "sidebar surface id");
          r.unique("sidebar-header", id, "Duplicate sidebar header item");
          r.label(c.title, `Sidebar item ${id} has no title`);
          if (surface) r.legacySidebarSurfaces.push({ id, surface });
        },
      },
    ],
    ["addComposerItem", { since: SURFACES_0_16, check: (r, c) => r.componentItem(c, "composer item", "composer-item", "Composer item") }],
    ["addNewWorkspaceItem", { since: SURFACES_0_16, check: (r, c) => r.componentItem(c, "New workspace item", "new-workspace-item", "New workspace item") }],
    [
      "addSidebarView",
      {
        since: SURFACES_0_16,
        check: (r, c) => {
          const id = r.id(c.id, "sidebar view id");
          if (!id) return;
          r.unique("sidebar-view", id, "Duplicate sidebar view");
          r.component(c.Component, `Sidebar view ${id}`);
          // requirePluginText, so a blank title gets the SDK's message rather than a "has no title".
          r.label(c.title, LABEL_ERROR);
        },
      },
    ],
    [
      "addWorkspaceRowBadgeItem",
      {
        since: ROW_BADGES_0_16,
        check: (r, c) => {
          const id = r.id(c.id, "workspace row badge item id");
          if (!id) return;
          r.unique("workspace-row-badge-item", id, "Duplicate workspace row badge item");
          r.label(c.title, `Workspace row badge item ${id} has no title`);
          r.icon(`Workspace row badge item ${id}`, c.icon);
          r.component(c.Component, `Workspace row badge item ${id}`);
        },
      },
    ],
    [
      "addComposerPillItem",
      {
        since: ACTIONS_0_20,
        check: (r, c) => {
          const id = r.id(c.id, "composer pill item id");
          if (!id) return;
          r.unique("composer-pill-item", id, "Duplicate composer pill item");
          r.label(c.title, `Composer pill item ${id} has no title`);
          r.component(c.Component, `Composer pill item ${id}`);
        },
      },
    ],
    ["addWorkspacePanel", { check: (r, c) => r.panel(c, c.context) }],
    ["addAgentPanel", { since: PANELS_0_13, check: (r, c) => r.panel(c, "agent") }],
    [
      "addFilePanel",
      {
        since: CONTRACT_0_13,
        check: (r, c) => {
          const id = r.id(c.id, "file panel id");
          if (!id) return;
          const recorded = r.unique("file-panel", id, "Duplicate file panel");
          r.label(c.title, `File panel ${id} has no title`);
          r.icon(`File panel ${id}`, c.icon);
          if (!r.fileSelector(id, c.files, recorded)) return;
          if (!isFunction(c.Component)) r.fail(`File panel ${id} is not a component`);
          if (r.at(ACTIONS_0_20)) r.minWidth(c.minWidth, `File panel ${id}`);
        },
      },
    ],
    [
      "addAction",
      {
        since: ACTIONS_0_20,
        check: (r, c) => {
          const id = r.bareId(c.id, "action id");
          if (!id) return;
          // A skipped action keeps its id, so a second addAction with it is still a duplicate.
          r.unique("action", id, "Duplicate action");
          r.label(c.title, `Action ${id} has no title`);
          if (!ACTION_CONTEXTS.includes(c.context as string)) {
            if (r.skips && typeof c.context === "string") {
              r.skippedActions.add(id);
              r.skip(`Skipping action ${id}: unsupported context "${c.context}"`);
              return;
            }
            r.fail(`Action ${id} has invalid context`);
          }
          if (c.run !== undefined && !isFunction(c.run)) r.fail(`Action ${id} run must be a function`);
          if (c.icon !== undefined) r.icon(`Action ${id}`, c.icon);
        },
      },
    ],
    [
      "addKeybinding",
      {
        since: ACTIONS_0_20,
        check: (r, c) => {
          const resolved = r.knownAction(c.action);
          if (resolved && "skipped" in resolved) {
            r.skip(`Skipping keybinding for skipped action "${resolved.skipped}"`);
            return;
          }
          const action = resolved?.action ?? null;
          const id = c.id === undefined ? action : r.bareId(c.id, "keybinding id");
          if (id === null) return;
          const duplicate = r.taken("keybinding", id);
          if (duplicate) {
            r.fail(c.id === undefined ? `Keybinding for ${id} needs its own id: the action's first keybinding already uses "${id}"` : `Duplicate keybinding: ${id}`);
          }
          if (!parsesAsChord(text(c.combo))) r.fail(`Invalid combo for keybinding ${id}: ${String(c.combo)}`);
          const when = c.when;
          if (when === undefined) return;
          if (typeof when !== "object" || when === null || (r.skips && Array.isArray(when))) {
            r.fail(`Keybinding ${id}: when supports only scope`);
            return;
          }
          const unknown = Object.keys(when).filter((key) => key !== "scope");
          if (unknown.length && r.skips) {
            r.skip(`Skipping keybinding ${id}: unsupported when predicate keys (${unknown.join(", ")})`, "keybinding", id, !duplicate);
            return;
          }
          if (unknown.length) {
            r.fail(`Keybinding ${id}: when supports only scope`);
            return;
          }
          const scope = (when as { scope?: unknown }).scope;
          if (scope !== undefined) r.bareId(scope, `keybinding ${id} scope`);
        },
      },
    ],
    [
      "addCommandCenterItem",
      {
        check: (r, c) => {
          const id = r.id(c.id, "Command Center item id");
          if (!id) return;
          const recorded = r.unique("command-center", id, "Duplicate Command Center item");
          // The key's presence picks the branch, even `action: undefined`; so do the fields an action item refuses.
          if (r.at(ACTIONS_0_20) && "action" in c) {
            const resolved = r.knownAction(c.action);
            if (["onSelect", "title", "icon", "context"].some((field) => field in c)) {
              r.fail(`Command Center item ${id} runs an action, so it takes its title, icon and context from the action and has no onSelect`);
            } else if (resolved && "skipped" in resolved) {
              r.skip(`Skipping Command Center item ${id} for skipped action "${resolved.skipped}"`, "command-center", id, recorded);
            }
            return;
          }
          r.label(c.title, `Command Center item ${id} has no title`);
          r.icon(`Command Center item ${id}`, c.icon);
          if (!ACTION_CONTEXTS.includes(c.context as string)) {
            if (r.skips && typeof c.context === "string") {
              r.skip(`Skipping Command Center item ${id}: unsupported context "${c.context}"`, "command-center", id, recorded);
              return;
            }
            r.fail(`Command Center item ${id} has invalid context`);
          }
          if (!isFunction(c.onSelect)) r.fail(`Command Center item ${id} has no callback`);
        },
      },
    ],
    [
      "addSlashCommand",
      {
        check: (r, c) => {
          const name = r.id(c.name, "client slash command name");
          if (!name) return;
          const recorded = r.unique("slash-command", name, "Duplicate client slash command");
          r.label(c.description, `Client slash command ${name} has no description`);
          if (c.context !== "workspace" && c.context !== "agent") {
            if (r.skips && typeof c.context === "string") {
              r.skip(`Skipping client slash command ${name}: unsupported context "${c.context}"`, "slash-command", name, recorded);
              return;
            }
            r.fail(`Client slash command ${name} has invalid context`);
          }
          if (!isFunction(c.onSubmit)) r.fail(`Client slash command ${name} has no callback`);
          if (typeof c.argumentHint !== "string" && !(r.modern && r.isMessage(c.argumentHint))) {
            r.fail(r.modern ? LABEL_ERROR : `Client slash command ${name} has no argumentHint string`);
          }
        },
      },
    ],
    [
      "addAttachmentSource",
      {
        check: (r, c) => {
          const id = r.id(c.id, "attachment source id");
          if (!id) return;
          r.unique("attachment-source", id, "Duplicate attachment source");
          r.label(c.title, `Attachment source ${id} has no title`);
          r.icon(`Attachment source ${id}`, c.icon, true);
          r.label(c.pickerTitle, `Attachment source ${id} has no picker title`);
          r.label(c.searchPlaceholder, `Attachment source ${id} has no search placeholder`);
          if (!text((c.search as { name?: unknown } | undefined)?.name)) r.fail(`Attachment source ${id} has no search RPC`);
        },
      },
    ],
    [
      "addTheme",
      {
        check: (r, c) => {
          const id = r.id(c.id, "theme id");
          if (!id) return;
          r.theme(id, c, r.unique("theme", id, "Duplicate theme"));
        },
      },
    ],
    ["addChatFooterItem", { since: CHAT_FOOTER_0_20_3, check: (r, c) => r.componentItem(c, "chat footer item", "chat-footer-item", "Chat footer item") }],
    [
      "addTimelineTransformer",
      {
        check: (r, c) => {
          const id = r.id(c.id, "timeline transformer id");
          if (!id) return;
          const recorded = r.unique("timeline-transformer", id, "Duplicate timeline transformer");
          const itemType = (c.query as { itemType?: unknown } | undefined)?.itemType;
          const itemTypes = r.modern ? [...TIMELINE_ITEM_TYPES, "notification"] : TIMELINE_ITEM_TYPES;
          if (typeof itemType !== "string") r.fail(`Timeline transformer ${id} has no item type`);
          else if (!itemTypes.includes(itemType)) {
            if (r.skips) {
              r.skip(`Skipping timeline transformer ${id}: unsupported item type "${itemType}"`, "timeline-transformer", id, recorded);
              return;
            }
            r.fail(`Timeline transformer ${id} has invalid item type: ${itemType}`);
          }
          if (!isFunction(c.transform)) r.fail(`Timeline transformer ${id} has no transform`);
          if (c.id !== id) r.fail(`Invalid timeline transformer id: ${String(c.id)}`);
        },
      },
    ],
    [
      "addTimelineRenderer",
      {
        check: (r, c) => {
          const kind = r.id(c.kind, "timeline renderer kind");
          if (!kind) return;
          const version = c.version;
          if (!Number.isInteger(version) || (version as number) < 1) r.fail(`Timeline renderer ${kind} has invalid version`);
          const id = `${kind}/${String(version)}`;
          r.unique("timeline-renderer", id, "Duplicate timeline renderer");
          if (typeof (c.schema as { safeParse?: unknown } | undefined)?.safeParse !== "function") r.fail(`Timeline renderer ${id} has no schema`);
          if (!isFunction(c.Component)) r.fail(`Timeline renderer ${id} is not a component`);
        },
      },
    ],
    [
      "onNotificationOpen",
      {
        since: NOTIFICATION_OPEN_0_18,
        check: (r, _c, args) => {
          if (!isFunction(args[0])) r.fail("onNotificationOpen takes a callback function");
        },
      },
    ],
    ["addComposerPill", { check: () => {}, handle: true }],
    ["addHeaderButton", { check: () => {}, handle: true }],
  ]);

  /** addScreen, and the legacy addSurface(id, Component), which the app turns into a screen titled by its id. */
  private screen(screen: Contribution): void {
    const id = this.id(screen.id, "screen id");
    if (!id) return;
    this.unique("screen", id, "Duplicate screen");
    this.surfaces.add(id);
    const title = screen.title;
    if (typeof title !== "function" && !(typeof title === "string" ? title.trim() : this.modern && this.isMessage(title))) this.fail(`Screen ${id} needs a title: a non-empty string or a function of params`);
    this.component(screen.Component, `Screen ${id}`);
  }

  /** Checks one `client.<method>(...)` call. */
  register(method: string, args: unknown[]): void {
    const c = (args[0] && typeof args[0] === "object" ? args[0] : {}) as Contribution;
    const entry = ClientRules.members.get(method);
    if (entry && "check" in entry) entry.check(this, c, args);
    else this.fail(`client.${method} is not part of the app's plugin client context (calling it throws)`);
  }

  /**
   * The contribution threw. When it used a member this app version lacks, that is the cause the app would hit too,
   * so it is a contract error rather than a possible stub limit. Returns whether it was.
   */
  threw(error: unknown): boolean {
    const name = [...this.absentRead].find((read) => usesMissing(error, read));
    if (!name) return false;
    const since = ClientRules.members.get(name)?.since?.replace(/-.*/, "");
    const message = (error as Error).message;
    if (since) this.fail(`Paseo ${this.paseoVersion} has no client.${name} (added in ${since}), and the contribution threw: ${message}. Guard the call with typeof, or require a newer Paseo`);
    else this.fail(`client.${name} is not part of the app's plugin client context, and the contribution threw: ${message}`);
    return true;
  }

  /** After setup: the contribution must return a cleanup, and legacy sidebar items need their surface. */
  finish(cleanup: unknown): void {
    if (typeof cleanup !== "function") this.fail("Plugin contribution must return a cleanup function");
    for (const item of this.legacySidebarSurfaces) {
      if (!this.surfaces.has(item.surface)) this.fail(`Sidebar item ${item.id} references missing surface ${item.surface}`);
    }
  }
}
