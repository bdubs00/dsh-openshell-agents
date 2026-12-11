import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { buildOpenShellPolicyYaml, normalizeCustomDomains } from "./policy.js";
import type {
  AgentDefinition,
  AgentSessionBinding,
  CreateAgentInput,
  McpAccessMode,
  McpApprovalMode,
  NetworkAccessMode,
  NetworkPreset,
  UpdateAgentInput,
} from "./types.js";

const VALID_PRESETS: readonly NetworkPreset[] = ["offline", "dev", "research", "custom"];
const VALID_ACCESS: readonly NetworkAccessMode[] = ["read-only", "full"];
const VALID_MCP_ACCESS: readonly McpAccessMode[] = ["none", "selected", "all"];
const VALID_MCP_APPROVAL: readonly McpApprovalMode[] = ["ask", "auto"];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function agentsDataRoot(): string {
  const dshHome = process.env.DSH_HOME?.trim();
  return dshHome ? join(dshHome, "agents") : join(homedir(), ".dsh", "agents");
}

/**
 * OpenShell sandbox names are capped at 19 characters.
 * Uses `ag-<slug>` when it fits, or `ag-<prefix>-<hash4>` (always <= 19 chars, deterministic, DNS-safe).
 */
export function sandboxNameFor(agentId: string): string {
  const direct = `ag-${agentId}`;
  if (direct.length <= 19) return direct;
  const hash = createHash("sha256").update(agentId).digest("hex").slice(0, 4);
  const prefix = agentId.slice(0, 11).replace(/-+$/g, "") || "agent";
  return `ag-${prefix}-${hash}`;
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

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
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

function normalizeMcpApproval(value: unknown, fallback: McpApprovalMode): McpApprovalMode {
  return typeof value === "string" && (VALID_MCP_APPROVAL as readonly string[]).includes(value)
    ? (value as McpApprovalMode)
    : fallback;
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

interface AgentsFileSchema {
  version: 1;
  agents: AgentDefinition[];
}

interface SessionsFileSchema {
  version: 1;
  bindings: Record<string, AgentSessionBinding>;
}

interface TeamRostersFileSchema {
  version: 1;
  rosters: Record<string, { memberAgentIds: string[]; title?: string; createdAt: string }>;
}

export class AgentStore {
  readonly rootDir: string;
  readonly policiesDir: string;
  readonly workspacesDir: string;
  private readonly agentsFile: string;
  private readonly sessionsFile: string;
  private readonly teamsFile: string;
  private agents = new Map<string, AgentDefinition>();
  private sessions = new Map<string, AgentSessionBinding>();
  private teamRosters = new Map<string, { memberAgentIds: string[]; title?: string; createdAt: string }>();
  private loaded = false;

  constructor(rootDir = agentsDataRoot()) {
    this.rootDir = rootDir;
    this.policiesDir = join(rootDir, "policies");
    this.workspacesDir = join(rootDir, "workspaces");
    this.agentsFile = join(rootDir, "agents.json");
    this.sessionsFile = join(rootDir, "sessions.json");
    this.teamsFile = join(rootDir, "teams.json");
  }

  async init(): Promise<void> {
    if (this.loaded) return;
    await mkdir(this.policiesDir, { recursive: true });
    await mkdir(this.workspacesDir, { recursive: true });

    try {
      const raw = await readFile(this.agentsFile, "utf8");
      const parsed = JSON.parse(raw) as Partial<AgentsFileSchema>;
      if (Array.isArray(parsed.agents)) {
        for (const item of parsed.agents) {
          if (item && typeof item.id === "string" && SLUG_RE.test(item.id)) {
            this.agents.set(item.id, {
              ...item,
              mcpAccess: normalizeMcpAccess((item as any).mcpAccess, "none"),
              mcpServers: normalizeStringList((item as any).mcpServers),
              mcpApproval: normalizeMcpApproval((item as any).mcpApproval, "ask"),
            });
          }
        }
      }
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        throw new Error(`Failed to read ${this.agentsFile}: ${String(err)}`);
      }
    }

    try {
      const raw = await readFile(this.sessionsFile, "utf8");
      const parsed = JSON.parse(raw) as Partial<SessionsFileSchema>;
      if (parsed.bindings && typeof parsed.bindings === "object") {
        for (const [sessionId, binding] of Object.entries(parsed.bindings)) {
          if (binding && typeof binding.agentId === "string") {
            this.sessions.set(sessionId, { ...binding, sessionId });
          }
        }
      }
    } catch (err: any) {
      if (err?.code !== "ENOENT") {
        throw new Error(`Failed to read ${this.sessionsFile}: ${String(err)}`);
      }
    }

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
    for (const agent of this.agents.values()) {
      await this.writePolicyFile(agent);
    }
  }

  policyPathFor(agentId: string): string {
    return join(this.policiesDir, `${agentId}.yaml`);
  }

  workspacePathFor(agentId: string): string {
    return join(this.workspacesDir, agentId);
  }

  async writePolicyFile(agent: AgentDefinition): Promise<string> {
    await mkdir(this.policiesDir, { recursive: true });
    const yaml = buildOpenShellPolicyYaml(agent);
    const filePath = this.policyPathFor(agent.id);
    const tmp = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(tmp, yaml, "utf8");
    await rename(tmp, filePath);
    return filePath;
  }

  listAgents(): AgentDefinition[] {
    return [...this.agents.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  getAgent(idOrName: string): AgentDefinition | undefined {
    const key = idOrName.trim();
    if (!key) return undefined;
    const direct = this.agents.get(key.toLowerCase());
    if (direct) return direct;
    const lower = key.toLowerCase();
    for (const agent of this.agents.values()) {
      if (agent.name.toLowerCase() === lower) return agent;
    }
    return undefined;
  }

  getAgentByWorkspacePath(cwd: string | undefined): AgentDefinition | undefined {
    if (!cwd || !cwd.trim()) return undefined;
    const normalized = resolve(cwd.trim());
    for (const agent of this.agents.values()) {
      const candidate = resolve(agent.workspacePath || this.workspacePathFor(agent.id));
      if (candidate === normalized) return agent;
    }
    return undefined;
  }

  async createAgent(input: CreateAgentInput): Promise<{ agent: AgentDefinition; policyPath: string }> {
    const name = String(input.name ?? "").trim();
    if (!name) throw new Error("Agent name is required.");
    if (name.length > 64) throw new Error("Agent name must be 64 characters or fewer.");

    const id = normalizeSlug(input.id?.trim() ? input.id : slugifyAgentName(name));
    if (this.agents.has(id)) {
      throw new Error(`An agent with ID "${id}" already exists.`);
    }

    const customDomains = normalizeCustomDomains(input.customDomains);
    const networkPreset = normalizePreset(input.networkPreset, "dev");
    const networkAccess = normalizeAccess(input.networkAccess, "full");
    if (networkPreset === "custom" && customDomains.length === 0) {
      throw new Error("Custom network access requires at least one allowed domain.");
    }

    const now = new Date().toISOString();
    const workspacePath = this.workspacePathFor(id);
    const agent: AgentDefinition = {
      id,
      name,
      description: String(input.description ?? "").trim().slice(0, 280),
      instructions: String(input.instructions ?? "").trim().slice(0, 16000),
      networkPreset,
      networkAccess,
      customDomains,
      providers: normalizeStringList(input.providers),
      autoApprove: input.autoApprove !== false,
      mcpAccess: normalizeMcpAccess(input.mcpAccess, "none"),
      mcpServers: normalizeStringList(input.mcpServers),
      mcpApproval: normalizeMcpApproval(input.mcpApproval, "ask"),
      hostSyncPath: input.hostSyncPath?.trim() || undefined,
      cpu: clampInt(input.cpu, 2, 1, 8),
      memoryMb: clampInt(input.memoryMb, 4096, 512, 12288),
      workspacePath,
      createdAt: now,
      updatedAt: now,
    };

    const policyPath = await this.writePolicyFile(agent);
    this.agents.set(agent.id, agent);
    await this.saveAgents();
    return { agent, policyPath };
  }

  async updateAgent(input: UpdateAgentInput): Promise<{ agent: AgentDefinition; policyPath: string; policyChanged: boolean; nameChanged: boolean }> {
    const existing = this.agents.get(input.id);
    if (!existing) throw new Error(`Agent "${input.id}" not found.`);

    const name = input.name !== undefined ? String(input.name).trim() : existing.name;
    if (!name) throw new Error("Agent name is required.");
    if (name.length > 64) throw new Error("Agent name must be 64 characters or fewer.");

    const networkPreset = input.networkPreset !== undefined
      ? normalizePreset(input.networkPreset, existing.networkPreset)
      : existing.networkPreset;
    const networkAccess = input.networkAccess !== undefined
      ? normalizeAccess(input.networkAccess, existing.networkAccess)
      : existing.networkAccess;
    const customDomains = input.customDomains !== undefined
      ? normalizeCustomDomains(input.customDomains)
      : existing.customDomains;

    if (networkPreset === "custom" && customDomains.length === 0) {
      throw new Error("Custom network access requires at least one allowed domain.");
    }

    const updated: AgentDefinition = {
      ...existing,
      name,
      description: input.description !== undefined ? String(input.description).trim().slice(0, 280) : existing.description,
      instructions: input.instructions !== undefined ? String(input.instructions).trim().slice(0, 16000) : existing.instructions,
      networkPreset,
      networkAccess,
      customDomains,
      providers: input.providers !== undefined
        ? normalizeStringList(input.providers)
        : existing.providers,
      autoApprove: input.autoApprove !== undefined ? Boolean(input.autoApprove) : existing.autoApprove,
      mcpAccess: input.mcpAccess !== undefined
        ? normalizeMcpAccess(input.mcpAccess, existing.mcpAccess)
        : existing.mcpAccess,
      mcpServers: input.mcpServers !== undefined
        ? normalizeStringList(input.mcpServers)
        : existing.mcpServers,
      mcpApproval: input.mcpApproval !== undefined
        ? normalizeMcpApproval(input.mcpApproval, existing.mcpApproval)
        : existing.mcpApproval,
      hostSyncPath: input.hostSyncPath !== undefined ? input.hostSyncPath.trim() || undefined : existing.hostSyncPath,
      cpu: input.cpu !== undefined ? clampInt(input.cpu, existing.cpu, 1, 8) : existing.cpu,
      memoryMb: input.memoryMb !== undefined ? clampInt(input.memoryMb, existing.memoryMb, 512, 12288) : existing.memoryMb,
      workspacePath: existing.workspacePath || this.workspacePathFor(existing.id),
      updatedAt: new Date().toISOString(),
    };

    const prevYaml = buildOpenShellPolicyYaml(existing);
    const nextYaml = buildOpenShellPolicyYaml(updated);
    const policyChanged = prevYaml !== nextYaml;
    const nameChanged = existing.name !== updated.name;

    const policyPath = await this.writePolicyFile(updated);
    this.agents.set(updated.id, updated);
    await this.saveAgents();
    return { agent: updated, policyPath, policyChanged, nameChanged };
  }

  async setWorkspaceLink(agentId: string, workspaceId: string | undefined, workspacePath: string): Promise<void> {
    const existing = this.agents.get(agentId);
    if (!existing) return;
    if (existing.workspaceId === workspaceId && existing.workspacePath === workspacePath) return;
    this.agents.set(agentId, {
      ...existing,
      workspaceId,
      workspacePath,
      updatedAt: new Date().toISOString(),
    });
    await this.saveAgents();
  }

  async setDefaultSession(agentId: string, sessionId: string | undefined): Promise<void> {
    const existing = this.agents.get(agentId);
    if (!existing) return;
    if (existing.defaultSessionId === sessionId) return;
    this.agents.set(agentId, {
      ...existing,
      defaultSessionId: sessionId,
      updatedAt: new Date().toISOString(),
    });
    await this.saveAgents();
  }

  async deleteAgent(agentId: string): Promise<AgentDefinition | undefined> {
    const existing = this.agents.get(agentId);
    if (!existing) return undefined;
    this.agents.delete(agentId);
    await this.saveAgents();
    await rm(this.policyPathFor(agentId), { force: true }).catch(() => {});
    let sessionsDirty = false;
    for (const [sid, binding] of this.sessions.entries()) {
      if (binding.agentId === agentId) {
        this.sessions.delete(sid);
        sessionsDirty = true;
      }
    }
    if (sessionsDirty) await this.saveSessions();
    return existing;
  }

  getAgentIdForSession(sessionId: string): string | undefined {
    return this.sessions.get(sessionId)?.agentId;
  }

  getSessionBinding(sessionId: string): AgentSessionBinding | undefined {
    return this.sessions.get(sessionId);
  }

  listAllSessionBindings(): AgentSessionBinding[] {
    return [...this.sessions.values()];
  }

  listSessionsForAgent(agentId: string, limit = 10): AgentSessionBinding[] {
    return [...this.sessions.values()]
      .filter((b) => b.agentId === agentId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async bindSession(binding: AgentSessionBinding): Promise<void> {
    this.sessions.set(binding.sessionId, binding);
    await this.saveSessions();
  }

  async unbindSession(sessionId: string): Promise<void> {
    if (!this.sessions.delete(sessionId)) return;
    await this.saveSessions();
  }

  getTeamRoster(sessionId: string): { memberAgentIds: string[]; title?: string; createdAt: string } | undefined {
    return this.teamRosters.get(sessionId);
  }

  async setTeamRoster(sessionId: string, roster: { memberAgentIds: string[]; title?: string; createdAt: string }): Promise<void> {
    this.teamRosters.set(sessionId, roster);
    await this.saveTeamRosters();
  }

  private async saveAgents(): Promise<void> {
    const payload: AgentsFileSchema = { version: 1, agents: this.listAgents() };
    await atomicWriteJson(this.agentsFile, payload);
  }

  private async saveSessions(): Promise<void> {
    const bindings: Record<string, AgentSessionBinding> = {};
    for (const [sid, binding] of this.sessions.entries()) {
      bindings[sid] = binding;
    }
    const payload: SessionsFileSchema = { version: 1, bindings };
    await atomicWriteJson(this.sessionsFile, payload);
  }

  private async saveTeamRosters(): Promise<void> {
    const rosters: Record<string, { memberAgentIds: string[]; title?: string; createdAt: string }> = {};
    for (const [sid, r] of this.teamRosters.entries()) {
      rosters[sid] = r;
    }
    const payload: TeamRostersFileSchema = { version: 1, rosters };
    await atomicWriteJson(this.teamsFile, payload);
  }
}
