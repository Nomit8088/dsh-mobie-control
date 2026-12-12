import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import {
  BOT_SKILL_DEFAULT_MAX_PER_ACCOUNT,
  BOT_SKILL_MAX_CONTENT_BYTES,
  BOT_SKILL_MAX_DESCRIPTION,
  botSkillDescriptionPreview,
  BOT_SKILL_MAX_NAME,
  BotError,
  isBotSkillContent,
  isSkillResourceId,
  isBotSkillDescription,
  isBotSkillName,
  isBotSkillRequiredConnectors,
  isBotSkillSlug,
  isBotSkillTags,
  type BotAccountPermissions,
  type BotSkillDetail,
  type BotSkillSource,
  type BotSkillSummary,
  type BotSkillUpsertArgs,
} from "@dsh-mobile/protocol";
import type { BotManagedSkills } from "./managed-skills.ts";
import type { BotSkillStore, StoredAccountSkill } from "./skill-store.ts";

const ALLOWED_FRONTMATTER_KEYS = new Set([
  "slug",
  "name",
  "description",
  "tags",
  "requiredConnectors",
  "version",
]);

const VERSION_RE = /^[A-Za-z0-9._+-]{1,32}$/;
const YAML_TAG_RE = /(?:^|\s)!![a-zA-Z0-9_:/-]+/;
const DISALLOWED_SCRIPT_RE =
  /<\s*script\b|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|on(?:load|error|click)\s*=/i;
const SHEBANG_RE = /^#!\s*\/(?:usr\/bin\/env|bin\/|usr\/bin\/)/m;
const HOST_ABS_PATH_RE = /(?:^\/|[A-Za-z]:\\|\\\\)/;

export interface ParsedSkillDocument {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly requiredConnectors: readonly string[];
  readonly version?: string;
  readonly body: string;
  readonly rawContent: string;
}

export interface PublicSkillRecord {
  readonly skillId: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly requiredConnectors: readonly string[];
  readonly version?: string;
  readonly content: string;
  readonly updatedAt: number;
}

/**
 * Reserved Phase 2 extension point for filtering read-only Skill visibility
 * based on account permissions, node-configured connectors, and future enterprise/vault connectors.
 */
export interface BotSkillPermissionContext {
  readonly accountId: string;
  readonly botId: string;
  readonly permissions: BotAccountPermissions;
  readonly configuredConnectors?: ReadonlySet<string>;
  readonly isConnectorAuthorized?: (connectorId: string) => boolean;
  /** Shared groups can use node public skills backed only by public web tools. */
  readonly publicOnly?: boolean;
  readonly managedSkillSpaceId?: string;
  readonly managedAccess?: () => boolean;
  readonly managedConnector?: (id: string) => boolean;
  /** The connection negotiated `bot/v1/managed-skills-dispatch`: the managed list also shows read-only dispatch rows. */
  readonly managedDispatch?: boolean;
}

/**
 * Reserved Phase 2 extension point for resolving logical path placeholders
 * (e.g. `{{VAULT_ROOT}}`) to safe logical URIs. Absolute host paths are always rejected.
 */
export type BotSkillPlaceholderResolver = (context: {
  readonly accountId: string;
  readonly botId: string;
}) => Readonly<Record<string, string>>;

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseYamlInlineArray(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
    throw new BotError("skill/invalid", "invalid inline YAML list in skill frontmatter");
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(",").map(item => unquoteYamlScalar(item)).filter(Boolean);
}

function parseControlledFrontmatter(rawYaml: string): Record<string, string | string[]> {
  if (YAML_TAG_RE.test(rawYaml)) {
    throw new BotError("skill/invalid", "YAML tags are forbidden in skill frontmatter");
  }
  const result: Record<string, string | string[]> = {};
  const lines = rawYaml.replace(/\r\n?/g, "\n").split("\n");
  let currentListKey: string | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (currentListKey && /^\s*-\s+/.test(rawLine)) {
      const val = unquoteYamlScalar(rawLine.replace(/^\s*-\s+/, ""));
      if (!val) throw new BotError("skill/invalid", `empty list item for "${currentListKey}"`);
      (result[currentListKey] as string[]).push(val);
      continue;
    }
    currentListKey = null;

    const colonIdx = rawLine.indexOf(":");
    if (colonIdx <= 0) {
      throw new BotError("skill/invalid", "malformed YAML frontmatter line");
    }
    const key = rawLine.slice(0, colonIdx).trim();
    if (!ALLOWED_FRONTMATTER_KEYS.has(key)) {
      throw new BotError("skill/invalid", `unsupported frontmatter field: "${key}"`);
    }
    if (Object.hasOwn(result, key)) {
      throw new BotError("skill/invalid", `duplicate frontmatter field: "${key}"`);
    }
    const rest = rawLine.slice(colonIdx + 1).trim();
    if (key === "tags" || key === "requiredConnectors") {
      if (rest === "") {
        result[key] = [];
        currentListKey = key;
      } else {
        result[key] = parseYamlInlineArray(rest);
      }
    } else {
      if (rest.startsWith("|") || rest.startsWith(">") || rest.startsWith("&") || rest.startsWith("*")) {
        throw new BotError("skill/invalid", `disallowed YAML syntax for "${key}"`);
      }
      result[key] = unquoteYamlScalar(rest);
    }
  }

  return result;
}

function slugifyFallback(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 64);
  return isBotSkillSlug(cleaned) ? cleaned : "";
}

function stripFencedCodeBlocks(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/g, "");
}

/**
 * Parses and strictly validates a declarative read-only Markdown Skill with optional
 * controlled YAML frontmatter. Enforces 16 KiB UTF-8 cap, whitelisted frontmatter keys,
 * and rejects active script/shebang smuggling.
 */
export function parseSkillMarkdown(
  rawContent: string,
  overrides: {
    readonly slug?: string;
    readonly name?: string;
    readonly description?: string;
    readonly tags?: readonly string[];
    readonly requiredConnectors?: readonly string[];
    readonly version?: string;
    readonly fallbackSlug?: string;
  } = {},
): ParsedSkillDocument {
  if (typeof rawContent !== "string" || !isBotSkillContent(rawContent)) {
    throw new BotError(
      "skill/invalid",
      `skill content must be non-empty UTF-8 Markdown <= ${BOT_SKILL_MAX_CONTENT_BYTES} bytes`,
    );
  }
  const normalized = rawContent.replace(/\r\n?/g, "\n");
  let frontmatter: Record<string, string | string[]> = {};
  let body = normalized;

  if (normalized.startsWith("---\n")) {
    const closeIdx = normalized.indexOf("\n---", 4);
    if (closeIdx === -1) {
      throw new BotError("skill/invalid", "unterminated YAML frontmatter in skill");
    }
    const fmRaw = normalized.slice(4, closeIdx);
    const afterClose = normalized.slice(closeIdx + 4);
    if (afterClose.length > 0 && !afterClose.startsWith("\n")) {
      throw new BotError("skill/invalid", "malformed YAML frontmatter closing delimiter");
    }
    frontmatter = parseControlledFrontmatter(fmRaw);
    body = afterClose.replace(/^\n+/, "");
  }

  if (body.trim().length === 0) {
    throw new BotError("skill/invalid", "skill Markdown body cannot be empty");
  }
  if (DISALLOWED_SCRIPT_RE.test(normalized)) {
    throw new BotError("skill/invalid", "active HTML/script syntax is forbidden in read-only skills");
  }
  const outsideCode = stripFencedCodeBlocks(body);
  if (SHEBANG_RE.test(outsideCode)) {
    throw new BotError("skill/invalid", "executable script shebang is forbidden in read-only skills");
  }

  const fmSlug = typeof frontmatter.slug === "string" ? frontmatter.slug : undefined;
  const fmName = typeof frontmatter.name === "string" ? frontmatter.name : undefined;
  const fmDesc = typeof frontmatter.description === "string" ? frontmatter.description : undefined;
  const fmTags = Array.isArray(frontmatter.tags) ? frontmatter.tags : undefined;
  const fmConn = Array.isArray(frontmatter.requiredConnectors) ? frontmatter.requiredConnectors : undefined;
  const fmVersion = typeof frontmatter.version === "string" ? frontmatter.version : undefined;

  const firstHeading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  const slugCandidate = (overrides.slug ?? fmSlug ?? overrides.fallbackSlug ?? slugifyFallback(overrides.name ?? fmName ?? firstHeading ?? "")).trim();
  if (!isBotSkillSlug(slugCandidate)) {
    throw new BotError("skill/invalid", "skill requires a valid lowercase slug (e.g. daily-brief)");
  }

  const rawName = (overrides.name ?? fmName ?? firstHeading ?? slugCandidate).trim();
  const name = [...rawName].length > BOT_SKILL_MAX_NAME ? [...rawName].slice(0, BOT_SKILL_MAX_NAME).join("") : rawName;
  if (!isBotSkillName(name)) {
    throw new BotError("skill/invalid", "skill name is invalid");
  }

  const rawDesc = (overrides.description ?? fmDesc ?? "").trim().replace(/\s+/g, " ");
  const description =
    [...rawDesc].length > BOT_SKILL_MAX_DESCRIPTION
      ? [...rawDesc].slice(0, BOT_SKILL_MAX_DESCRIPTION).join("")
      : rawDesc;
  if (!isBotSkillDescription(description)) {
    throw new BotError("skill/invalid", "skill description is invalid");
  }

  const tags = overrides.tags ?? fmTags ?? [];
  if (!isBotSkillTags(tags)) {
    throw new BotError("skill/invalid", "skill tags are invalid");
  }

  const requiredConnectors = overrides.requiredConnectors ?? fmConn ?? [];
  if (!isBotSkillRequiredConnectors(requiredConnectors)) {
    throw new BotError("skill/invalid", "skill requiredConnectors are invalid");
  }

  const version = overrides.version ?? fmVersion;
  if (version !== undefined && !VERSION_RE.test(version)) {
    throw new BotError("skill/invalid", "skill version is invalid");
  }

  return {
    slug: slugCandidate,
    name,
    description,
    tags: [...tags],
    requiredConnectors: [...requiredConnectors],
    ...(version ? { version } : {}),
    body: body.trim(),
    rawContent: normalized,
  };
}

const DEFAULT_LOGICAL_PLACEHOLDERS: Readonly<Record<string, string>> = {
  VAULT_ROOT: "vault:/",
  SANDBOX_ROOT: "sandbox:/",
  WORKSPACE_ROOT: "workspace:/",
};

/**
 * Resolves logical path placeholders such as `{{VAULT_ROOT}}` into safe logical URIs.
 * Never resolves to or leaks host filesystem absolute paths.
 */
export function resolveSkillPlaceholders(
  content: string,
  extraPlaceholders?: Readonly<Record<string, string>>,
): string {
  const merged: Record<string, string> = { ...DEFAULT_LOGICAL_PLACEHOLDERS };
  if (extraPlaceholders) {
    for (const [key, value] of Object.entries(extraPlaceholders)) {
      if (!/^[A-Z][A-Z0-9_]{1,31}$/.test(key)) continue;
      if (typeof value !== "string" || value.trim().length === 0) continue;
      const trimmed = value.trim();
      // Hard invariant: never substitute a host absolute path!
      if (HOST_ABS_PATH_RE.test(trimmed)) continue;
      merged[key] = trimmed;
    }
  }
  return content.replace(/\{\{([A-Z][A-Z0-9_]{1,31})\}\}/g, (full, key: string) =>
    Object.hasOwn(merged, key) ? merged[key]! : full,
  );
}

/**
 * Checks whether an account/bot is authorized to see and read a Skill based on
 * `requiredConnectors`. Unauthorized accounts cannot even see restricted public skills
 * in their catalog or list responses.
 */
export function isSkillAuthorizedForScope(
  requiredConnectors: readonly string[],
  ctx: BotSkillPermissionContext,
): boolean {
  if (ctx.publicOnly) {
    return requiredConnectors.every(req => ctx.permissions.search && (req === "search" || req === "web"));
  }
  for (const req of requiredConnectors) {
    if (req === "search" || req === "web") {
      if (!ctx.permissions.search) return false;
      continue;
    }
    if (req === "browser") {
      if (!ctx.permissions.browser) return false;
      continue;
    }
    if (req === "schedules") {
      if (!ctx.permissions.schedules) return false;
      continue;
    }
    if (req === "computer") {
      if (ctx.permissions.computer !== true) return false;
      continue;
    }
    if (req === "dsh") {
      if (ctx.permissions.dshDispatch !== true || ctx.isConnectorAuthorized?.(req) !== true) return false;
      continue;
    }
    if (!ctx.permissions.connectors) return false;
    if (req === "cteam" && ctx.permissions.enterpriseConnectors !== true) return false;
    if (ctx.isConnectorAuthorized) {
      if (!ctx.isConnectorAuthorized(req)) return false;
      continue;
    }
    if (req === "gitlab" || req === "cteam" || req === "obsidian") return false;
    if (ctx.configuredConnectors && ctx.configuredConnectors.size > 0) {
      // Built-in standard connector IDs check node configuration when known.
      if (
        (req === "google" || req === "github" || req === "feishu" || req === "wecom" || req === "mail" || req === "qq" || req === "mcp") &&
        !ctx.configuredConnectors.has(req)
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Safely scans a read-only node public Skills directory (`.md` files only, max depth 2).
 * Rejects symlinks or paths escaping `publicDir` and never exposes host paths.
 */
export function loadPublicSkillsFromDir(publicDir: string): PublicSkillRecord[] {
  let rootReal: string;
  try {
    rootReal = realpathSync(publicDir);
  } catch {
    return [];
  }

  const out: PublicSkillRecord[] = [];
  const seenSlugs = new Set<string>();

  const scan = (dir: string, depth: number) => {
    if (depth > 2) return;
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.startsWith(".")) continue;
      const fullPath = join(dir, entry);
      let st;
      try {
        st = lstatSync(fullPath);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        scan(fullPath, depth + 1);
        continue;
      }
      if (!st.isFile() || extname(entry).toLowerCase() !== ".md") continue;
      if (st.size <= 0 || st.size > BOT_SKILL_MAX_CONTENT_BYTES) continue;

      let fileReal: string;
      try {
        fileReal = realpathSync(fullPath);
      } catch {
        continue;
      }
      const rel = relative(rootReal, fileReal);
      if (rel.startsWith("..") || rel.includes(`..${sep}`) || resolve(rootReal, rel) !== fileReal) {
        continue;
      }

      try {
        const raw = readFileSync(fileReal, "utf8");
        const stem = basename(entry, extname(entry));
        const parsed = parseSkillMarkdown(raw, { fallbackSlug: slugifyFallback(stem) });
        if (seenSlugs.has(parsed.slug)) continue;
        seenSlugs.add(parsed.slug);
        out.push({
          skillId: `public:${parsed.slug}`,
          slug: parsed.slug,
          name: parsed.name,
          description: parsed.description,
          tags: parsed.tags,
          requiredConnectors: parsed.requiredConnectors,
          ...(parsed.version ? { version: parsed.version } : {}),
          content: parsed.body,
          updatedAt: Math.floor(st.mtimeMs),
        });
      } catch {
        // Ignore invalid public skill files gracefully without crashing node startup
      }
    }
  };

  scan(rootReal, 0);
  return out;
}

export interface BotSkillManagerOptions {
  readonly store: BotSkillStore;
  readonly managed?: BotManagedSkills;
  readonly publicDir?: string;
  readonly maxPrivatePerAccount?: number;
  readonly placeholderResolver?: BotSkillPlaceholderResolver;
  readonly now?: () => number;
}

/**
 * Coordinates two-layer read-only Skills (node public directory + per-account SQLite private skills),
 * private-over-public precedence by `slug`, per-Bot `disabledSkillIds`, permission filtering,
 * and on-demand body loading with safe logical path placeholders.
 */
export class BotSkillManager {
  readonly #store: BotSkillStore;
  readonly managed?: BotManagedSkills;
  readonly #publicDir?: string;
  readonly #maxPrivatePerAccount: number;
  readonly #placeholderResolver?: BotSkillPlaceholderResolver;
  readonly #now: () => number;

  constructor(options: BotSkillManagerOptions) {
    this.#store = options.store;
    this.managed = options.managed;
    this.#publicDir = options.publicDir;
    this.#maxPrivatePerAccount = options.maxPrivatePerAccount ?? BOT_SKILL_DEFAULT_MAX_PER_ACCOUNT;
    this.#placeholderResolver = options.placeholderResolver;
    this.#now = options.now ?? (() => Date.now());
  }

  get maxPrivatePerAccount(): number {
    return this.#maxPrivatePerAccount;
  }

  private loadPublicSkills(): readonly PublicSkillRecord[] {
    return this.#publicDir ? loadPublicSkillsFromDir(this.#publicDir) : [];
  }

  private toSummary(
    rec: PublicSkillRecord | StoredAccountSkill,
    source: BotSkillSource,
    disabledSet: ReadonlySet<string>,
    overriddenByPrivate?: boolean,
  ): BotSkillSummary {
    return {
      skillId: rec.skillId,
      slug: rec.slug,
      source,
      name: rec.name,
      description: rec.description,
      tags: [...rec.tags],
      requiredConnectors: [...rec.requiredConnectors],
      ...(rec.version ? { version: rec.version } : {}),
      editable: source === "manual",
      ...(overriddenByPrivate !== undefined ? { overriddenByPrivate } : {}),
      disabledForBot: disabledSet.has(rec.slug) || disabledSet.has(rec.skillId),
      revision: "revision" in rec ? rec.revision : 1,
      updatedAt: rec.updatedAt,
    };
  }

  private privateVisible(skill: StoredAccountSkill, ctx: BotSkillPermissionContext): boolean {
    return (skill.source !== "obsidian" || isSkillAuthorizedForScope(["obsidian"], ctx)) &&
      (!skill.requiredConnectors.includes("cteam") || isSkillAuthorizedForScope(["cteam"], ctx));
  }

  getContextCounts(ctx: BotSkillPermissionContext): { readonly publicCount: number; readonly privateCount: number } {
    const publicSkills = this.loadPublicSkills().filter(s => isSkillAuthorizedForScope(s.requiredConnectors, ctx));
    const privateSkills = this.#store.listByAccount(ctx.accountId).filter(s => this.privateVisible(s, ctx));
    return {
      publicCount: publicSkills.length,
      privateCount: privateSkills.length,
    };
  }

  /**
   * Lists effective visible skills for the App management screen.
   * When a private skill overrides a public skill with the same slug, the effective private
   * entry is returned (and if `includePublic` is true, non-overridden authorized public skills follow).
   */
  listForBot(
    ctx: BotSkillPermissionContext,
    disabledSkillIds: readonly string[],
    options: { readonly includePublic?: boolean } = {},
  ): { readonly skills: BotSkillSummary[]; readonly maxPrivateSkills: number } {
    const disabledSet = new Set(disabledSkillIds);
    const includePublic = options.includePublic !== false;
    const privates = this.#store.listByAccount(ctx.accountId).filter(s => this.privateVisible(s, ctx));
    const privateSlugs = new Set(privates.map(s => s.slug));
    const result: BotSkillSummary[] = [];

    for (const priv of privates) {
      result.push(this.toSummary(priv, priv.source, disabledSet));
    }

    if (includePublic) {
      for (const pub of this.loadPublicSkills()) {
        if (!isSkillAuthorizedForScope(pub.requiredConnectors, ctx)) continue;
        if (privateSlugs.has(pub.slug)) {
          // Private skill takes precedence over public skill of same slug; expose shadowed flag only if needed?
          // Keep slug unique in list by marking private entry, skip shadowed duplicate to avoid confusion.
          continue;
        }
        result.push(this.toSummary(pub, "public", disabledSet));
      }
    }

    return { skills: result, maxPrivateSkills: this.#maxPrivatePerAccount };
  }

  /**
   * Returns the lightweight catalog index (`slug`, `name`, `description`) injected into Layer 6
   * of the System Prompt. Excludes disabled skills and unauthorized skills; never includes body text.
   */
  getPromptCatalog(
    ctx: BotSkillPermissionContext,
    disabledSkillIds: readonly string[],
  ): ReadonlyArray<{ readonly slug: string; readonly name: string; readonly description: string }> {
    const disabledSet = new Set(disabledSkillIds);
    const out: Array<{ slug: string; name: string; description: string }> = [];
    const managed = ctx.managedSkillSpaceId && !ctx.publicOnly ? this.managed?.catalog(ctx) : undefined;
    const seenSlugs = new Set(managed?.reserved);
    for (const { manifest: { slug, name, description } } of managed?.active.values() ?? []) {
      // Manifests allow 1024 characters; the catalog keeps the Bot display limit.
      out.push({ slug, name, description: botSkillDescriptionPreview(description) });
    }

    if (!ctx.publicOnly) {
      for (const priv of this.#store.listByAccount(ctx.accountId)) {
        if (seenSlugs.has(priv.slug) || disabledSet.has(priv.slug) || disabledSet.has(priv.skillId)) continue;
        if (!this.privateVisible(priv, ctx) || !isSkillAuthorizedForScope(priv.requiredConnectors, ctx)) continue;
        seenSlugs.add(priv.slug);
        out.push({ slug: priv.slug, name: priv.name, description: priv.description });
      }
    }

    for (const pub of this.loadPublicSkills()) {
      if (seenSlugs.has(pub.slug)) continue;
      if (disabledSet.has(pub.slug) || disabledSet.has(pub.skillId)) continue;
      if (!isSkillAuthorizedForScope(pub.requiredConnectors, ctx)) continue;
      seenSlugs.add(pub.slug);
      out.push({ slug: pub.slug, name: pub.name, description: pub.description });
    }

    return out;
  }

  /**
   * Fetches full detail for App viewer/editor (private takes precedence over public unless `source` specifies).
   */
  getSkill(
    ctx: BotSkillPermissionContext,
    disabledSkillIds: readonly string[],
    slug: string,
    source?: BotSkillSource,
  ): BotSkillDetail {
    const disabledSet = new Set(disabledSkillIds);
    const priv = source === "public" ? null : this.#store.getBySlug(ctx.accountId, slug);
    if (priv && (!source || priv.source === source) && this.privateVisible(priv, ctx)) {
      return {
        ...this.toSummary(priv, priv.source, disabledSet),
        content: priv.content,
      };
    }

    if (source !== "manual" && source !== "obsidian") {
      const pub = this.loadPublicSkills().find(s => s.slug === slug);
      if (pub && isSkillAuthorizedForScope(pub.requiredConnectors, ctx)) {
        const overridden = priv !== null && this.privateVisible(priv, ctx);
        return {
          ...this.toSummary(pub, "public", disabledSet, overridden ? true : undefined),
          content: pub.content,
        };
      }
    }

    throw new BotError("skill/not-found", `skill "${slug}" not found`);
  }

  /**
   * On-demand read for the model tool `bot_skill_read({ slug })`.
   * Applies authorization, private-over-public precedence, per-Bot disabled check,
   * and safe logical path placeholder resolution.
   */
  readForTool(
    ctx: BotSkillPermissionContext,
    disabledSkillIds: readonly string[],
    slug: string,
  ): {
    readonly slug: string;
    readonly name: string;
    readonly description: string;
    readonly source: BotSkillSource | "managed";
    readonly content: string;
  } {
    const disabledSet = new Set(disabledSkillIds);
    const placeholders = ctx.publicOnly ? undefined : this.#placeholderResolver?.({
      accountId: ctx.accountId,
      botId: ctx.botId,
    });

    if (!ctx.publicOnly && ctx.managedSkillSpaceId && this.managed) {
      const { active, reserved } = this.managed.catalog(ctx);
      const byId = isSkillResourceId(slug, "skill");
      const item = byId ? [...active.values()].find(s => s.skillId === slug) : active.get(slug);
      if (item) {
        const { slug, name, description } = item.manifest;
        return { slug, name, description, source: "managed", content: resolveSkillPlaceholders(item.content) };
      }
      if (byId || reserved.has(slug)) throw new BotError("skill/not-found");
    }
    if (disabledSet.has(slug)) throw new BotError("skill/not-found", `skill "${slug}" is disabled for this Bot`);
    const priv = ctx.publicOnly ? null : this.#store.getBySlug(ctx.accountId, slug);
    if (priv && this.privateVisible(priv, ctx)) {
      if (disabledSet.has(priv.skillId)) {
        throw new BotError("skill/not-found", `skill "${slug}" is disabled for this Bot`);
      }
      if (!isSkillAuthorizedForScope(priv.requiredConnectors, ctx)) {
        throw new BotError("permission/denied", `skill "${slug}" requires unauthorized connectors`);
      }
      const parsed = parseSkillMarkdown(priv.content, {
        slug: priv.slug,
        name: priv.name,
        description: priv.description,
        tags: priv.tags,
        requiredConnectors: priv.requiredConnectors,
        version: priv.version,
      });
      return {
        slug: priv.slug,
        name: priv.name,
        description: priv.description,
        source: priv.source,
        content: resolveSkillPlaceholders(parsed.body, placeholders),
      };
    }

    const pub = this.loadPublicSkills().find(s => s.slug === slug);
    if (pub && isSkillAuthorizedForScope(pub.requiredConnectors, ctx)) {
      if (disabledSet.has(pub.skillId)) {
        throw new BotError("skill/not-found", `skill "${slug}" is disabled for this Bot`);
      }
      return {
        slug: pub.slug,
        name: pub.name,
        description: pub.description,
        source: "public",
        content: resolveSkillPlaceholders(pub.content, placeholders),
      };
    }

    throw new BotError("skill/not-found", `skill "${slug}" not found`);
  }

  upsertPrivateSkill(
    ctx: BotSkillPermissionContext,
    disabledSkillIds: readonly string[],
    args: BotSkillUpsertArgs,
  ): { readonly skill: BotSkillDetail; readonly created: boolean } {
    const parsed = parseSkillMarkdown(args.content, {
      slug: args.slug,
      name: args.name,
      description: args.description,
      tags: args.tags,
      requiredConnectors: args.requiredConnectors,
      version: args.version,
    });

    const existing = this.#store.getBySlug(ctx.accountId, parsed.slug);
    if (existing && existing.source === "obsidian") {
      throw new BotError("skill/invalid", "Obsidian-synced skills are read-only in Cetus; edit them in your Vault");
    }

    const res = this.#store.upsert(
      ctx.accountId,
      {
        slug: parsed.slug,
        source: "manual",
        name: parsed.name,
        description: parsed.description,
        tags: parsed.tags,
        requiredConnectors: parsed.requiredConnectors,
        version: parsed.version,
        content: parsed.rawContent,
        expectedRevision: args.expectedRevision,
      },
      this.#maxPrivatePerAccount,
      this.#now(),
    );

    const disabledSet = new Set(disabledSkillIds);
    return {
      skill: {
        ...this.toSummary(res.skill, res.skill.source, disabledSet),
        content: res.skill.content,
      },
      created: res.created,
    };
  }

  deletePrivateSkill(accountId: string, slug: string): boolean {
    const existing = this.#store.getBySlug(accountId, slug);
    if (!existing) return false;
    if (existing.source === "obsidian") {
      throw new BotError("skill/invalid", "Obsidian-synced skills cannot be deleted manually here");
    }
    return this.#store.deleteBySlug(accountId, slug);
  }
}
