import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { buildOpenShellPolicyYaml, normalizeCustomDomains } from "./policy.js";
import type {
  AgentPersona,
  AgentSessionBinding,
  CreatePersonaInput,
  McpAccessMode,
  McpApprovalMode,
  NetworkAccessMode,
  NetworkPreset,
  PersonaAutoApproveMode,
  PersonaMcpAccessMode,
  PersonaMcpApprovalMode,
  PersonaModelChoice,
  UpdatePersonaInput,
  UpdateWorkspaceSandboxInput,
  WorkspaceSandboxConfig,
} from "./types.js";

const VALID_PRESETS: readonly NetworkPreset[] = ["offline", "dev", "research", "custom"];
const VALID_ACCESS: readonly NetworkAccessMode[] = ["read-only", "full"];
const VALID_MCP_ACCESS: readonly McpAccessMode[] = ["none", "selected", "all"];
const VALID_PERSONA_MCP_ACCESS: readonly PersonaMcpAccessMode[] = ["inherit", "none", "selected", "all"];
const VALID_MCP_APPROVAL: readonly McpApprovalMode[] = ["ask", "auto"];
const VALID_PERSONA_MCP_APPROVAL: readonly PersonaMcpApprovalMode[] = ["inherit", "ask", "auto"];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function agentsDataRoot(): string {
  const dshHome = process.env.DSH_HOME?.trim();
  return dshHome ? join(dshHome, "agents") : join(homedir(), ".dsh", "agents");
}

export function canonicalizeWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  const expanded = trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(2)) : resolve(trimmed);
  try {
    return realpathSync(expanded);
  } catch {
    return expanded;
  }
}

export function workspaceKeyForPath(workspacePath: string): string {
  const canonical = canonicalizeWorkspacePath(workspacePath);
  return createHash("sha256").update(canonical).digest("hex").slice(0, 12);
}

/**
 * Deterministic OpenShell sandbox name for a Workspace directory (always <= 19 chars, DNS-safe).
 * Format: `os-<slug>-<hash4>` where `<slug>` is up to 11 chars of the directory basename.
 */
export function workspaceSandboxNameFor(workspacePath: string): string {
  const canonical = canonicalizeWorkspacePath(workspacePath);
  const hash4 = createHash("sha256").update(canonical).digest("hex").slice(0, 4);
  const base = basename(canonical)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 11)
    .replace(/-+$/g, "");
  const slug = base || "ws";
  return `os-${slug}-${hash4}`;
}

/** Legacy per-agent sandbox name helper (kept for backwards compatibility / cleanup). */
export function sandboxNameFor(agentId: string): string {
  const direct = `ag-${agentId}`;
  if (direct.length <= 19) return direct;
  const hash = createHash("sha256").update(agentId).digest("hex").slice(0, 4);
  const prefix = agentId.slice(0, 11).replace(/-+$/g, "") || "agent";
  return `ag-${prefix}-${hash}`;
}

export function isManagedOpenShellSandboxName(name: string | undefined | null): boolean {
  if (typeof name !== "string") return false;
  return name.startsWith("os-") || name.startsWith("ag-");
}

export function slugifyAgentName(input: string): string {
  const base = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return base || `agent-${randomUUID().slice(0, 6)}`;
}

function normalizeSlug(raw: string): string {
  const slug = raw.trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw new Error(
      `Invalid agent ID "${raw}". Use 1–32 lowercase letters, numbers, and hyphens starting with a letter or digit.`
    );
  }
  return slug;
}

function normalizePreset(value: unknown, fallback: NetworkPreset): NetworkPreset {
  return typeof value === "string" && (VALID_PRESETS as readonly string[]).includes(value)
    ? (value as NetworkPreset)
    : fallback;
}

function normalizeAccess(value: unknown, fallback: NetworkAccessMode): NetworkAccessMode {
  return typeof value === "string" && (VALID_ACCESS as readonly string[]).includes(value)
    ? (value as NetworkAccessMode)
    : fallback;
}

function normalizeMcpAccess(value: unknown, fallback: McpAccessMode): McpAccessMode {
  return typeof value === "string" && (VALID_MCP_ACCESS as readonly string[]).includes(value)
    ? (value as McpAccessMode)
    : fallback;
}

function normalizePersonaMcpAccess(value: unknown, fallback: PersonaMcpAccessMode): PersonaMcpAccessMode {
  return typeof value === "string" && (VALID_PERSONA_MCP_ACCESS as readonly string[]).includes(value)
    ? (value as PersonaMcpAccessMode)
    : fallback;
}

function normalizeMcpApproval(value: unknown, fallback: McpApprovalMode): McpApprovalMode {
  return typeof value === "string" && (VALID_MCP_APPROVAL as readonly string[]).includes(value)
    ? (value as McpApprovalMode)
    : fallback;
}

function normalizePersonaMcpApproval(value: unknown, fallback: PersonaMcpApprovalMode): PersonaMcpApprovalMode {
  return typeof value === "string" && (VALID_PERSONA_MCP_APPROVAL as readonly string[]).includes(value)
    ? (value as PersonaMcpApprovalMode)
    : fallback;
}

function normalizePersonaAutoApprove(value: unknown, fallback: PersonaAutoApproveMode): PersonaAutoApproveMode {
  if (value === "inherit") return "inherit";
  if (typeof value === "boolean") return value;
  return fallback;
}

/** Read a persona model choice; anything malformed means the DSH default model. */
export function normalizePersonaModel(value: unknown): PersonaModelChoice | null {
  if (!value || typeof value !== "object") return null;
  const provider = String((value as any).provider ?? "").trim().slice(0, 128);
  const model = String((value as any).model ?? "").trim().slice(0, 256);
  return provider && model ? { provider, model } : null;
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((v) => String(v).trim()).filter(Boolean))];
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const tmp = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await rename(tmp, filePath);
}

interface PersonasFileSchema {
  version: 2;
  personas: AgentPersona[];
}

interface LegacyAgentsFileSchema {
  version?: number;
  agents?: any[];
  personas?: any[];
}

interface WorkspacesFileSchema {
  version: 1;
  workspaces: WorkspaceSandboxConfig[];
}

interface SessionsFileSchema {
  version: 2;
  bindings: Record<string, AgentSessionBinding>;
}

interface TeamRostersFileSchema {
  version: 1;
  rosters: Record<string, { memberAgentIds: string[]; workspacePath?: string; title?: string; createdAt: string }>;
}

export function resolveEffectiveSessionPolicy(
  workspace: WorkspaceSandboxConfig,
  persona?: AgentPersona
): {
  autoApprove: boolean;
  mcpAccess: McpAccessMode;
  mcpServers: string[];
  mcpApproval: McpApprovalMode;
} {
  const autoApprove =
    persona && persona.autoApprove !== "inherit" ? Boolean(persona.autoApprove) : workspace.autoApprove;
  const mcpAccess: McpAccessMode =
    persona && persona.mcpAccess !== "inherit" ? persona.mcpAccess : workspace.mcpAccess;
  const mcpServers =
    persona && persona.mcpAccess !== "inherit" ? persona.mcpServers : workspace.mcpServers;
  const mcpApproval: McpApprovalMode =
    persona && persona.mcpApproval !== "inherit" ? persona.mcpApproval : workspace.mcpApproval;
  return { autoApprove, mcpAccess, mcpServers, mcpApproval };
}

export class AgentStore {
  readonly rootDir: string;
  readonly policiesDir: string;
  readonly syncDir: string;
  private readonly agentsFile: string;
  private readonly workspacesFile: string;
  private readonly sessionsFile: string;
  private readonly teamsFile: string;

  private personas = new Map<string, AgentPersona>();
  private workspaces = new Map<string, WorkspaceSandboxConfig>();
  private sessions = new Map<string, AgentSessionBinding>();
  private teamRosters = new Map<
    string,
    { memberAgentIds: string[]; workspacePath?: string; title?: string; createdAt: string }
  >();
  private loaded = false;

  constructor(rootDir = agentsDataRoot()) {
    this.rootDir = rootDir;
    this.policiesDir = join(rootDir, "policies");
    this.syncDir = join(rootDir, "sync");
    this.agentsFile = join(rootDir, "agents.json");
    this.workspacesFile = join(rootDir, "workspaces.json");
    this.sessionsFile = join(rootDir, "sessions.json");
    this.teamsFile = join(rootDir, "teams.json");
  }

  async init(): Promise<void> {
    if (this.loaded) return;
    await mkdir(this.policiesDir, { recursive: true });
    await mkdir(this.syncDir, { recursive: true });

    let migratedLegacyAgents = false;

    // 1. Load Personas (supports both v2 `personas` and v1 `agents` migration!)
    try {
      const raw = await readFile(this.agentsFile, "utf8");
      const parsed = JSON.parse(raw) as LegacyAgentsFileSchema;
      const entries = Array.isArray(parsed.personas)
        ? parsed.personas
        : Array.isArray(parsed.agents)
          ? parsed.agents
          : [];
      if (!Array.isArray(parsed.personas) && Array.isArray(parsed.agents)) {
        migratedLegacyAgents = true;
      }
      for (const item of entries) {
        if (item && typeof item.id === "string" && SLUG_RE.test(item.id)) {
          const now = new Date().toISOString();
          const isLegacyV1 = parsed.version !== 2 && !Array.isArray(parsed.personas);
          // In v0.4.0, `"none"` MCP access and `true` autoApprove were defaults on container-bound agents;
          // migrate `"none"` to `"inherit"` unless servers were explicitly selected or `"all"` was set.
          const rawMcp = item.mcpAccess;
          const migratedMcp: PersonaMcpAccessMode =
            isLegacyV1 && rawMcp === "none"
              ? "inherit"
              : normalizePersonaMcpAccess(rawMcp, "inherit");
          const migratedAutoApprove: PersonaAutoApproveMode =
            isLegacyV1 && item.autoApprove === true
              ? "inherit"
              : normalizePersonaAutoApprove(item.autoApprove, "inherit");
          const migratedMcpApproval: PersonaMcpApprovalMode =
            isLegacyV1 && item.mcpApproval === "ask" && migratedMcp === "inherit"
              ? "inherit"
              : normalizePersonaMcpApproval(item.mcpApproval, "inherit");

          this.personas.set(item.id, {
            id: item.id,
            name: String(item.name ?? item.id).trim().slice(0, 64) || item.id,
            description: String(item.description ?? "").trim().slice(0, 280),
            instructions: String(item.instructions ?? "").trim().slice(0, 16000),
            autoApprove: migratedAutoApprove,
            mcpAccess: migratedMcp,
            mcpServers: normalizeStringList(item.mcpServers),
            mcpApproval: migratedMcpApproval,
            model: normalizePersonaModel(item.model),
            defaultSessionId: typeof item.defaultSessionId === "string" ? item.defaultSessionId : undefined,
            defaultWorkspacePath:
              typeof item.defaultWorkspacePath === "string" && item.defaultWorkspacePath.trim()
                ? canonicalizeWorkspacePath(item.defaultWorkspacePath)
                : typeof item.hostSyncPath === "string" && item.hostSyncPath.trim()
                  ? canonicalizeWorkspacePath(item.hostSyncPath)
                  : undefined,
            createdAt: typeof item.createdAt === "string" ? item.createdAt : now,
            updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : now,
          });
        }
      }
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        throw new Error(`Failed to read ${this.agentsFile}: ${String(err)}`);
      }
    }

    // 2. Load Workspace Sandbox Configurations
    try {
      const raw = await readFile(this.workspacesFile, "utf8");
      const parsed = JSON.parse(raw) as Partial<WorkspacesFileSchema>;
      if (Array.isArray(parsed.workspaces)) {
        for (const ws of parsed.workspaces) {
          if (ws && typeof ws.workspacePath === "string" && ws.workspacePath.trim()) {
            const canonical = canonicalizeWorkspacePath(ws.workspacePath);
            const key = workspaceKeyForPath(canonical);
            const sbName = workspaceSandboxNameFor(canonical);
            const now = new Date().toISOString();
            this.workspaces.set(key, {
              key,
              workspacePath: canonical,
              workspaceId: typeof ws.workspaceId === "string" ? ws.workspaceId : undefined,
              title: String(ws.title || basename(canonical) || canonical).trim(),
              sandboxName: sbName,
              networkPreset: normalizePreset(ws.networkPreset, "dev"),
              networkAccess: normalizeAccess(ws.networkAccess, "full"),
              customDomains: normalizeCustomDomains(ws.customDomains),
              providers: normalizeStringList(ws.providers),
              autoApprove: ws.autoApprove !== false,
              mcpAccess: normalizeMcpAccess(ws.mcpAccess, "all"),
              mcpServers: normalizeStringList(ws.mcpServers),
              mcpApproval: normalizeMcpApproval(ws.mcpApproval, "ask"),
              lastSyncedAt: typeof ws.lastSyncedAt === "string" ? ws.lastSyncedAt : undefined,
              createdAt: typeof ws.createdAt === "string" ? ws.createdAt : now,
              updatedAt: typeof ws.updatedAt === "string" ? ws.updatedAt : now,
            });
          }
        }
      }
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        throw new Error(`Failed to read ${this.workspacesFile}: ${String(err)}`);
      }
    }

    // 3. Load Session Bindings
    try {
      const raw = await readFile(this.sessionsFile, "utf8");
      const parsed = JSON.parse(raw) as Partial<SessionsFileSchema>;
      if (parsed.bindings && typeof parsed.bindings === "object") {
        for (const [sessionId, binding] of Object.entries(parsed.bindings)) {
          if (binding && typeof binding === "object") {
            const wsPath =
              typeof binding.workspacePath === "string" && binding.workspacePath.trim()
                ? canonicalizeWorkspacePath(binding.workspacePath)
                : "";
            this.sessions.set(sessionId, {
              sessionId,
              workspacePath: wsPath,
              workspaceId: typeof binding.workspaceId === "string" ? binding.workspaceId : undefined,
              agentId: typeof binding.agentId === "string" && binding.agentId ? binding.agentId : undefined,
              kind:
                binding.kind === "task" || binding.kind === "schedule" || binding.kind === "team"
                  ? binding.kind
                  : "chat",
              title: typeof binding.title === "string" ? binding.title : undefined,
              createdAt: typeof binding.createdAt === "string" ? binding.createdAt : new Date().toISOString(),
            });
          }
        }
      }
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        throw new Error(`Failed to read ${this.sessionsFile}: ${String(err)}`);
      }
    }

    // 4. Load Team Rosters
    try {
      const raw = await readFile(this.teamsFile, "utf8");
      const parsed = JSON.parse(raw) as Partial<TeamRostersFileSchema>;
      if (parsed.rosters && typeof parsed.rosters === "object") {
        for (const [sessionId, roster] of Object.entries(parsed.rosters)) {
          if (roster && Array.isArray(roster.memberAgentIds)) {
            this.teamRosters.set(sessionId, roster);
          }
        }
      }
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        throw new Error(`Failed to read ${this.teamsFile}: ${String(err)}`);
      }
    }

    this.loaded = true;

    if (migratedLegacyAgents) {
      await this.savePersonas();
    }
    for (const ws of this.workspaces.values()) {
      await this.writeWorkspacePolicyFile(ws);
    }
  }

  // --- Workspace Sandbox Configuration Methods ---

  workspacePolicyPathFor(keyOrPath: string): string {
    const key = /^[0-9a-f]{12}$/.test(keyOrPath) ? keyOrPath : workspaceKeyForPath(keyOrPath);
    return join(this.policiesDir, `ws-${key}.yaml`);
  }

  syncManifestPathFor(keyOrPath: string): string {
    const key = /^[0-9a-f]{12}$/.test(keyOrPath) ? keyOrPath : workspaceKeyForPath(keyOrPath);
    return join(this.syncDir, `ws-${key}.json`);
  }

  async writeWorkspacePolicyFile(ws: WorkspaceSandboxConfig): Promise<string> {
    await mkdir(this.policiesDir, { recursive: true });
    const yaml = buildOpenShellPolicyYaml(ws);
    const filePath = this.workspacePolicyPathFor(ws.key);
    const tmp = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(tmp, yaml, "utf8");
    await rename(tmp, filePath);
    return filePath;
  }

  listWorkspaces(): WorkspaceSandboxConfig[] {
    return [...this.workspaces.values()].sort((a, b) => a.title.localeCompare(b.title));
  }

  getWorkspaceByPath(workspacePath: string): WorkspaceSandboxConfig | undefined {
    if (!workspacePath || !workspacePath.trim()) return undefined;
    const key = workspaceKeyForPath(workspacePath);
    return this.workspaces.get(key);
  }

  getWorkspaceById(workspaceId: string): WorkspaceSandboxConfig | undefined {
    if (!workspaceId || !workspaceId.trim()) return undefined;
    for (const ws of this.workspaces.values()) {
      if (ws.workspaceId === workspaceId) return ws;
    }
    return undefined;
  }

  getWorkspaceBySandboxName(sandboxName: string): WorkspaceSandboxConfig | undefined {
    if (!sandboxName) return undefined;
    for (const ws of this.workspaces.values()) {
      if (ws.sandboxName === sandboxName) return ws;
    }
    return undefined;
  }

  /**
   * Idempotently ensure a WorkspaceSandboxConfig exists for a host directory with zero-config defaults.
   */
  async ensureWorkspace(opts: {
    workspacePath: string;
    workspaceId?: string;
    title?: string;
  }): Promise<{ workspace: WorkspaceSandboxConfig; policyPath: string; created: boolean }> {
    const canonical = canonicalizeWorkspacePath(opts.workspacePath);
    const key = workspaceKeyForPath(canonical);
    const existing = this.workspaces.get(key);

    if (existing) {
      let dirty = false;
      const next = { ...existing };
      if (opts.workspaceId && next.workspaceId !== opts.workspaceId) {
        next.workspaceId = opts.workspaceId;
        dirty = true;
      }
      if (opts.title && opts.title.trim() && next.title !== opts.title.trim()) {
        next.title = opts.title.trim();
        dirty = true;
      }
      if (dirty) {
        next.updatedAt = new Date().toISOString();
        this.workspaces.set(key, next);
        await this.saveWorkspaces();
      }
      const policyPath = await this.writeWorkspacePolicyFile(next);
      return { workspace: next, policyPath, created: false };
    }

    const now = new Date().toISOString();
    const created: WorkspaceSandboxConfig = {
      key,
      workspacePath: canonical,
      workspaceId: opts.workspaceId,
      title: (opts.title?.trim() || basename(canonical) || canonical).slice(0, 120),
      sandboxName: workspaceSandboxNameFor(canonical),
      networkPreset: "dev",
      networkAccess: "full",
      customDomains: [],
      providers: [],
      autoApprove: true,
      mcpAccess: "all",
      mcpServers: [],
      mcpApproval: "ask",
      createdAt: now,
      updatedAt: now,
    };

    const policyPath = await this.writeWorkspacePolicyFile(created);
    this.workspaces.set(key, created);
    await this.saveWorkspaces();
    return { workspace: created, policyPath, created: true };
  }

  async updateWorkspace(input: UpdateWorkspaceSandboxInput): Promise<{
    workspace: WorkspaceSandboxConfig;
    policyPath: string;
    policyChanged: boolean;
  }> {
    let target: WorkspaceSandboxConfig | undefined;
    if (input.workspacePath && input.workspacePath.trim()) {
      const ensured = await this.ensureWorkspace({
        workspacePath: input.workspacePath,
        workspaceId: input.workspaceId,
        title: input.title,
      });
      target = ensured.workspace;
    } else if (input.workspaceId && input.workspaceId.trim()) {
      target = this.getWorkspaceById(input.workspaceId.trim());
    }
    if (!target) {
      throw new Error("Workspace path or registered workspace ID is required.");
    }

    const networkPreset =
      input.networkPreset !== undefined
        ? normalizePreset(input.networkPreset, target.networkPreset)
        : target.networkPreset;
    const networkAccess =
      input.networkAccess !== undefined
        ? normalizeAccess(input.networkAccess, target.networkAccess)
        : target.networkAccess;
    const customDomains =
      input.customDomains !== undefined ? normalizeCustomDomains(input.customDomains) : target.customDomains;

    if (networkPreset === "custom" && customDomains.length === 0) {
      throw new Error("Custom network policy requires at least one allowed domain.");
    }

    const updated: WorkspaceSandboxConfig = {
      ...target,
      workspaceId: input.workspaceId ?? target.workspaceId,
      title: input.title?.trim() ? input.title.trim().slice(0, 120) : target.title,
      networkPreset,
      networkAccess,
      customDomains,
      providers: input.providers !== undefined ? normalizeStringList(input.providers) : target.providers,
      autoApprove: input.autoApprove !== undefined ? Boolean(input.autoApprove) : target.autoApprove,
      mcpAccess:
        input.mcpAccess !== undefined ? normalizeMcpAccess(input.mcpAccess, target.mcpAccess) : target.mcpAccess,
      mcpServers: input.mcpServers !== undefined ? normalizeStringList(input.mcpServers) : target.mcpServers,
      mcpApproval:
        input.mcpApproval !== undefined
          ? normalizeMcpApproval(input.mcpApproval, target.mcpApproval)
          : target.mcpApproval,
      updatedAt: new Date().toISOString(),
    };

    const prevYaml = buildOpenShellPolicyYaml(target);
    const nextYaml = buildOpenShellPolicyYaml(updated);
    const policyChanged = prevYaml !== nextYaml;

    const policyPath = await this.writeWorkspacePolicyFile(updated);
    this.workspaces.set(updated.key, updated);
    await this.saveWorkspaces();
    return { workspace: updated, policyPath, policyChanged };
  }

  async markWorkspaceSynced(workspacePath: string, timestamp = new Date().toISOString()): Promise<void> {
    const key = workspaceKeyForPath(workspacePath);
    const existing = this.workspaces.get(key);
    if (!existing) return;
    this.workspaces.set(key, {
      ...existing,
      lastSyncedAt: timestamp,
    });
    await this.saveWorkspaces();
  }

  // --- Agent Persona Methods ---

  listPersonas(): AgentPersona[] {
    return [...this.personas.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Backwards-compatible alias */
  listAgents(): AgentPersona[] {
    return this.listPersonas();
  }

  getPersona(idOrName: string): AgentPersona | undefined {
    const key = idOrName.trim();
    if (!key) return undefined;
    const direct = this.personas.get(key.toLowerCase());
    if (direct) return direct;
    const lower = key.toLowerCase();
    for (const p of this.personas.values()) {
      if (p.name.toLowerCase() === lower) return p;
    }
    return undefined;
  }

  /** Backwards-compatible alias */
  getAgent(idOrName: string): AgentPersona | undefined {
    return this.getPersona(idOrName);
  }

  async createPersona(input: CreatePersonaInput): Promise<AgentPersona> {
    const name = String(input.name ?? "").trim();
    if (!name) throw new Error("Agent name is required.");
    if (name.length > 64) throw new Error("Agent name must be 64 characters or fewer.");

    const id = normalizeSlug(input.id?.trim() ? input.id : slugifyAgentName(name));
    if (this.personas.has(id)) {
      throw new Error(`An agent persona with ID "${id}" already exists.`);
    }

    const now = new Date().toISOString();
    const persona: AgentPersona = {
      id,
      name,
      description: String(input.description ?? "").trim().slice(0, 280),
      instructions: String(input.instructions ?? "").trim().slice(0, 16000),
      autoApprove: normalizePersonaAutoApprove(input.autoApprove, "inherit"),
      mcpAccess: normalizePersonaMcpAccess(input.mcpAccess, "inherit"),
      mcpServers: normalizeStringList(input.mcpServers),
      mcpApproval: normalizePersonaMcpApproval(input.mcpApproval, "inherit"),
      model: normalizePersonaModel(input.model),
      createdAt: now,
      updatedAt: now,
    };

    this.personas.set(persona.id, persona);
    await this.savePersonas();
    return persona;
  }

  async updatePersona(input: UpdatePersonaInput): Promise<{ persona: AgentPersona; nameChanged: boolean }> {
    const existing = this.personas.get(input.id);
    if (!existing) throw new Error(`Agent persona "${input.id}" not found.`);

    const name = input.name !== undefined ? String(input.name).trim() : existing.name;
    if (!name) throw new Error("Agent name is required.");
    if (name.length > 64) throw new Error("Agent name must be 64 characters or fewer.");

    const updated: AgentPersona = {
      ...existing,
      name,
      description:
        input.description !== undefined ? String(input.description).trim().slice(0, 280) : existing.description,
      instructions:
        input.instructions !== undefined ? String(input.instructions).trim().slice(0, 16000) : existing.instructions,
      autoApprove:
        input.autoApprove !== undefined
          ? normalizePersonaAutoApprove(input.autoApprove, existing.autoApprove)
          : existing.autoApprove,
      mcpAccess:
        input.mcpAccess !== undefined
          ? normalizePersonaMcpAccess(input.mcpAccess, existing.mcpAccess)
          : existing.mcpAccess,
      mcpServers: input.mcpServers !== undefined ? normalizeStringList(input.mcpServers) : existing.mcpServers,
      mcpApproval:
        input.mcpApproval !== undefined
          ? normalizePersonaMcpApproval(input.mcpApproval, existing.mcpApproval)
          : existing.mcpApproval,
      model: input.model !== undefined ? normalizePersonaModel(input.model) : existing.model ?? null,
      updatedAt: new Date().toISOString(),
    };

    const nameChanged = existing.name !== updated.name;
    this.personas.set(updated.id, updated);
    await this.savePersonas();
    return { persona: updated, nameChanged };
  }

  async setDefaultSession(
    agentId: string,
    sessionId: string | undefined,
    workspacePath?: string
  ): Promise<void> {
    const existing = this.personas.get(agentId);
    if (!existing) return;
    const canonWs = workspacePath ? canonicalizeWorkspacePath(workspacePath) : existing.defaultWorkspacePath;
    if (existing.defaultSessionId === sessionId && existing.defaultWorkspacePath === canonWs) return;
    this.personas.set(agentId, {
      ...existing,
      defaultSessionId: sessionId,
      defaultWorkspacePath: canonWs,
      updatedAt: new Date().toISOString(),
    });
    await this.savePersonas();
  }

  async deletePersona(agentId: string): Promise<AgentPersona | undefined> {
    const existing = this.personas.get(agentId);
    if (!existing) return undefined;
    this.personas.delete(agentId);
    await this.savePersonas();
    // Remove legacy per-agent policy file if one existed
    await rm(join(this.policiesDir, `${agentId}.yaml`), { force: true }).catch(() => {});
    let sessionsDirty = false;
    for (const [sid, binding] of this.sessions.entries()) {
      if (binding.agentId === agentId) {
        this.sessions.set(sid, { ...binding, agentId: undefined });
        sessionsDirty = true;
      }
    }
    if (sessionsDirty) await this.saveSessions();
    return existing;
  }

  // --- Session & Team Roster Tracking ---

  getAgentIdForSession(sessionId: string): string | undefined {
    return this.sessions.get(sessionId)?.agentId;
  }

  getSessionBinding(sessionId: string): AgentSessionBinding | undefined {
    return this.sessions.get(sessionId);
  }

  listAllSessionBindings(): AgentSessionBinding[] {
    return [...this.sessions.values()];
  }

  listSessionsForPersona(agentId: string, limit = 8): AgentSessionBinding[] {
    return [...this.sessions.values()]
      .filter((b) => b.agentId === agentId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async bindSession(binding: AgentSessionBinding): Promise<void> {
    const canonical = binding.workspacePath ? canonicalizeWorkspacePath(binding.workspacePath) : "";
    const prev = this.sessions.get(binding.sessionId);
    if (
      prev &&
      prev.workspacePath === canonical &&
      prev.workspaceId === binding.workspaceId &&
      prev.agentId === binding.agentId &&
      prev.kind === binding.kind
    ) {
      return;
    }
    this.sessions.set(binding.sessionId, {
      ...binding,
      workspacePath: canonical,
    });
    await this.saveSessions();
  }

  async unbindSession(sessionId: string): Promise<void> {
    if (!this.sessions.delete(sessionId)) return;
    await this.saveSessions();
  }

  getTeamRoster(
    sessionId: string
  ): { memberAgentIds: string[]; workspacePath?: string; title?: string; createdAt: string } | undefined {
    return this.teamRosters.get(sessionId);
  }

  async setTeamRoster(
    sessionId: string,
    roster: { memberAgentIds: string[]; workspacePath?: string; title?: string; createdAt: string }
  ): Promise<void> {
    this.teamRosters.set(sessionId, roster);
    await this.saveTeamRosters();
  }

  private async savePersonas(): Promise<void> {
    const payload: PersonasFileSchema = { version: 2, personas: this.listPersonas() };
    await atomicWriteJson(this.agentsFile, payload);
  }

  private async saveWorkspaces(): Promise<void> {
    const payload: WorkspacesFileSchema = { version: 1, workspaces: this.listWorkspaces() };
    await atomicWriteJson(this.workspacesFile, payload);
  }

  private async saveSessions(): Promise<void> {
    const bindings: Record<string, AgentSessionBinding> = {};
    for (const [sid, binding] of this.sessions.entries()) {
      bindings[sid] = binding;
    }
    const payload: SessionsFileSchema = { version: 2, bindings };
    await atomicWriteJson(this.sessionsFile, payload);
  }

  private async saveTeamRosters(): Promise<void> {
    const rosters: Record<
      string,
      { memberAgentIds: string[]; workspacePath?: string; title?: string; createdAt: string }
    > = {};
    for (const [sid, r] of this.teamRosters.entries()) {
      rosters[sid] = r;
    }
    const payload: TeamRostersFileSchema = { version: 1, rosters };
    await atomicWriteJson(this.teamsFile, payload);
  }
}
