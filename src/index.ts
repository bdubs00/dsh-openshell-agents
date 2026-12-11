import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  AgentLike,
  AgentPresetRegistryLike,
  AgentTeamServiceLike,
  ConnectionFetchRegistration,
  EnvironmentTransport,
  HostContext,
  McpManagerServiceLike,
  ScheduleServiceLike,
  SessionControllerLike,
  SessionLike,
  WorkspaceRegistryLike,
} from "./host-types.js";
import { DEFAULT_BASE_IMAGE, OpenShellManager } from "./openshell.js";
import { DEV_PRESET_DOMAINS } from "./policy.js";
import {
  agentIdFromPreset,
  buildPresetPluginsForAgent,
  presetIdForAgent,
  resolveWebAppBaseUrl,
} from "./preset.js";
import { AgentStore, sandboxNameFor } from "./store.js";
import type {
  AgentDefinition,
  AgentLifecycleAction,
  AgentScheduleSummary,
  AgentsStateSnapshot,
  AgentView,
  CreateAgentInput,
  CreateAgentScheduleInput,
  CreateTeamChatInput,
  McpServerSummary,
  ScheduleTimingInput,
  SessionAgentIdentity,
  UpdateAgentInput,
} from "./types.js";

export const name = "dsh-openshell-agents";
export const inject = ["environments", "toolEnvironments", "tools", "agents", "sessions", "subprocess"];

const API_PREFIX = "/api/dsh-openshell-agents";
const CLIENT_MARKER_HEADER = "x-dsh-openshell-agents";
const MAX_BODY_BYTES = 1 << 20;
const MUTATING_TOOLS = new Set(["bash", "write", "edit", "run_code"]);
const MCP_RESOURCE_TOOLS = new Set(["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"]);

function normalizeMcpServerSegment(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function mcpServerFromToolName(toolName: string, knownServers: readonly string[] = []): string | undefined {
  if (!toolName.startsWith("mcp__")) return undefined;
  const sorted = [...knownServers].sort((a, b) => b.length - a.length);
  for (const server of sorted) {
    const directPrefix = `mcp__${server}__`;
    const normPrefix = `mcp__${normalizeMcpServerSegment(server)}__`;
    if (toolName.startsWith(directPrefix) || toolName.startsWith(normPrefix)) {
      return server;
    }
  }
  const rest = toolName.slice(5);
  const sep = rest.indexOf("__");
  return sep > 0 ? rest.slice(0, sep) : rest || undefined;
}

function isMcpToolName(toolName: string): boolean {
  return toolName.startsWith("mcp__") || MCP_RESOURCE_TOOLS.has(toolName);
}

function checkMcpToolPermission(
  def: AgentDefinition,
  toolName: string,
  args: Record<string, unknown> | undefined,
  knownServers: readonly string[]
): { allowed: boolean; serverName?: string; reason?: string } {
  if (MCP_RESOURCE_TOOLS.has(toolName)) {
    if (def.mcpAccess === "none") {
      return {
        allowed: false,
        reason: `MCP access is disabled for agent "${def.name}". Enable MCP servers in Agents → Configuration.`,
      };
    }
    if (def.mcpAccess === "selected") {
      if (def.mcpServers.length === 0) {
        return {
          allowed: false,
          reason: `No MCP servers are delegated to agent "${def.name}". Select servers in Agents → Configuration.`,
        };
      }
      const requestedServer = typeof args?.server === "string" ? args.server.trim() : "";
      if (requestedServer && !def.mcpServers.includes(requestedServer)) {
        return {
          allowed: false,
          serverName: requestedServer,
          reason: `MCP server "${requestedServer}" is not delegated to agent "${def.name}".`,
        };
      }
    }
    return { allowed: true };
  }

  if (!toolName.startsWith("mcp__")) return { allowed: true };
  const serverName = mcpServerFromToolName(toolName, knownServers);
  if (def.mcpAccess === "all") return { allowed: true, serverName };
  if (def.mcpAccess === "none") {
    return {
      allowed: false,
      serverName,
      reason: `MCP access is disabled for agent "${def.name}". Delegate "${serverName ?? "this server"}" in Agents → Configuration.`,
    };
  }
  if (serverName && def.mcpServers.includes(serverName)) {
    return { allowed: true, serverName };
  }
  return {
    allowed: false,
    serverName,
    reason: `MCP server "${serverName ?? "unknown"}" is not delegated to agent "${def.name}". Grant access in Agents → Configuration.`,
  };
}

function describeMcpPolicy(agent: AgentDefinition): string {
  if (agent.mcpAccess === "none") return "None (no external host MCP connectors delegated).";
  const approval = agent.mcpApproval === "auto" ? "auto-approved" : "requires user approval";
  if (agent.mcpAccess === "all") return `All enabled host MCP servers (${approval}).`;
  if (agent.mcpServers.length === 0) return "Selected servers (none currently selected).";
  return `Delegated host MCP servers [${agent.mcpServers.join(", ")}] (${approval}).`;
}

function safeService<T>(ctx: HostContext, key: string): T | undefined {
  try {
    if (typeof ctx.get === "function") {
      const value = ctx.get<T>(key);
      if (value !== undefined) return value;
    }
    return (ctx as unknown as Record<string, unknown>)[key] as T | undefined;
  } catch {
    return undefined;
  }
}

function jsonResponse(status: number, payload: unknown): Response {
  const body = JSON.stringify(payload);
  return new Response(body, {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-length": String(Buffer.byteLength(body)),
    },
  });
}

function validateMutationRequest(req: Request): Response | null {
  if (req.headers.get(CLIENT_MARKER_HEADER) !== "1") {
    return jsonResponse(403, { ok: false, error: "Forbidden request (missing client marker header)." });
  }
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const reqHost = req.headers.get("host") || new URL(req.url).host;
      if (originHost !== reqHost) {
        return jsonResponse(403, { ok: false, error: "Forbidden cross-origin mutation request." });
      }
    } catch {
      return jsonResponse(403, { ok: false, error: "Invalid Origin header." });
    }
  }
  const contentType = String(req.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return jsonResponse(415, { ok: false, error: "Content-Type must be application/json." });
  }
  return null;
}

async function readJsonBody<T = Record<string, any>>(req: Request): Promise<T> {
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
    throw Object.assign(new Error("Request body too large."), { statusCode: 413 });
  }
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch (err: any) {
    throw Object.assign(new Error(`Invalid JSON body: ${err?.message ?? String(err)}`), { statusCode: 400 });
  }
}

function resolveDefaultHostWorkspace(ctx: HostContext): { workspaceId?: string; cwd: string } {
  const registry = safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry");
  if (registry && typeof registry.list === "function") {
    const all = [...registry.list()];
    const preferred = all.find((ws) => !ws.path.includes("/.dsh/agents/workspaces/"));
    if (preferred) return { workspaceId: preferred.id, cwd: preferred.path };
    if (all[0]) return { workspaceId: all[0].id, cwd: all[0].path };
  }
  return { cwd: join(homedir(), "Documents", "deepseek-harness", "default-workspace") };
}

function describeNetworkPolicy(agent: AgentDefinition): string {
  if (agent.networkPreset === "offline") {
    return "Offline (no outbound network access from shell/tools inside /workspace; host web tools remain available if enabled).";
  }
  const modeLabel = agent.networkAccess === "full" ? "full HTTPS" : "read-only REST";
  if (agent.networkPreset === "dev") {
    const extra = agent.customDomains.length ? ` + ${agent.customDomains.join(", ")}` : "";
    return `Developer packages & Git (${modeLabel}): ${DEV_PRESET_DOMAINS.slice(0, 5).join(", ")}, npm, PyPI, Go proxy${extra}.`;
  }
  if (agent.networkPreset === "research") {
    const extra = agent.customDomains.length ? ` + ${agent.customDomains.join(", ")}` : "";
    return `Developer + Research docs (${modeLabel}): GitHub, npm, PyPI, Go, Wikipedia, arXiv, HuggingFace, MDN, docs${extra}.`;
  }
  return `Custom allowlist (${modeLabel}): ${agent.customDomains.join(", ") || "none"}.`;
}

function buildAgentRuntimeInstructions(agent: AgentDefinition): string {
  const sections: string[] = [
    [
      `Isolated sandbox environment (${sandboxNameFor(agent.id)}):`,
      "- Persistent working directory: `/workspace` (files persist across sessions and scheduled runs until reset).",
      "- Toolchain: Node.js 24, Python 3 (pip + uv), Go, git, GitHub CLI (`gh`), ripgrep (`rg`), jq, sqlite3, build-essential.",
      `- Network policy: ${describeNetworkPolicy(agent)}`,
      `- MCP connectors: ${describeMcpPolicy(agent)}`,
      "- File tools (`read`, `write`, `edit`, `glob`, `grep`) and `bash` execute directly inside this isolated workspace.",
    ].join("\n"),
  ];
  if (agent.instructions) {
    sections.push(`Specialist instructions for ${agent.name}:\n${agent.instructions}`);
  }
  return sections.join("\n\n");
}

function buildTeamRosterPrompt(members: readonly AgentDefinition[]): string {
  if (members.length === 0) return "";
  const lines = members.map(
    (m) =>
      `- \`${m.id}\` (**${m.name}**, sandbox \`${sandboxNameFor(m.id)}\`, network: ${m.networkPreset}): ${m.description || "Specialist sandbox agent"}`
  );
  return [
    "You are coordinating a multi-agent team with access to BOTH:",
    "1. Native DSH **Agent Teams** (`team_task_create`, `team_task_list`, `team_task_update`, `subagent`, `subagent_fork`, `send_message`, `wait_agent`) for teammates sharing the lead workspace.",
    "2. Isolated OpenShell **Specialist Agents** via `list_sandbox_agents` and `invoke_sandbox_agent` (concurrency-safe: call in parallel across multiple specialists).",
    "",
    "Assigned specialist sandbox agents for this team:",
    ...lines,
    "",
    "Use the Shared Tasks board to track work and invoke multiple specialist agents in parallel whenever subtasks are independent.",
  ].join("\n");
}

function extractAssistantTextFromEvent(ev: any): string {
  if (!ev || ev.type !== "assistant/message") return "";
  const content = ev.data?.message?.content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && block.type === "text" && typeof block.text === "string" && block.text.trim()) {
      parts.push(block.text.trim());
    }
  }
  return parts.join("\n\n").trim();
}

function extractLastAssistantReply(session: SessionLike, afterSeq: number): string {
  const snapshot = typeof session.snapshotEvents === "function"
    ? session.snapshotEvents(Math.max(0, afterSeq))
    : Array.isArray(session.events)
      ? session.events.slice(Math.max(0, afterSeq))
      : [];
  for (let i = snapshot.length - 1; i >= 0; i--) {
    const text = extractAssistantTextFromEvent(snapshot[i]);
    if (text) return text;
  }
  return "";
}

function toScheduleTiming(input: ScheduleTimingInput): Record<string, unknown> {
  switch (input.kind) {
    case "every":
      return { kind: "every", every_seconds: Math.max(60, Math.round(input.everySeconds)) };
    case "after":
      return { kind: "after", after_seconds: Math.max(10, Math.round(input.afterSeconds)) };
    case "daily":
      return { kind: "daily", daily: { time: input.time, time_zone: input.timeZone || "UTC" } };
    case "weekly":
      return {
        kind: "weekly",
        weekly: { time: input.time, time_zone: input.timeZone || "UTC", weekdays: input.weekdays },
      };
    case "cron":
      return { kind: "cron", cron: { expression: input.expression, time_zone: input.timeZone || "UTC" } };
    default:
      throw new Error(`Unsupported schedule timing kind: ${String((input as any)?.kind)}`);
  }
}

export async function apply(ctx: HostContext): Promise<() => void> {
  const store = new AgentStore();
  await store.init();
  const openshell = new OpenShellManager({
    baseImage: DEFAULT_BASE_IMAGE,
    logger: ctx.logger,
  });

  const webAppBaseUrl = resolveWebAppBaseUrl();
  const envDisposers = new Map<string, () => void>();
  const presetDisposers = new Map<string, () => Promise<void>>();
  const pendingBindings = new Map<string, string>();
  const pendingTeamRosters = new Map<string, string[]>();
  const liveAgentCleanup = new WeakMap<AgentLike, (() => void)[]>();
  const liveBoundAgents = new Map<string, { agent: AgentLike; agentDefId: string; refreshMcp: () => void }>();
  const lifetime = new AbortController();

  const listMcpServers = (): McpServerSummary[] => {
    const mgr = safeService<McpManagerServiceLike>(ctx, "mcpManager");
    if (!mgr?.list) return [];
    try {
      return mgr.list().map((entry) => ({
        name: entry.name,
        configured: Boolean(entry.configured),
        state: String(entry.status?.state ?? "unknown"),
        toolCount: typeof entry.status?.toolCount === "number" ? entry.status.toolCount : 0,
        error: typeof entry.status?.lastError === "string" && entry.status.lastError
          ? entry.status.lastError
          : undefined,
      }));
    } catch {
      return [];
    }
  };

  const knownMcpServerNames = (): string[] => listMcpServers().map((s) => s.name);

  const refreshLiveAgentsMcp = (onlyAgentDefId?: string): void => {
    for (const [sessionId, entry] of [...liveBoundAgents.entries()]) {
      if (ctx.agents?.get && ctx.agents.get(sessionId) !== entry.agent) {
        liveBoundAgents.delete(sessionId);
        continue;
      }
      if (onlyAgentDefId && entry.agentDefId !== onlyAgentDefId) continue;
      try {
        entry.refreshMcp();
      } catch (err) {
        ctx.logger?.warn?.("[dsh-openshell-agents] Failed refreshing MCP scope on %s: %s", sessionId, String(err));
      }
    }
  };

  const notifyPresetsUpdated = (): void => {
    try {
      ctx.emit?.("settings/document-updated", "settings.agentPreset");
    } catch { /* ignore */ }
  };

  // Clean up any legacy synthetic per-agent Workspaces created by earlier v0.2.0 builds so
  // Workspaces remain purely real host folders and Agents live cleanly in the native Agent Preset seam.
  const cleanupLegacyAgentWorkspaces = async (): Promise<void> => {
    const wsRegistry = safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry");
    if (!wsRegistry) return;
    for (const ws of [...wsRegistry.list()]) {
      if (ws.path.includes("/.dsh/agents/workspaces/")) {
        await wsRegistry.delete(ws.id).catch(() => {});
      }
    }
    for (const agent of store.listAgents()) {
      if (agent.workspaceId) {
        await store.setWorkspaceLink(agent.id, undefined, store.workspacePathFor(agent.id)).catch(() => {});
      }
    }
  };

  const registerPresetForAgent = async (agent: AgentDefinition, orderIndex = 0): Promise<void> => {
    const prev = presetDisposers.get(agent.id);
    if (prev) {
      presetDisposers.delete(agent.id);
      await prev().catch(() => {});
    }
    const baseCtx = typeof ctx.extend === "function" ? ctx.extend({ baseUrl: webAppBaseUrl }) : ctx;
    const registry = safeService<AgentPresetRegistryLike>(baseCtx, "agentPresets");
    if (!registry?.register) return;

    const sbName = sandboxNameFor(agent.id);
    const descParts = [
      agent.description || "Isolated specialist agent",
      `Sandbox ${sbName} · ${agent.networkPreset}`,
    ];
    try {
      const dispose = await registry.register({
        id: presetIdForAgent(agent.id),
        name: agent.name,
        description: descParts.join(" — "),
        order: 50 + orderIndex,
        plugins: buildPresetPluginsForAgent(agent, webAppBaseUrl),
      });
      presetDisposers.set(agent.id, dispose);
    } catch (err) {
      ctx.logger?.warn?.("[dsh-openshell-agents] Preset registration failed for %s: %s", agent.id, String(err));
    }
  };

  const unregisterPresetForAgent = async (agentId: string): Promise<void> => {
    const prev = presetDisposers.get(agentId);
    if (!prev) return;
    presetDisposers.delete(agentId);
    await prev().catch(() => {});
  };

  const syncAllAgentPresets = async (): Promise<void> => {
    const list = store.listAgents();
    for (let i = 0; i < list.length; i++) {
      await registerPresetForAgent(list[i], i);
    }
    notifyPresetsUpdated();
  };

  const registerEnvironmentForAgent = (agent: AgentDefinition): void => {
    const existing = envDisposers.get(agent.id);
    if (existing) {
      try { existing(); } catch { /* ignore */ }
      envDisposers.delete(agent.id);
    }
    const environments = ctx.environments;
    if (!environments) return;

    const sbName = sandboxNameFor(agent.id);
    const transport: EnvironmentTransport = {
      open: async (openContext) => {
        const latest = store.getAgent(agent.id) ?? agent;
        const policyPath = await store.writePolicyFile(latest);
        return openshell.openDaemonChannel(ctx, latest, policyPath, openContext);
      },
    };
    const dispose = environments.register(
      { handle: environments.handle(sbName), displayName: `${agent.name} (${sbName})` },
      transport
    );
    envDisposers.set(agent.id, dispose);
  };

  const unregisterEnvironmentForAgent = (agentId: string): void => {
    const existing = envDisposers.get(agentId);
    if (existing) {
      try { existing(); } catch { /* ignore */ }
      envDisposers.delete(agentId);
    }
  };

  for (const agent of store.listAgents()) {
    registerEnvironmentForAgent(agent);
  }

  if (safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry")) {
    void cleanupLegacyAgentWorkspaces();
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["workspaceRegistry"], () => {
      void cleanupLegacyAgentWorkspaces();
    });
  }

  if (safeService<AgentPresetRegistryLike>(ctx, "agentPresets")) {
    await syncAllAgentPresets();
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["agentPresets"], () => {
      void syncAllAgentPresets();
    });
  }

  const clearLiveAgentHooks = (agent: AgentLike): void => {
    liveBoundAgents.delete(agent.id);
    const hooks = liveAgentCleanup.get(agent);
    if (!hooks) return;
    liveAgentCleanup.delete(agent);
    for (const off of hooks) {
      try { off(); } catch { /* ignore */ }
    }
  };

  const resolveAgentForSession = (
    session: SessionLike,
    explicitPresetId?: string | null
  ): { agentDef: AgentDefinition; inheritedFromParent: boolean } | undefined => {
    // 1. Native DSH Agent Preset selection (authoritative for new sessions & hero switches!)
    const presetSvc = safeService<AgentPresetRegistryLike>(ctx, "agentPresets");
    const activePreset = explicitPresetId !== undefined
      ? explicitPresetId
      : presetSvc?.presetForSession?.(session) ?? session.header?.agentPreset;
    const fromPreset = agentIdFromPreset(activePreset);
    if (fromPreset) {
      const def = store.getAgent(fromPreset);
      if (def) return { agentDef: def, inheritedFromParent: session.header?.origin === "subagent" };
    }

    // 2. Direct binding (for legacy sessions or explicit programmatic runs)
    const directId = pendingBindings.get(session.id) ?? store.getAgentIdForSession(session.id);
    if (directId) {
      const def = store.getAgent(directId);
      if (def) return { agentDef: def, inheritedFromParent: false };
    }

    // 3. Parent subagent lineage (native Agent Team subagents inherit parent's OpenShell sandbox!)
    const parentId = session.header?.parentSession;
    if (parentId) {
      const parentSession = ctx.sessions?.get(parentId);
      if (parentSession) {
        const inherited = resolveAgentForSession(parentSession);
        if (inherited) return { agentDef: inherited.agentDef, inheritedFromParent: true };
      }
      const parentAgentId = pendingBindings.get(parentId) ?? store.getAgentIdForSession(parentId);
      if (parentAgentId) {
        const def = store.getAgent(parentAgentId);
        if (def) return { agentDef: def, inheritedFromParent: true };
      }
    }

    return undefined;
  };

  const bindAgentRuntime = async (agent: AgentLike, explicitPresetId?: string | null): Promise<void> => {
    clearLiveAgentHooks(agent);
    const disposers: (() => void)[] = [];

    // 0. If this session is a coordinated Team Chat with a specialist roster, inject the Team roster prompt
    const teamMemberIds = pendingTeamRosters.get(agent.id) ?? store.getTeamRoster(agent.id)?.memberAgentIds;
    if (teamMemberIds && teamMemberIds.length > 0) {
      const sysPrompt = safeService<HostContext["systemPrompt"]>(agent.ctx, "systemPrompt");
      const offTeam = sysPrompt?.section?.({
        name: "dsh-openshell-agents:team-roster",
        order: 260,
        interpolate: false,
        text: () => {
          const members = teamMemberIds
            .map((id) => store.getAgent(id))
            .filter((x): x is AgentDefinition => Boolean(x));
          return buildTeamRosterPrompt(members);
        },
      });
      if (typeof offTeam === "function") disposers.push(offTeam);
    }

    const match = resolveAgentForSession(agent.session, explicitPresetId);
    if (!match) {
      if (disposers.length > 0) liveAgentCleanup.set(agent, disposers);
      return;
    }
    const { agentDef: def, inheritedFromParent } = match;

    // Persist session -> agent link for sidebar indicators & recent session lists
    if (!inheritedFromParent && store.getAgentIdForSession(agent.id) !== def.id) {
      await store.bindSession({
        sessionId: agent.id,
        agentId: def.id,
        kind: "chat",
        title: def.name,
        createdAt: new Date().toISOString(),
      });
    }

    // 1. Inject specialist runtime & custom instructions
    if (!inheritedFromParent) {
      const agentSysPrompt = safeService<HostContext["systemPrompt"]>(agent.ctx, "systemPrompt");
      const offSection = agentSysPrompt?.section?.({
        name: "dsh-openshell-agents:instructions",
        order: 250,
        interpolate: false,
        text: () => {
          const current = store.getAgent(def.id) ?? def;
          return buildAgentRuntimeInstructions(current);
        },
      });
      if (typeof offSection === "function") disposers.push(offSection);
    }

    // 2. Configure sandbox mode, approval policy, and per-Agent MCP visibility + guards
    // OpenShell provides the real container + Landlock + network sandbox; DSH's `'never'`
    // approval policy auto-rejects asks, so keep `'ask'` whenever workspace OR MCP asks apply.
    const sandboxPolicy = safeService<HostContext["sandboxPolicy"]>(ctx, "sandboxPolicy");
    const currentSandbox = sandboxPolicy?.resolve?.({ session: agent.session })?.mode;
    if (currentSandbox !== "danger-full-access") {
      agent.session.append("sandbox/mode", { mode: "danger-full-access" });
    }

    const syncSessionApprovalPolicy = (latestDef: AgentDefinition): void => {
      const needsAsk = !latestDef.autoApprove || (latestDef.mcpAccess !== "none" && latestDef.mcpApproval !== "auto");
      const desiredApproval: "ask" | "never" = needsAsk ? "ask" : "never";
      const approvalSvc = safeService<HostContext["approval"]>(ctx, "approval");
      const currentApproval = approvalSvc?.effectivePolicy?.(agent.session);
      if (currentApproval !== desiredApproval) {
        agent.session.append("approval/policy", { policy: desiredApproval });
      }
    };
    syncSessionApprovalPolicy(def);

    // Layer 1: Visibility restriction — hide unauthorized `mcp__*` (and MCP resource) tools from the Agent's tool list
    let offMcpRestrict: (() => void) | undefined;
    const applyMcpRestriction = (): void => {
      if (offMcpRestrict) {
        try { offMcpRestrict(); } catch { /* ignore */ }
        offMcpRestrict = undefined;
      }
      const latest = store.getAgent(def.id) ?? def;
      syncSessionApprovalPolicy(latest);
      if (latest.mcpAccess === "all") return;
      const scopedTools = safeService<HostContext["tools"]>(agent.ctx, "tools");
      if (!scopedTools?.restrict) return;
      const knownServers = knownMcpServerNames();
      const candidateNames = new Set<string>();
      if (latest.mcpAccess === "none" || (latest.mcpAccess === "selected" && latest.mcpServers.length === 0)) {
        for (const r of MCP_RESOURCE_TOOLS) candidateNames.add(r);
      }
      try {
        for (const t of scopedTools.getAll?.(agent) ?? []) candidateNames.add(t.name);
      } catch { /* ignore */ }
      try {
        for (const t of ctx.tools?.getAll?.() ?? []) candidateNames.add(t.name);
      } catch { /* ignore */ }
      const denied: string[] = [];
      for (const name of candidateNames) {
        if (!isMcpToolName(name)) continue;
        const perm = checkMcpToolPermission(latest, name, undefined, knownServers);
        if (!perm.allowed) denied.push(name);
      }
      if (denied.length > 0) {
        try {
          offMcpRestrict = scopedTools.restrict({ deny: denied });
        } catch (err) {
          ctx.logger?.warn?.("[dsh-openshell-agents] Failed applying MCP tool restriction on %s: %s", agent.id, String(err));
        }
      }
    };
    applyMcpRestriction();
    disposers.push(() => {
      if (offMcpRestrict) {
        try { offMcpRestrict(); } catch { /* ignore */ }
        offMcpRestrict = undefined;
      }
    });

    // Layer 2: Monotonic execution guard — blocks disallowed MCP calls even if a server registers mid-turn
    const scopedToolsForGuard = safeService<HostContext["tools"]>(agent.ctx, "tools");
    if (scopedToolsForGuard?.guard) {
      const offGuard = scopedToolsForGuard.guard((exec) => {
        if (!exec?.name || !isMcpToolName(exec.name)) return undefined;
        const latest = store.getAgent(def.id) ?? def;
        const perm = checkMcpToolPermission(latest, exec.name, exec.args, knownMcpServerNames());
        return perm.allowed ? undefined : (perm.reason || `MCP tool "${exec.name}" is not delegated to agent "${latest.name}".`);
      });
      if (typeof offGuard === "function") disposers.push(offGuard);
    }

    // Layer 3: Pre-execute interactive approval gate for workspace mutations and delegated MCP calls
    if (typeof agent.ctx.on === "function") {
      const offPre = agent.ctx.on("tools/pre-execute", async (exec: any, next: () => Promise<any>) => {
        const latest = store.getAgent(def.id) ?? def;
        const toolName = String(exec?.name ?? "");
        if (!latest.autoApprove && MUTATING_TOOLS.has(toolName)) {
          return {
            kind: "ask",
            reason: `Agent "${latest.name}" wants to run "${toolName}" inside sandbox ${sandboxNameFor(latest.id)}.`,
            displayReason: { en: `Allow ${latest.name} to run "${toolName}"?` },
          };
        }
        if (isMcpToolName(toolName)) {
          const perm = checkMcpToolPermission(latest, toolName, exec?.args, knownMcpServerNames());
          if (!perm.allowed) {
            return {
              kind: "deny",
              reason: perm.reason || `MCP tool "${toolName}" is not delegated to agent "${latest.name}".`,
            };
          }
          if (latest.mcpApproval !== "auto") {
            return {
              kind: "ask",
              reason: `Agent "${latest.name}" wants to call host MCP tool "${toolName}".`,
              displayReason: { en: `Allow ${latest.name} to call MCP tool "${toolName}"?` },
            };
          }
        }
        return next();
      });
      if (typeof offPre === "function") disposers.push(offPre);
    }

    liveBoundAgents.set(agent.id, { agent, agentDefId: def.id, refreshMcp: applyMcpRestriction });
    if (disposers.length > 0) liveAgentCleanup.set(agent, disposers);

    // 3. Ensure OpenShell sandbox is running & bind ctx.toolEnvironments to /workspace
    const sbName = sandboxNameFor(def.id);
    if (!envDisposers.has(def.id)) {
      registerEnvironmentForAgent(def);
    }
    const policyPath = await store.writePolicyFile(def);
    await openshell.ensureRunning(def, policyPath);

    const toolEnvs = ctx.toolEnvironments;
    if (toolEnvs) {
      const currentSel = toolEnvs.selectionOf(agent.session);
      if (!currentSel || currentSel.host !== sbName) {
        await toolEnvs.set(agent.session, { host: sbName, cwd: "/workspace" });
      }
    }
  };

  const offAgentCreated = ctx.on?.("agent/created", async (payload: { agent: AgentLike }) => {
    if (!payload?.agent) return;
    try {
      await bindAgentRuntime(payload.agent);
    } catch (err) {
      ctx.logger?.error?.("[dsh-openshell-agents] Failed binding agent session %s: %s", payload.agent.id, String(err));
      throw err;
    }
  });

  // Refresh MCP tool restrictions whenever any host MCP server changes state (connects/adds tools/reconnects)
  const offMcpStatus = ctx.on?.("mcp-manager/status", () => {
    refreshLiveAgentsMcp();
  });

  // React live when user switches the native Agent Preset dropdown on a blank New Session!
  const offPresetSelected = ctx.on?.("agent-preset/selected", (sessionId: string, presetId: string) => {
    const liveAgent = ctx.agents?.get(sessionId);
    if (!liveAgent) return;
    const selectedAgentId = agentIdFromPreset(presetId);
    if (selectedAgentId) {
      void bindAgentRuntime(liveAgent, presetId).catch((err) => {
        ctx.logger?.error?.("[dsh-openshell-agents] Failed binding switched preset %s on %s: %s", presetId, sessionId, String(err));
      });
    } else {
      // Switched away from an OpenShell Agent preset back to Standard/Creator mode on a blank session
      clearLiveAgentHooks(liveAgent);
      void store.unbindSession(sessionId).catch(() => {});
      const currentSel = ctx.toolEnvironments?.selectionOf(liveAgent.session);
      if (currentSel?.host?.startsWith("ag-")) {
        void ctx.toolEnvironments?.set(liveAgent.session, undefined).catch(() => {});
      }
    }
  });

  const createBoundSession = async (
    agentDef: AgentDefinition,
    kind: "chat" | "task" | "schedule" | "team",
    title?: string
  ): Promise<{ sessionId: string; agent: AgentLike }> => {
    const sessionController = safeService<SessionControllerLike>(ctx, "sessionController");
    if (!sessionController) throw new Error("Session controller is not available yet.");

    const defWs = resolveDefaultHostWorkspace(ctx);
    const sessionId = `agent-${agentDef.id}-${randomUUID().slice(0, 8)}`;
    const presetId = presetIdForAgent(agentDef.id);
    if (!presetDisposers.has(agentDef.id)) {
      await registerPresetForAgent(agentDef);
    }

    pendingBindings.set(sessionId, agentDef.id);
    try {
      await store.bindSession({
        sessionId,
        agentId: agentDef.id,
        kind,
        title: title || agentDef.name,
        createdAt: new Date().toISOString(),
      });
      const createReq = defWs.workspaceId
        ? { sessionId, workspaceId: defWs.workspaceId, agentPreset: presetId }
        : { sessionId, cwd: defWs.cwd, agentPreset: presetId };
      const created = await sessionController.create(createReq);
      const resolved = await sessionController.resolveAgent(created.sessionId);
      if ("error" in resolved) throw resolved.error;
      if (title && title.trim()) {
        await sessionController.rename({ sessionId: created.sessionId, title: title.trim().slice(0, 100) }).catch(() => {});
      }
      return { sessionId: created.sessionId, agent: resolved.agent };
    } finally {
      pendingBindings.delete(sessionId);
    }
  };

  const runAutonomousTask = async (opts: {
    agentDef: AgentDefinition;
    task: string;
    sessionId?: string;
    syncFromHost?: string;
    syncToHost?: string;
    timeoutSec?: number;
    signal?: AbortSignal;
    wait?: boolean;
  }): Promise<{ sessionId: string; reply?: string; timedOut?: boolean }> => {
    const { agentDef, task, syncFromHost, syncToHost, wait = true } = opts;
    const sessionController = safeService<SessionControllerLike>(ctx, "sessionController");
    if (!sessionController) throw new Error("Session controller is not available.");

    const policyPath = await store.writePolicyFile(agentDef);
    await openshell.ensureRunning(agentDef, policyPath);

    if (syncFromHost && syncFromHost.trim()) {
      await openshell.syncUpload(agentDef, policyPath, syncFromHost.trim(), "/workspace");
    }

    let sessionId: string;
    let liveAgent: AgentLike;
    if (opts.sessionId) {
      const existingBinding = store.getAgentIdForSession(opts.sessionId);
      if (existingBinding && existingBinding !== agentDef.id) {
        throw new Error(`Session "${opts.sessionId}" belongs to a different agent ("${existingBinding}").`);
      }
      if (!existingBinding) {
        await store.bindSession({
          sessionId: opts.sessionId,
          agentId: agentDef.id,
          kind: "task",
          title: `${agentDef.name}: ${task.slice(0, 56)}`,
          createdAt: new Date().toISOString(),
        });
      }
      const resolved = await sessionController.resolveAgent(opts.sessionId);
      if ("error" in resolved) throw resolved.error;
      sessionId = opts.sessionId;
      liveAgent = resolved.agent;
    } else {
      const shortTask = task.replace(/\s+/g, " ").trim().slice(0, 56);
      const created = await createBoundSession(
        agentDef,
        "task",
        `${shortTask}${task.length > 56 ? "…" : ""}`
      );
      sessionId = created.sessionId;
      liveAgent = created.agent;
    }

    const beforeSeq = typeof liveAgent.session.seq === "number"
      ? liveAgent.session.seq + 1
      : typeof liveAgent.session.snapshotEvents === "function"
        ? liveAgent.session.snapshotEvents().length
        : 0;
    let lastObservedReply = "";
    const offSessionEvent = wait && typeof ctx.on === "function"
      ? ctx.on("session/event", (session: SessionLike, ev: any) => {
          if (session?.id !== sessionId) return;
          const text = extractAssistantTextFromEvent(ev);
          if (text) lastObservedReply = text;
        })
      : undefined;

    const promptAbort = new AbortController();
    try {
      await sessionController.prompt(
        {
          sessionId,
          requestId: `dsh-os-agents-${randomUUID()}`,
          content: [{ type: "text", text: task }],
          delivery: "turn",
        },
        opts.signal ?? promptAbort.signal
      );
    } catch (err) {
      try { offSessionEvent?.(); } catch { /* ignore */ }
      throw err;
    }

    if (!wait) {
      try { offSessionEvent?.(); } catch { /* ignore */ }
      return { sessionId };
    }

    const timeoutMs = Math.max(15_000, Math.min(1800_000, (opts.timeoutSec ?? 300) * 1000));
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = (): void => {
      try { liveAgent.cancel("user"); } catch { /* ignore */ }
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      await Promise.race([
        liveAgent.whenIdle(),
        new Promise<void>((resolveTimeout) => {
          timer = setTimeout(() => {
            timedOut = true;
            try { liveAgent.cancel("user"); } catch { /* ignore */ }
            resolveTimeout();
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      try { offSessionEvent?.(); } catch { /* ignore */ }
    }

    if (syncToHost && syncToHost.trim()) {
      await openshell.syncDownload(agentDef, policyPath, syncToHost.trim(), "/workspace");
    }

    const reply = lastObservedReply || extractLastAssistantReply(liveAgent.session, beforeSeq);
    return {
      sessionId,
      reply: reply || (timedOut ? "Task timed out before the agent produced a final summary." : "(Agent completed with no text output.)"),
      timedOut,
    };
  };

  const buildStateSnapshot = async (): Promise<AgentsStateSnapshot> => {
    const [{ healthy, sandboxes, error }, providers] = await Promise.all([
      openshell.listSandboxes(),
      openshell.listProviders(),
    ]);

    const scheduleSvc = safeService<ScheduleServiceLike>(ctx, "schedule");
    const allSchedules: AgentScheduleSummary[] = [];
    if (scheduleSvc?.list) {
      try {
        const res = await scheduleSvc.list({ limit: 200 });
        for (const item of res.items ?? []) {
          const targetSessionId = item?.target?.sessionId;
          let matchedAgentId = targetSessionId ? store.getAgentIdForSession(targetSessionId) : undefined;
          if (!matchedAgentId && typeof item?.prompt === "string") {
            const match = item.prompt.match(
              /invoke_(?:sandbox_)?agent[^a-zA-Z0-9_-]+(?:agent[=:"'\s]+)?([a-z0-9][a-z0-9-]{0,31})/i
            );
            if (match && store.getAgent(match[1])) {
              matchedAgentId = match[1].toLowerCase();
            }
          }
          allSchedules.push({
            id: String(item.id),
            title: String(item.title ?? ""),
            prompt: String(item.prompt ?? ""),
            status: item.status === "paused" || item.status === "ended" ? item.status : "active",
            kind: String(item.kind ?? ""),
            scheduledAt: String(item.scheduledAt ?? ""),
            targetKind: String(item.target?.kind ?? ""),
            targetSessionId,
            agentId: matchedAgentId,
          });
        }
      } catch (err) {
        ctx.logger?.warn?.("[dsh-openshell-agents] Unable to list schedules: %s", String(err));
      }
    }

    const defs = store.listAgents();
    const defById = new Map(defs.map((d) => [d.id, d]));

    const agents: AgentView[] = defs.map((def) => {
      const sbName = sandboxNameFor(def.id);
      const sb = sandboxes.get(sbName);
      return {
        ...def,
        presetId: presetIdForAgent(def.id),
        sandboxName: sbName,
        status: sb ? sb.status : "not-created",
        sandboxPhase: sb?.phase,
        recentSessions: store.listSessionsForAgent(def.id, 6),
        schedules: allSchedules.filter((s) => s.agentId === def.id),
      };
    });

    const sessionMap: Record<string, SessionAgentIdentity> = {};
    for (const binding of store.listAllSessionBindings()) {
      const def = defById.get(binding.agentId);
      if (!def) continue;
      sessionMap[binding.sessionId] = {
        sessionId: binding.sessionId,
        agentId: def.id,
        agentName: def.name,
        sandboxName: sandboxNameFor(def.id),
        networkPreset: def.networkPreset,
        kind: binding.kind,
      };
    }

    return {
      agents,
      sessionMap,
      providers,
      mcpServers: listMcpServers(),
      defaultWorkspace: resolveDefaultHostWorkspace(ctx).cwd,
      baseImage: openshell.baseImage,
      openshellHealthy: healthy,
      openshellError: error,
    };
  };

  // Register collision-free, concurrency-safe tools for discovering & invoking isolated OpenShell specialist Agents.
  const offTools: (() => void)[] = [];
  if (ctx.tools?.register) {
    offTools.push(
      ctx.tools.register({
        name: "list_sandbox_agents",
        description:
          "List persistent specialist Agents backed by isolated OpenShell sandboxes (/workspace), including their IDs, display names, sandbox names, roles, runtime status, network policies, and autonomy modes. Call this before calling invoke_sandbox_agent.",
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        environment: "independent",
        isConcurrencySafe: () => true,
        output: {
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              agents: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    id: { type: "string" },
                    name: { type: "string" },
                    sandboxName: { type: "string" },
                    description: { type: "string" },
                    status: { type: "string" },
                    networkPreset: { type: "string" },
                    autoApprove: { type: "boolean" },
                  },
                  required: ["id", "name", "sandboxName", "description", "status", "networkPreset", "autoApprove"],
                },
              },
            },
            required: ["agents"],
          },
          render: (_args: unknown, value: any) => {
            const list = Array.isArray(value?.agents) ? value.agents : [];
            if (list.length === 0) {
              return [{ type: "text", text: "No specialist sandbox Agents are configured yet. Create one in the Agents sidebar view." }];
            }
            const lines = list.map(
              (a: any) =>
                `- ${a.id} (${a.name}, sandbox ${a.sandboxName}) [${a.status}, net:${a.networkPreset}, autoApprove:${a.autoApprove}]: ${a.description || "No description"}`
            );
            return [{ type: "text", text: `Available specialist sandbox Agents:\n${lines.join("\n")}` }];
          },
        },
        execute: async () => {
          const snap = await buildStateSnapshot();
          return {
            agents: snap.agents.map((a) => ({
              id: a.id,
              name: a.name,
              sandboxName: a.sandboxName,
              description: a.description,
              status: a.status,
              networkPreset: a.networkPreset,
              autoApprove: a.autoApprove,
            })),
          };
        },
      })
    );

    offTools.push(
      ctx.tools.register({
        name: "invoke_sandbox_agent",
        description:
          "Delegate a task to a configured specialist Agent inside its own isolated OpenShell sandbox (/workspace with Node 24, Python 3/uv, Go, git, gh, ripgrep). Concurrency-safe: you may call this in parallel across multiple distinct specialist Agents to run a multi-agent team concurrently. Automatically wakes the sandbox, runs to completion in a tracked Session, and returns its final reply and Session ID.",
        parameters: {
          type: "object",
          properties: {
            agent: {
              type: "string",
              description: "The ID (slug) or display name of the specialist Agent to invoke (call list_sandbox_agents first if unsure).",
            },
            task: {
              type: "string",
              description: "Clear instructions describing what the Agent should accomplish inside its isolated /workspace.",
            },
            sessionId: {
              type: "string",
              description: "Optional existing Session ID belonging to this Agent to continue instead of starting a new Session.",
            },
            syncFromHost: {
              type: "string",
              description: "Optional absolute host directory or file path to copy into /workspace before running the task.",
            },
            syncToHost: {
              type: "string",
              description: "Optional absolute host directory path to download /workspace deliverables into after completion.",
            },
            timeoutSeconds: {
              type: "integer",
              description: "Optional timeout in seconds (15–1800, default 300).",
            },
          },
          required: ["agent", "task"],
          additionalProperties: false,
        },
        environment: "independent",
        isConcurrencySafe: () => true,
        output: {
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              ok: { type: "boolean" },
              agentId: { type: "string" },
              agentName: { type: "string" },
              sandboxName: { type: "string" },
              sessionId: { type: "string" },
              reply: { type: "string" },
              timedOut: { type: "boolean" },
            },
            required: ["ok", "agentId", "agentName", "sandboxName", "sessionId", "reply", "timedOut"],
          },
          render: (_args: unknown, value: any) => [
            {
              type: "text",
              text: `[Agent: ${value.agentName} (${value.agentId}) | Sandbox: ${value.sandboxName} | Session: ${value.sessionId}${value.timedOut ? " | TIMED OUT" : ""}]\n\n${value.reply}`,
            },
          ],
        },
        execute: async (rawArgs: any, exec: any) => {
          const agentQuery = String(rawArgs?.agent ?? "").trim();
          const task = String(rawArgs?.task ?? "").trim();
          if (!agentQuery) throw new Error("Missing required argument: agent");
          if (!task) throw new Error("Missing required argument: task");

          const def = store.getAgent(agentQuery);
          if (!def) {
            const available = store.listAgents().map((a) => a.id).join(", ");
            throw new Error(`Unknown specialist agent "${agentQuery}". Available agents: ${available || "(none)"}`);
          }

          const callerSessionId = exec?.agent?.id;
          if (callerSessionId && store.getAgentIdForSession(callerSessionId) === def.id) {
            throw new Error(`Agent "${def.id}" cannot recursively invoke itself; execute the task directly in /workspace.`);
          }

          const result = await runAutonomousTask({
            agentDef: def,
            task,
            sessionId: typeof rawArgs?.sessionId === "string" && rawArgs.sessionId.trim() ? rawArgs.sessionId.trim() : undefined,
            syncFromHost: typeof rawArgs?.syncFromHost === "string" ? rawArgs.syncFromHost : undefined,
            syncToHost: typeof rawArgs?.syncToHost === "string" ? rawArgs.syncToHost : undefined,
            timeoutSec: typeof rawArgs?.timeoutSeconds === "number" ? rawArgs.timeoutSeconds : 300,
            signal: exec?.signal,
            wait: true,
          });

          return {
            ok: !result.timedOut,
            agentId: def.id,
            agentName: def.name,
            sandboxName: sandboxNameFor(def.id),
            sessionId: result.sessionId,
            reply: result.reply ?? "",
            timedOut: Boolean(result.timedOut),
          };
        },
      })
    );
  }

  const wrapHandler = (fn: (req: Request) => Promise<unknown>, isMutation = false) => {
    return async (req: Request): Promise<Response> => {
      if (isMutation) {
        const denied = validateMutationRequest(req);
        if (denied) return denied;
      }
      try {
        const data = await fn(req);
        return jsonResponse(200, { ok: true, data });
      } catch (err: any) {
        const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
        return jsonResponse(status, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };
  };

  const routes: ConnectionFetchRegistration[] = [
    {
      path: `${API_PREFIX}/state`,
      methods: ["GET"],
      fetch: wrapHandler(async () => buildStateSnapshot(), false),
    },
    {
      path: `${API_PREFIX}/create`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<CreateAgentInput>(req);
        const { agent, policyPath } = await store.createAgent(body);
        try {
          await openshell.lintPolicy(policyPath);
        } catch (err) {
          await store.deleteAgent(agent.id);
          throw err;
        }
        registerEnvironmentForAgent(agent);
        await registerPresetForAgent(agent, store.listAgents().length);
        notifyPresetsUpdated();
        if (body.startNow) {
          try {
            await openshell.ensureRunning(agent, policyPath);
          } catch (err) {
            unregisterEnvironmentForAgent(agent.id);
            await unregisterPresetForAgent(agent.id);
            await store.deleteAgent(agent.id);
            notifyPresetsUpdated();
            throw err;
          }
        }
        return { agent: store.getAgent(agent.id) ?? agent, state: await buildStateSnapshot() };
      }, true),
    },
    {
      path: `${API_PREFIX}/update`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<UpdateAgentInput>(req);
        const { agent, policyPath, policyChanged } = await store.updateAgent(body);
        await openshell.lintPolicy(policyPath);
        registerEnvironmentForAgent(agent);
        await registerPresetForAgent(agent);
        notifyPresetsUpdated();
        refreshLiveAgentsMcp(agent.id);
        if (policyChanged) {
          await openshell.applyPolicyIfExists(agent.id, policyPath);
        }
        return { agent, state: await buildStateSnapshot() };
      }, true),
    },
    {
      path: `${API_PREFIX}/delete`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<{ id?: string }>(req);
        const id = String(body.id ?? "").trim();
        if (!id) throw new Error("Agent id is required.");
        unregisterEnvironmentForAgent(id);
        await unregisterPresetForAgent(id);
        await openshell.deleteSandbox(id).catch((err) => {
          ctx.logger?.warn?.("[dsh-openshell-agents] Sandbox cleanup warning for %s: %s", id, String(err));
        });
        await store.deleteAgent(id);
        notifyPresetsUpdated();
        return { deleted: id, state: await buildStateSnapshot() };
      }, true),
    },
    {
      path: `${API_PREFIX}/lifecycle`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<{ id?: string; action?: AgentLifecycleAction }>(req);
        const id = String(body.id ?? "").trim();
        const def = store.getAgent(id);
        if (!def) throw new Error(`Agent "${id}" not found.`);
        const policyPath = await store.writePolicyFile(def);

        switch (body.action) {
          case "wake":
            await openshell.ensureRunning(def, policyPath);
            registerEnvironmentForAgent(def);
            break;
          case "sleep":
            unregisterEnvironmentForAgent(def.id);
            await openshell.sleepSandbox(def.id);
            registerEnvironmentForAgent(def);
            break;
          case "stop":
            unregisterEnvironmentForAgent(def.id);
            await openshell.stopSandbox(def.id);
            registerEnvironmentForAgent(def);
            break;
          case "reset":
            unregisterEnvironmentForAgent(def.id);
            await openshell.resetSandbox(def, policyPath);
            registerEnvironmentForAgent(def);
            break;
          default:
            throw new Error(`Unsupported lifecycle action: ${String(body.action)}`);
        }
        return { action: body.action, id: def.id, state: await buildStateSnapshot() };
      }, true),
    },
    {
      path: `${API_PREFIX}/chat`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<{ id?: string; title?: string; initialPrompt?: string }>(req);
        const id = String(body.id ?? "").trim();
        const def = store.getAgent(id);
        if (!def) throw new Error(`Agent "${id}" not found.`);
        const { sessionId } = await createBoundSession(def, "chat", body.title);
        if (body.initialPrompt && body.initialPrompt.trim()) {
          const sessionController = safeService<SessionControllerLike>(ctx, "sessionController");
          await sessionController?.prompt(
            {
              sessionId,
              requestId: `dsh-os-agents-chat-${randomUUID()}`,
              content: [{ type: "text", text: body.initialPrompt.trim() }],
              delivery: "turn",
            },
            lifetime.signal
          );
        }
        return { sessionId, agentId: def.id, presetId: presetIdForAgent(def.id), state: await buildStateSnapshot() };
      }, true),
    },
    {
      path: `${API_PREFIX}/team-chat`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<CreateTeamChatInput>(req);
        const sessionController = safeService<SessionControllerLike>(ctx, "sessionController");
        if (!sessionController) throw new Error("Session controller is not available yet.");

        const memberIds = [...new Set((body.memberAgentIds ?? []).map((s) => String(s).trim()).filter(Boolean))];
        for (const mid of memberIds) {
          if (!store.getAgent(mid)) throw new Error(`Unknown team specialist agent "${mid}".`);
        }

        const leadDef = body.leadAgentId?.trim() ? store.getAgent(body.leadAgentId.trim()) : undefined;
        if (body.leadAgentId?.trim() && !leadDef) {
          throw new Error(`Unknown lead agent "${body.leadAgentId}".`);
        }

        const teamTitle = (body.title?.trim() || (leadDef ? `Team: ${leadDef.name}` : "Agent Team")).slice(0, 100);
        const sessionId = `team-${randomUUID().slice(0, 8)}`;

        pendingTeamRosters.set(sessionId, memberIds);
        if (leadDef) pendingBindings.set(sessionId, leadDef.id);

        try {
          await store.setTeamRoster(sessionId, {
            memberAgentIds: memberIds,
            title: teamTitle,
            createdAt: new Date().toISOString(),
          });

          const defWs = resolveDefaultHostWorkspace(ctx);
          const presetId = leadDef ? presetIdForAgent(leadDef.id) : undefined;
          if (leadDef) {
            await store.bindSession({
              sessionId,
              agentId: leadDef.id,
              kind: "team",
              title: teamTitle,
              createdAt: new Date().toISOString(),
            });
          }

          const createReq = defWs.workspaceId
            ? { sessionId, workspaceId: defWs.workspaceId, ...(presetId ? { agentPreset: presetId } : {}) }
            : { sessionId, cwd: defWs.cwd, ...(presetId ? { agentPreset: presetId } : {}) };

          const created = await sessionController.create(createReq);
          const resolved = await sessionController.resolveAgent(created.sessionId);
          if ("error" in resolved) throw resolved.error;

          const teamSvc = safeService<AgentTeamServiceLike>(ctx, "agentTeams");
          if (teamSvc?.setEnabled) {
            await teamSvc.setEnabled(resolved.agent, true, lifetime.signal);
          }

          await sessionController.rename({ sessionId: created.sessionId, title: teamTitle }).catch(() => {});

          if (body.goal && body.goal.trim()) {
            await sessionController.prompt(
              {
                sessionId: created.sessionId,
                requestId: `dsh-os-agents-team-${randomUUID()}`,
                content: [{ type: "text", text: body.goal.trim() }],
                delivery: "turn",
              },
              lifetime.signal
            );
          }

          return {
            sessionId: created.sessionId,
            teamEnabled: Boolean(teamSvc?.isEnabled?.(resolved.agent)),
            leadAgentId: leadDef?.id,
            memberAgentIds: memberIds,
            state: await buildStateSnapshot(),
          };
        } finally {
          pendingTeamRosters.delete(sessionId);
          pendingBindings.delete(sessionId);
        }
      }, true),
    },
    {
      path: `${API_PREFIX}/run`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<{
          id?: string;
          task?: string;
          syncFromHost?: string;
          syncToHost?: string;
          wait?: boolean;
          timeoutSec?: number;
        }>(req);
        const id = String(body.id ?? "").trim();
        const task = String(body.task ?? "").trim();
        const def = store.getAgent(id);
        if (!def) throw new Error(`Agent "${id}" not found.`);
        if (!task) throw new Error("Task prompt is required.");
        const res = await runAutonomousTask({
          agentDef: def,
          task,
          syncFromHost: body.syncFromHost,
          syncToHost: body.syncToHost,
          wait: body.wait === true,
          timeoutSec: body.timeoutSec,
          signal: lifetime.signal,
        });
        return { ...res, agentId: def.id, state: await buildStateSnapshot() };
      }, true),
    },
    {
      path: `${API_PREFIX}/schedule`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<CreateAgentScheduleInput>(req);
        const def = store.getAgent(String(body.id ?? "").trim());
        if (!def) throw new Error(`Agent "${body.id}" not found.`);
        const scheduleSvc = safeService<ScheduleServiceLike>(ctx, "schedule");
        if (!scheduleSvc?.create) throw new Error("DSH Schedule service is not active.");
        const title = String(body.title ?? "").trim();
        const prompt = String(body.prompt ?? "").trim();
        if (!title) throw new Error("Schedule title is required.");
        if (!prompt) throw new Error("Schedule prompt is required.");

        const timing = toScheduleTiming(body.timing);
        if (body.mode === "persistent") {
          let sessionId = def.defaultSessionId;
          if (!sessionId || store.getAgentIdForSession(sessionId) !== def.id) {
            const created = await createBoundSession(def, "schedule", `${def.name} (Scheduled)`);
            sessionId = created.sessionId;
            await store.setDefaultSession(def.id, sessionId);
          }
          const createdTask = await scheduleSvc.create({
            title,
            prompt,
            timing,
            target: { kind: "session", sessionId },
          });
          return { task: createdTask, sessionId, state: await buildStateSnapshot() };
        }

        const wrappedPrompt = [
          `Run this scheduled task using the specialist sandbox Agent "${def.id}" (${def.name}).`,
          `Call the \`invoke_sandbox_agent\` tool with \`agent: "${def.id}"\` and pass the task instructions below verbatim, then summarize the Agent's outcome:`,
          "",
          prompt,
        ].join("\n");
        const createdTask = await scheduleSvc.create({
          title,
          prompt: wrappedPrompt,
          timing,
          target: { kind: "new", create: { cwd: resolveDefaultHostWorkspace(ctx).cwd } },
        });
        return { task: createdTask, state: await buildStateSnapshot() };
      }, true),
    },
    {
      path: `${API_PREFIX}/sync`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<{
          id?: string;
          direction?: "upload" | "download";
          hostPath?: string;
          sandboxPath?: string;
        }>(req);
        const def = store.getAgent(String(body.id ?? "").trim());
        if (!def) throw new Error(`Agent "${body.id}" not found.`);
        const hostPath = String(body.hostPath ?? def.hostSyncPath ?? "").trim();
        if (!hostPath) throw new Error("Host folder path is required.");
        const sandboxPath = String(body.sandboxPath || "/workspace").trim();
        const policyPath = await store.writePolicyFile(def);

        if (body.direction === "upload") {
          await openshell.syncUpload(def, policyPath, hostPath, sandboxPath);
        } else if (body.direction === "download") {
          await openshell.syncDownload(def, policyPath, hostPath, sandboxPath);
        } else {
          throw new Error('Sync direction must be "upload" or "download".');
        }
        return { direction: body.direction, hostPath, sandboxPath };
      }, true),
    },
    {
      path: `${API_PREFIX}/logs`,
      methods: ["GET"],
      fetch: wrapHandler(async (req) => {
        const url = new URL(req.url);
        const id = url.searchParams.get("id")?.trim() ?? "";
        const tail = Number(url.searchParams.get("tail") || "80");
        const def = store.getAgent(id);
        if (!def) throw new Error(`Agent "${id}" not found.`);
        const logs = await openshell.getLogs(def.id, Number.isFinite(tail) ? tail : 80);
        return { id: def.id, logs };
      }, false),
    },
  ];

  let routeDisposers: (() => void)[] = [];
  const registerConnectionRoutes = (connCtx: HostContext): void => {
    const fetchReg = safeService<HostContext["connection"]>(connCtx, "connection")?.fetch;
    if (!fetchReg?.register) return;
    if (routeDisposers.length > 0) return;
    routeDisposers = routes.map((route) =>
      fetchReg.register({
        path: route.path,
        methods: route.methods,
        requestBody: route.requestBody ?? "buffered",
        fetch: route.fetch,
      })
    );
    ctx.logger?.info?.("[dsh-openshell-agents] Registered %d authenticated API routes under %s", routeDisposers.length, API_PREFIX);
  };

  if (safeService<HostContext["connection"]>(ctx, "connection")?.fetch?.register) {
    registerConnectionRoutes(ctx);
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["connection"], (connScope) => {
      registerConnectionRoutes(connScope);
    });
  }

  return () => {
    lifetime.abort();
    liveBoundAgents.clear();
    try { offAgentCreated?.(); } catch { /* ignore */ }
    try { offMcpStatus?.(); } catch { /* ignore */ }
    try { offPresetSelected?.(); } catch { /* ignore */ }
    for (const off of offTools) {
      try { off(); } catch { /* ignore */ }
    }
    for (const off of envDisposers.values()) {
      try { off(); } catch { /* ignore */ }
    }
    envDisposers.clear();
    for (const off of presetDisposers.values()) {
      void off().catch(() => {});
    }
    presetDisposers.clear();
    for (const off of routeDisposers) {
      try { off(); } catch { /* ignore */ }
    }
    routeDisposers = [];
  };
}
