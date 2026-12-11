import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type {
  AgentLike,
  AgentPresetRegistryLike,
  AgentTeamServiceLike,
  ConnectionFetchRegistration,
  EnvironmentTransport,
  HostContext,
  LlmCatalogLike,
  McpManagerServiceLike,
  ScheduleServiceLike,
  SessionControllerLike,
  SessionLike,
  WorkspaceEntityLike,
  WorkspaceRegistryLike,
} from "./host-types.js";
import { DEFAULT_BASE_IMAGE, OpenShellManager } from "./openshell.js";
import { DEV_PRESET_DOMAINS } from "./policy.js";
import {
  agentIdFromPreset,
  buildPresetPluginsForPersona,
  presetIdForAgent,
  resolveWebAppBaseUrl,
} from "./preset.js";
import {
  AgentStore,
  canonicalizeWorkspacePath,
  isManagedOpenShellSandboxName,
  resolveEffectiveSessionPolicy,
} from "./store.js";
import { WorkspaceSyncEngine } from "./sync.js";
import type {
  AgentPersona,
  AgentPersonaView,
  AgentScheduleSummary,
  AgentsStateSnapshot,
  CreateAgentScheduleInput,
  CreatePersonaInput,
  CreateTeamChatInput,
  McpAccessMode,
  McpApprovalMode,
  McpServerSummary,
  ModelOption,
  ScheduleTimingInput,
  SessionRuntimeIdentity,
  UpdatePersonaInput,
  UpdateWorkspaceSandboxInput,
  WorkspaceLifecycleAction,
  WorkspaceSandboxConfig,
  WorkspaceSandboxView,
} from "./types.js";

export const name = "dsh-openshell-agents";
export const inject = ["environments", "toolEnvironments", "tools", "agents", "sessions", "subprocess"];

const API_PREFIX = "/api/dsh-openshell-agents";
const CLIENT_MARKER_HEADER = "x-dsh-openshell-agents";
const MAX_BODY_BYTES = 1 << 20;
const MUTATING_TOOLS = new Set(["bash", "write", "edit", "apply_patch", "run_code"]);
const MCP_RESOURCE_TOOLS = new Set([
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
]);

function normalizeMcpServerSegment(serverName: string): string {
  return serverName.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function mcpServerFromToolName(
  toolName: string,
  knownServers: readonly string[] = []
): string | undefined {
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
  const sepIdx = rest.indexOf("__");
  return sepIdx > 0 ? rest.slice(0, sepIdx) : rest || undefined;
}

function isMcpToolName(toolName: string): boolean {
  return toolName.startsWith("mcp__") || MCP_RESOURCE_TOOLS.has(toolName);
}

function checkEffectiveMcpPermission(
  policy: { mcpAccess: McpAccessMode; mcpServers: readonly string[] },
  ownerLabel: string,
  toolName: string,
  args: Record<string, unknown> | undefined,
  knownServers: readonly string[]
): { allowed: boolean; serverName?: string; reason?: string } {
  if (MCP_RESOURCE_TOOLS.has(toolName)) {
    if (policy.mcpAccess === "none") {
      return {
        allowed: false,
        reason: `MCP access is disabled for ${ownerLabel}. Enable MCP connectors in Sandbox or Persona settings.`,
      };
    }
    if (policy.mcpAccess === "selected") {
      if (policy.mcpServers.length === 0) {
        return {
          allowed: false,
          reason: `No MCP servers are delegated to ${ownerLabel}.`,
        };
      }
      const requestedServer = typeof args?.server === "string" ? args.server.trim() : "";
      if (requestedServer && !policy.mcpServers.includes(requestedServer)) {
        return {
          allowed: false,
          serverName: requestedServer,
          reason: `MCP server "${requestedServer}" is not delegated to ${ownerLabel}.`,
        };
      }
    }
    return { allowed: true };
  }

  if (!toolName.startsWith("mcp__")) return { allowed: true };
  const serverName = mcpServerFromToolName(toolName, knownServers);
  if (policy.mcpAccess === "all") return { allowed: true, serverName };
  if (policy.mcpAccess === "none") {
    return {
      allowed: false,
      serverName,
      reason: `MCP access is disabled for ${ownerLabel}.`,
    };
  }
  if (serverName && policy.mcpServers.includes(serverName)) {
    return { allowed: true, serverName };
  }
  return {
    allowed: false,
    serverName,
    reason: `MCP server "${serverName ?? "unknown"}" is not delegated to ${ownerLabel}.`,
  };
}

function describeMcpPolicy(policy: {
  mcpAccess: McpAccessMode;
  mcpServers: readonly string[];
  mcpApproval: McpApprovalMode;
}): string {
  if (policy.mcpAccess === "none") return "None (no external host MCP connectors delegated).";
  const approval = policy.mcpApproval === "auto" ? "auto-approved" : "requires user approval";
  if (policy.mcpAccess === "all") return `All enabled host MCP servers (${approval}).`;
  if (policy.mcpServers.length === 0) return "Selected servers (none currently selected).";
  return `Delegated host MCP servers [${policy.mcpServers.join(", ")}] (${approval}).`;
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
  const contentType = String(req.headers.get("content-type") || "")
    .split(";", 1)[0]
    .trim()
    .toLowerCase();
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

function listRegisteredHostWorkspaces(ctx: HostContext): WorkspaceEntityLike[] {
  const registry = safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry");
  if (!registry || typeof registry.list !== "function") return [];
  return [...registry.list()].filter((ws) => !ws.path.includes("/.dsh/agents/workspaces/"));
}

function resolveDefaultHostWorkspace(ctx: HostContext): {
  workspaceId?: string;
  cwd: string;
  title: string;
} {
  const all = listRegisteredHostWorkspaces(ctx);
  if (all[0]) {
    const cwd = canonicalizeWorkspacePath(all[0].path);
    return {
      workspaceId: all[0].id,
      cwd,
      title: all[0].title || basename(cwd) || "default-workspace",
    };
  }
  const fallback = canonicalizeWorkspacePath(
    join(homedir(), "Documents", "deepseek-harness", "default-workspace")
  );
  return { cwd: fallback, title: basename(fallback) || "default-workspace" };
}

function describeNetworkPolicy(ws: WorkspaceSandboxConfig): string {
  if (ws.networkPreset === "offline") {
    return "Offline (no outbound network access from shell/tools inside /workspace; host web tools remain available if enabled).";
  }
  const modeLabel = ws.networkAccess === "full" ? "full HTTPS" : "read-only REST";
  if (ws.networkPreset === "dev") {
    const extra = ws.customDomains.length ? ` + ${ws.customDomains.join(", ")}` : "";
    return `Developer packages & Git (${modeLabel}): ${DEV_PRESET_DOMAINS.slice(0, 5).join(", ")}, npm, PyPI, Go proxy${extra}.`;
  }
  if (ws.networkPreset === "research") {
    const extra = ws.customDomains.length ? ` + ${ws.customDomains.join(", ")}` : "";
    return `Developer + Research docs (${modeLabel}): GitHub, npm, PyPI, Go, Wikipedia, arXiv, HuggingFace, MDN, docs${extra}.`;
  }
  return `Custom allowlist (${modeLabel}): ${ws.customDomains.join(", ") || "none"}.`;
}

function buildRuntimeSystemSection(
  ws: WorkspaceSandboxConfig,
  persona: AgentPersona | undefined,
  effective: {
    autoApprove: boolean;
    mcpAccess: McpAccessMode;
    mcpServers: string[];
    mcpApproval: McpApprovalMode;
  },
  sandboxCwd: string
): string {
  const sections: string[] = [
    [
      `Workspace OpenShell environment (${ws.sandboxName} — "${ws.title}"):`,
      `- Active container directory: \`${sandboxCwd}\` (backed by persistent \`/workspace\`, automatically synced with host workspace \`${ws.workspacePath}\`).`,
      "- Toolchain: Node.js 24, Python 3 (pip + uv), Go, git, GitHub CLI (`gh`), ripgrep (`rg`), jq, sqlite3, build-essential.",
      `- Network policy: ${describeNetworkPolicy(ws)}`,
      `- MCP connectors: ${describeMcpPolicy(effective)}`,
      "- File tools (`read`, `write`, `edit`, `glob`, `grep`) and `bash` execute inside this OpenShell sandbox.",
    ].join("\n"),
  ];
  if (persona?.instructions) {
    sections.push(`Specialist instructions (${persona.name}):\n${persona.instructions}`);
  }
  return sections.join("\n\n");
}

function buildTeamRosterPrompt(
  ws: WorkspaceSandboxConfig,
  members: readonly AgentPersona[]
): string {
  const lines =
    members.length > 0
      ? members.map(
          (m) =>
            `- \`${m.id}\` (**${m.name}**): ${m.description || "Specialist persona"}`
        )
      : ["(Call `list_workspace_agents` to inspect available specialist personas.)"];
  return [
    `You are coordinating a multi-agent team inside Workspace "${ws.title}" (OpenShell sandbox \`${ws.sandboxName}\`, working directory \`/workspace\`).`,
    "You have access to BOTH:",
    "1. Native DSH **Agent Teams** (`team_task_create`, `team_task_list`, `team_task_update`, `subagent`, `subagent_fork`, `send_message`, `wait_agent`) — all subagents share this Workspace's OpenShell sandbox.",
    "2. Parallel **Specialist Personas** via `list_workspace_agents` and `invoke_workspace_agent` (concurrency-safe: call in parallel across multiple specialists; pass `isolateWorktree: true` when parallel writers might touch overlapping git files).",
    "",
    "Assigned specialist personas for this team:",
    ...lines,
    "",
    "Use the Shared Tasks board to track work and run independent specialist personas in parallel.",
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
  const snapshot =
    typeof session.snapshotEvents === "function"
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

  const sync = new WorkspaceSyncEngine({
    manifestPathForKey: (key) => store.syncManifestPathFor(key),
    onSynced: async (wsPath, ts) => {
      await store.markWorkspaceSynced(wsPath, ts);
    },
    logger: ctx.logger,
  });

  const openshell = new OpenShellManager({
    baseImage: DEFAULT_BASE_IMAGE,
    logger: ctx.logger,
    onBeforeAutoSleep: async (sandboxName) => {
      const ws = store.getWorkspaceBySandboxName(sandboxName);
      if (ws) {
        await sync.syncAfterTurn(ws).catch(() => {});
      }
    },
  });
  openshell.startIdleWatchdog();

  const webAppBaseUrl = resolveWebAppBaseUrl();
  const envDisposers = new Map<string, () => void>();
  const presetDisposers = new Map<string, () => Promise<void>>();
  const pendingSessionMeta = new Map<
    string,
    {
      workspacePath: string;
      workspaceId?: string;
      agentId?: string;
      sandboxCwd?: string;
      kind?: "chat" | "task" | "schedule" | "team";
    }
  >();
  const pendingTeamRosters = new Map<string, string[]>();
  const liveAgentCleanup = new WeakMap<AgentLike, (() => void)[]>();
  const liveBoundSessions = new Map<
    string,
    {
      agent: AgentLike;
      workspaceKey: string;
      workspacePath: string;
      sandboxName: string;
      personaId?: string;
      sandboxCwd: string;
      refreshPolicyAndMcp: () => void;
      ensureEnvironmentSelected: () => Promise<void>;
    }
  >();
  const turnReleases = new Map<string, () => void>();
  const postSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const lifetime = new AbortController();

  const scheduleDebouncedPostSync = (ws: WorkspaceSandboxConfig, delayMs = 450): void => {
    const existing = postSyncTimers.get(ws.key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      postSyncTimers.delete(ws.key);
      const latest = store.getWorkspaceByPath(ws.workspacePath) ?? ws;
      void sync.syncAfterTurn(latest).catch(() => {});
    }, delayMs);
    if (typeof timer.unref === "function") timer.unref();
    postSyncTimers.set(ws.key, timer);
  };

  const listMcpServers = (): McpServerSummary[] => {
    const mgr = safeService<McpManagerServiceLike>(ctx, "mcpManager");
    if (!mgr?.list) return [];
    try {
      return mgr.list().map((entry) => ({
        name: entry.name,
        configured: Boolean(entry.configured),
        state: String(entry.status?.state ?? "unknown"),
        toolCount: typeof entry.status?.toolCount === "number" ? entry.status.toolCount : 0,
        error:
          typeof entry.status?.lastError === "string" && entry.status.lastError
            ? entry.status.lastError
            : undefined,
      }));
    } catch {
      return [];
    }
  };

  const knownMcpServerNames = (): string[] => listMcpServers().map((s) => s.name);

  const refreshLiveSessions = (filter?: { workspaceKey?: string; personaId?: string }): void => {
    for (const [sessionId, entry] of [...liveBoundSessions.entries()]) {
      if (ctx.agents?.get && ctx.agents.get(sessionId) !== entry.agent) {
        liveBoundSessions.delete(sessionId);
        continue;
      }
      if (filter?.workspaceKey && entry.workspaceKey !== filter.workspaceKey) continue;
      if (filter?.personaId && entry.personaId !== filter.personaId) continue;
      try {
        entry.refreshPolicyAndMcp();
      } catch (err) {
        ctx.logger?.warn?.(
          "[dsh-openshell-agents] Failed refreshing policy/MCP scope on %s: %s",
          sessionId,
          String(err)
        );
      }
    }
  };

  const notifyPresetsUpdated = (): void => {
    try {
      ctx.emit?.("settings/document-updated", "settings.agentPreset");
    } catch {
      /* ignore */
    }
  };

  const cleanupLegacyAgentWorkspaces = async (): Promise<void> => {
    const wsRegistry = safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry");
    if (!wsRegistry) return;
    for (const ws of [...wsRegistry.list()]) {
      if (ws.path.includes("/.dsh/agents/workspaces/")) {
        await wsRegistry.delete(ws.id).catch(() => {});
      }
    }
  };

  const ensureEnvironmentRegisteredForWorkspace = (ws: WorkspaceSandboxConfig): void => {
    if (envDisposers.has(ws.sandboxName)) return;
    const environments = ctx.environments;
    if (!environments) return;

    const transport: EnvironmentTransport = {
      open: async (openContext) => {
        const latest = store.getWorkspaceByPath(ws.workspacePath) ?? ws;
        const policyPath = await store.writeWorkspacePolicyFile(latest);
        return openshell.openDaemonChannel(ctx, latest, policyPath, openContext, {
          onBeforeServe: async () => {
            await sync.syncBeforeTurn(latest);
          },
        });
      },
    };
    const dispose = environments.register(
      {
        handle: environments.handle(ws.sandboxName),
        displayName: `${ws.title} (${ws.sandboxName})`,
      },
      transport
    );
    envDisposers.set(ws.sandboxName, dispose);
  };

  for (const ws of store.listWorkspaces()) {
    ensureEnvironmentRegisteredForWorkspace(ws);
  }

  const syncRegistryWorkspacesIntoStore = async (): Promise<WorkspaceSandboxConfig[]> => {
    const hostWorkspaces = listRegisteredHostWorkspaces(ctx);
    const out: WorkspaceSandboxConfig[] = [];
    for (const hostWs of hostWorkspaces) {
      const { workspace } = await store.ensureWorkspace({
        workspacePath: hostWs.path,
        workspaceId: hostWs.id,
        title: hostWs.title,
      });
      ensureEnvironmentRegisteredForWorkspace(workspace);
      out.push(workspace);
    }
    for (const extra of store.listWorkspaces()) {
      if (!out.some((w) => w.key === extra.key)) {
        ensureEnvironmentRegisteredForWorkspace(extra);
        out.push(extra);
      }
    }
    return out;
  };

  const registerPresetForPersona = async (persona: AgentPersona, orderIndex = 0): Promise<void> => {
    const prev = presetDisposers.get(persona.id);
    if (prev) {
      presetDisposers.delete(persona.id);
      await prev().catch(() => {});
    }
    const baseCtx = typeof ctx.extend === "function" ? ctx.extend({ baseUrl: webAppBaseUrl }) : ctx;
    const registry = safeService<AgentPresetRegistryLike>(baseCtx, "agentPresets");
    if (!registry?.register) return;

    const descParts = [persona.description || "Specialist agent persona"];
    try {
      const dispose = await registry.register({
        id: presetIdForAgent(persona.id),
        name: persona.name,
        description: descParts.join(" — "),
        order: 50 + orderIndex,
        plugins: buildPresetPluginsForPersona(persona, webAppBaseUrl),
      });
      presetDisposers.set(persona.id, dispose);
    } catch (err) {
      ctx.logger?.warn?.(
        "[dsh-openshell-agents] Persona preset registration failed for %s: %s",
        persona.id,
        String(err)
      );
    }
  };

  const unregisterPresetForPersona = async (personaId: string): Promise<void> => {
    const prev = presetDisposers.get(personaId);
    if (!prev) return;
    presetDisposers.delete(personaId);
    await prev().catch(() => {});
  };

  const syncAllPersonaPresets = async (): Promise<void> => {
    const list = store.listPersonas();
    for (let i = 0; i < list.length; i++) {
      await registerPresetForPersona(list[i], i);
    }
    notifyPresetsUpdated();
  };

  if (safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry")) {
    await cleanupLegacyAgentWorkspaces();
    await syncRegistryWorkspacesIntoStore();
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["workspaceRegistry"], () => {
      void cleanupLegacyAgentWorkspaces().then(() => syncRegistryWorkspacesIntoStore());
    });
  }

  if (safeService<AgentPresetRegistryLike>(ctx, "agentPresets")) {
    await syncAllPersonaPresets();
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["agentPresets"], () => {
      void syncAllPersonaPresets();
    });
  }

  // --- Persona model selection ---

  let modelCache: { at: number; options: ModelOption[] } | undefined;

  /** Models that DSH advertises, in provider order. Cached for one minute. */
  const listModelOptions = async (): Promise<ModelOption[]> => {
    if (modelCache && Date.now() - modelCache.at < 60_000) return modelCache.options;
    const llm = safeService<LlmCatalogLike>(ctx, "llm");
    const providers = (() => {
      try {
        return llm?.listProviders?.() ?? [];
      } catch {
        return [];
      }
    })();
    const perProvider = await Promise.all(
      providers.map(async (p) => {
        const providerId = String(p?.id ?? "").trim();
        if (!providerId || !llm?.listModels) return [] as ModelOption[];
        try {
          const models = await Promise.race([
            llm.listModels(providerId),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 5000)),
          ]);
          return models.map((m) => ({
            provider: providerId,
            model: String(m.id),
            name: String(m.name || m.id),
            providerName: (() => {
              const label = String(p.name || p.displayName || providerId);
              return label === label.toLowerCase() ? label.charAt(0).toUpperCase() + label.slice(1) : label;
            })(),
          }));
        } catch (err) {
          ctx.logger?.debug?.(
            "[dsh-openshell-agents] Model list for provider %s unavailable: %s",
            providerId,
            String(err)
          );
          return [] as ModelOption[];
        }
      })
    );
    const options = perProvider.flat();
    modelCache = { at: Date.now(), options };
    return options;
  };

  const currentDefaultModel = (options: readonly ModelOption[]): ModelOption | undefined => {
    try {
      const sel = safeService<NonNullable<HostContext["agentDefaultModel"]>>(ctx, "agentDefaultModel")?.currentSelection();
      if (!sel?.provider || !sel?.model) return undefined;
      return (
        options.find((o) => o.provider === sel.provider && o.model === sel.model) ?? {
          provider: sel.provider,
          model: sel.model,
          name: sel.model,
        }
      );
    } catch {
      return undefined;
    }
  };

  type ModelSel = { provider: string; model: string; reasoningEffort?: string };
  /**
   * Selection this plugin last applied per session, so that a manual choice is never overwritten,
   * and the selection that was active before, so that leaving the persona restores it (effort included).
   */
  const personaModelApplied = new Map<string, { provider: string; model: string; previous?: ModelSel }>();
  /**
   * Record a model selection. DSH refuses a session append while another append is being
   * published (for example inside an event handler), so retry on a later tick in that case.
   */
  const selectModelWhenFree = (agent: AgentLike, sel: ModelSel, attempt = 0): void => {
    try {
      agent.model?.select(sel);
    } catch (err) {
      if (!/reenter/i.test(String(err)) || attempt >= 5) throw err;
      setTimeout(() => {
        try {
          selectModelWhenFree(agent, sel, attempt + 1);
        } catch (retryErr) {
          ctx.logger?.warn?.("[dsh-openshell-agents] Model selection failed on %s: %s", agent.session.id, String(retryErr));
        }
      }, 10 * (attempt + 1));
    }
  };
  const copySel = (sel: ModelSel | undefined): ModelSel | undefined =>
    sel?.provider && sel?.model
      ? { provider: sel.provider, model: sel.model, ...(sel.reasoningEffort ? { reasoningEffort: sel.reasoningEffort } : {}) }
      : undefined;

  const latestModelSelectionEvent = (session: SessionLike): { provider: string; model: string } | undefined => {
    let events: readonly any[] = [];
    try {
      events = typeof session.snapshotEvents === "function" ? session.snapshotEvents() : session.events ?? [];
    } catch {
      return undefined;
    }
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (ev?.type === "model/selection" && ev.data?.provider && ev.data?.model) {
        return { provider: String(ev.data.provider), model: String(ev.data.model) };
      }
    }
    return undefined;
  };

  /**
   * Start a fresh persona session on the persona's model. A session that already
   * made a model request, or whose model the user picked by hand, keeps its model.
   */
  const applyPersonaModel = async (agent: AgentLike, explicitPresetId?: string | null): Promise<void> => {
    if (!agent?.model?.select || !agent.session) return;
    try {
      if (typeof agent.session.requestHeader === "function" && agent.session.requestHeader() !== undefined) return;
    } catch {
      return;
    }

    const presetSvc = safeService<AgentPresetRegistryLike>(ctx, "agentPresets");
    const presetId =
      explicitPresetId !== undefined
        ? explicitPresetId
        : presetSvc?.presetForSession?.(agent.session) ?? agent.session.header?.agentPreset;
    const personaId =
      agentIdFromPreset(presetId) ??
      (explicitPresetId === undefined
        ? pendingSessionMeta.get(agent.session.id)?.agentId ?? store.getAgentIdForSession(agent.session.id)
        : undefined);
    const persona = personaId ? store.getPersona(personaId) : undefined;

    const applied = personaModelApplied.get(agent.session.id);
    let current: ModelSel | undefined;
    try {
      current = copySel(agent.model.current?.());
    } catch {}
    // The live selection differs from what this plugin applied: the user changed the model by hand.
    const changedByUser = !!applied && !!current && !(current.provider === applied.provider && current.model === applied.model);
    // On session load, a model the user picked by hand wins. Picking a persona from the menu is a newer
    // choice, so it applies the persona's model, and switching away later restores the earlier pick.
    if (explicitPresetId === undefined && (applied ? changedByUser : latestModelSelectionEvent(agent.session))) {
      // After a DSH restart the record of what this plugin applied is gone. A session that still runs
      // on its persona's model is treated as applied, so that switching away restores the default.
      if (!applied && persona?.model && current?.provider === persona.model.provider && current?.model === persona.model.model) {
        personaModelApplied.set(agent.session.id, { ...persona.model });
      }
      return;
    }

    let target: ModelSel | undefined;
    if (persona?.model) {
      const options = await listModelOptions();
      const known = options.some((o) => o.provider === persona.model!.provider && o.model === persona.model!.model);
      if (!known && options.length > 0) {
        ctx.logger?.warn?.(
          "[dsh-openshell-agents] Persona %s uses model %s/%s, which DSH no longer lists; using the default model.",
          persona.id,
          persona.model.provider,
          persona.model.model
        );
      } else {
        target = { provider: persona.model.provider, model: persona.model.model };
      }
    } else if (applied) {
      personaModelApplied.delete(agent.session.id);
      if (changedByUser) return;
      // Switched away from a persona whose model this plugin applied: restore what was there before.
      let def: ModelSel | undefined;
      try {
        def = copySel(safeService<NonNullable<HostContext["agentDefaultModel"]>>(ctx, "agentDefaultModel")?.currentSelection());
      } catch {}
      const back = applied.previous ?? def;
      if (back) selectModelWhenFree(agent, back);
      return;
    }
    if (!target) return;

    const previous = applied && !changedByUser ? applied.previous : current;
    if (!(current && current.provider === target.provider && current.model === target.model)) {
      selectModelWhenFree(agent, target);
    }
    personaModelApplied.set(agent.session.id, { ...target, previous });
  };

  const resolveWorkspaceForSession = async (
    session: SessionLike
  ): Promise<{ workspace: WorkspaceSandboxConfig; policyPath: string }> => {
    const pending = pendingSessionMeta.get(session.id);
    const hostWorkspaces = listRegisteredHostWorkspaces(ctx);

    // 1. Explicit pending creation target
    if (pending?.workspacePath) {
      const canon = canonicalizeWorkspacePath(pending.workspacePath);
      const matched = hostWorkspaces.find(
        (w) => w.id === pending.workspaceId || canonicalizeWorkspacePath(w.path) === canon
      );
      const res = await store.ensureWorkspace({
        workspacePath: canon,
        workspaceId: pending.workspaceId ?? matched?.id,
        title: matched?.title,
      });
      ensureEnvironmentRegisteredForWorkspace(res.workspace);
      return res;
    }

    // 2. Direct DSH Workspace membership
    const memberWs = hostWorkspaces.find((w) => w.sessionIds?.includes(session.id));
    if (memberWs) {
      const res = await store.ensureWorkspace({
        workspacePath: memberWs.path,
        workspaceId: memberWs.id,
        title: memberWs.title,
      });
      ensureEnvironmentRegisteredForWorkspace(res.workspace);
      return res;
    }

    // 3. Session header cwd (or parent session lineage for subagents)
    let cur: SessionLike | undefined = session;
    let rawCwd = "";
    const visited = new Set<string>();
    while (cur && !visited.has(cur.id)) {
      visited.add(cur.id);
      if (cur.header?.cwd && cur.header.cwd.trim()) {
        rawCwd = cur.header.cwd.trim();
        break;
      }
      const saved = store.getSessionBinding(cur.id);
      if (saved?.workspacePath) {
        rawCwd = saved.workspacePath;
        break;
      }
      const parentId: string | undefined = cur.header?.parentSession;
      cur = parentId ? ctx.sessions?.get(parentId) : undefined;
    }

    if (rawCwd) {
      const canon = canonicalizeWorkspacePath(rawCwd);
      const matched = hostWorkspaces.find((w) => canonicalizeWorkspacePath(w.path) === canon);
      const res = await store.ensureWorkspace({
        workspacePath: canon,
        workspaceId: matched?.id,
        title: matched?.title,
      });
      ensureEnvironmentRegisteredForWorkspace(res.workspace);
      return res;
    }

    // 4. Fallback default host workspace
    const defWs = resolveDefaultHostWorkspace(ctx);
    const res = await store.ensureWorkspace({
      workspacePath: defWs.cwd,
      workspaceId: defWs.workspaceId,
      title: defWs.title,
    });
    ensureEnvironmentRegisteredForWorkspace(res.workspace);
    return res;
  };

  const resolvePersonaAndPresetMode = (
    session: SessionLike,
    explicitPresetId?: string | null
  ): {
    bypassOpenShell: boolean;
    persona?: AgentPersona;
    inheritedFromParent: boolean;
  } => {
    const presetSvc = safeService<AgentPresetRegistryLike>(ctx, "agentPresets");
    const activePreset =
      explicitPresetId !== undefined
        ? explicitPresetId
        : presetSvc?.presetForSession?.(session) ?? session.header?.agentPreset;

    // Keep DSH's built-in `cordis` Creator mode on the host so plugin authoring sees host packages
    if (activePreset === "cordis") {
      return { bypassOpenShell: true, inheritedFromParent: false };
    }

    const fromPreset = agentIdFromPreset(activePreset);
    if (fromPreset) {
      const p = store.getPersona(fromPreset);
      if (p) {
        return {
          bypassOpenShell: false,
          persona: p,
          inheritedFromParent: session.header?.origin === "subagent",
        };
      }
    }

    // If user explicitly switched preset back to `standard` / `ptc` / `minimal` on a blank session,
    // clear any persona override while KEEPING the Workspace OpenShell sandbox active!
    if (explicitPresetId !== undefined && !fromPreset) {
      return { bypassOpenShell: false, persona: undefined, inheritedFromParent: false };
    }

    const directId =
      pendingSessionMeta.get(session.id)?.agentId ?? store.getAgentIdForSession(session.id);
    if (directId) {
      const p = store.getPersona(directId);
      if (p) return { bypassOpenShell: false, persona: p, inheritedFromParent: false };
    }

    const parentId = session.header?.parentSession;
    if (parentId) {
      const parentSession = ctx.sessions?.get(parentId);
      if (parentSession) {
        const inherited = resolvePersonaAndPresetMode(parentSession);
        if (inherited.bypassOpenShell) return { bypassOpenShell: true, inheritedFromParent: true };
        if (inherited.persona) {
          return {
            bypassOpenShell: false,
            persona: inherited.persona,
            inheritedFromParent: true,
          };
        }
      }
    }

    return { bypassOpenShell: false, persona: undefined, inheritedFromParent: false };
  };

  const clearLiveAgentHooks = (agent: AgentLike): void => {
    liveBoundSessions.delete(agent.id);
    const rel = turnReleases.get(agent.id);
    if (rel) {
      turnReleases.delete(agent.id);
      rel();
    }
    const hooks = liveAgentCleanup.get(agent);
    if (!hooks) return;
    liveAgentCleanup.delete(agent);
    for (const off of hooks) {
      try {
        off();
      } catch {
        /* ignore */
      }
    }
  };

  const bindWorkspaceAndPersonaRuntime = async (
    agent: AgentLike,
    explicitPresetId?: string | null
  ): Promise<void> => {
    clearLiveAgentHooks(agent);
    const disposers: (() => void)[] = [];

    const modeInfo = resolvePersonaAndPresetMode(agent.session, explicitPresetId);
    if (modeInfo.bypassOpenShell) {
      const currentSel = ctx.toolEnvironments?.selectionOf(agent.session);
      if (isManagedOpenShellSandboxName(currentSel?.host)) {
        await ctx.toolEnvironments?.set(agent.session, undefined).catch(() => {});
      }
      await store.unbindSession(agent.id).catch(() => {});
      return;
    }

    const { workspace: ws } = await resolveWorkspaceForSession(agent.session);
    const persona = modeInfo.persona;
    const pendingMeta = pendingSessionMeta.get(agent.id);
    const sandboxCwd = pendingMeta?.sandboxCwd || "/workspace";

    // 0. Team Chat specialist roster prompt (when session is a coordinated Team Chat)
    const teamMemberIds =
      pendingTeamRosters.get(agent.id) ?? store.getTeamRoster(agent.id)?.memberAgentIds;
    if (teamMemberIds && teamMemberIds.length > 0) {
      const sysPrompt = safeService<HostContext["systemPrompt"]>(agent.ctx, "systemPrompt");
      const offTeam = sysPrompt?.section?.({
        name: "dsh-openshell-agents:team-roster",
        order: 260,
        interpolate: false,
        text: () => {
          const latestWs = store.getWorkspaceByPath(ws.workspacePath) ?? ws;
          const members = teamMemberIds
            .map((id) => store.getPersona(id))
            .filter((x): x is AgentPersona => Boolean(x));
          return buildTeamRosterPrompt(latestWs, members);
        },
      });
      if (typeof offTeam === "function") disposers.push(offTeam);
    }

    // Persist session -> workspace (+ optional persona) binding
    if (!modeInfo.inheritedFromParent) {
      const existingBinding = store.getSessionBinding(agent.id);
      await store.bindSession({
        sessionId: agent.id,
        workspacePath: ws.workspacePath,
        workspaceId: ws.workspaceId,
        agentId: persona?.id,
        kind: pendingMeta?.kind ?? existingBinding?.kind ?? "chat",
        title: existingBinding?.title ?? persona?.name ?? ws.title,
        createdAt: existingBinding?.createdAt ?? new Date().toISOString(),
      });
    }

    // 1. Inject Workspace OpenShell environment + Persona specialist instructions
    const agentSysPrompt = safeService<HostContext["systemPrompt"]>(agent.ctx, "systemPrompt");
    const offSection = agentSysPrompt?.section?.({
      name: "dsh-openshell-agents:instructions",
      order: 250,
      interpolate: false,
      text: () => {
        const latestWs = store.getWorkspaceByPath(ws.workspacePath) ?? ws;
        const latestPersona = persona ? store.getPersona(persona.id) ?? persona : undefined;
        const effective = resolveEffectiveSessionPolicy(latestWs, latestPersona);
        return buildRuntimeSystemSection(
          latestWs,
          modeInfo.inheritedFromParent ? undefined : latestPersona,
          effective,
          sandboxCwd
        );
      },
    });
    if (typeof offSection === "function") disposers.push(offSection);

    // 2. Replace host Bubblewrap confinement with OpenShell container + Landlock + network policy
    const sandboxPolicy = safeService<HostContext["sandboxPolicy"]>(ctx, "sandboxPolicy");
    const currentSandbox = sandboxPolicy?.resolve?.({ session: agent.session })?.mode;
    if (currentSandbox !== "danger-full-access") {
      agent.session.append("sandbox/mode", { mode: "danger-full-access" });
    }

    const resolveLatest = () => {
      const latestWs = store.getWorkspaceByPath(ws.workspacePath) ?? ws;
      const latestPersona = persona ? store.getPersona(persona.id) ?? persona : undefined;
      const effective = resolveEffectiveSessionPolicy(latestWs, latestPersona);
      const ownerLabel = latestPersona
        ? `persona "${latestPersona.name}" in workspace "${latestWs.title}"`
        : `workspace "${latestWs.title}"`;
      return { latestWs, latestPersona, effective, ownerLabel };
    };

    const syncSessionApprovalPolicy = (): void => {
      const { effective } = resolveLatest();
      const needsAsk =
        !effective.autoApprove ||
        (effective.mcpAccess !== "none" && effective.mcpApproval !== "auto");
      const desiredApproval: "ask" | "never" = needsAsk ? "ask" : "never";
      const approvalSvc = safeService<HostContext["approval"]>(ctx, "approval");
      const currentApproval = approvalSvc?.effectivePolicy?.(agent.session);
      if (currentApproval !== desiredApproval) {
        agent.session.append("approval/policy", { policy: desiredApproval });
      }
    };

    // Layer 1: Visibility restriction for unauthorized host MCP tools
    let offMcpRestrict: (() => void) | undefined;
    const applyPolicyAndMcpRestriction = (): void => {
      if (offMcpRestrict) {
        try {
          offMcpRestrict();
        } catch {
          /* ignore */
        }
        offMcpRestrict = undefined;
      }
      const { effective, ownerLabel } = resolveLatest();
      syncSessionApprovalPolicy();
      if (effective.mcpAccess === "all") return;
      const scopedTools = safeService<HostContext["tools"]>(agent.ctx, "tools");
      if (!scopedTools?.restrict) return;

      const knownServers = knownMcpServerNames();
      const candidateNames = new Set<string>();
      if (
        effective.mcpAccess === "none" ||
        (effective.mcpAccess === "selected" && effective.mcpServers.length === 0)
      ) {
        for (const r of MCP_RESOURCE_TOOLS) candidateNames.add(r);
      }
      try {
        for (const t of scopedTools.getAll?.(agent) ?? []) candidateNames.add(t.name);
      } catch {
        /* ignore */
      }
      try {
        for (const t of ctx.tools?.getAll?.() ?? []) candidateNames.add(t.name);
      } catch {
        /* ignore */
      }
      const denied: string[] = [];
      for (const toolName of candidateNames) {
        if (!isMcpToolName(toolName)) continue;
        const perm = checkEffectiveMcpPermission(
          effective,
          ownerLabel,
          toolName,
          undefined,
          knownServers
        );
        if (!perm.allowed) denied.push(toolName);
      }
      if (denied.length > 0) {
        try {
          offMcpRestrict = scopedTools.restrict({ deny: denied });
        } catch (err) {
          ctx.logger?.warn?.(
            "[dsh-openshell-agents] Failed applying MCP restriction on %s: %s",
            agent.id,
            String(err)
          );
        }
      }
    };
    applyPolicyAndMcpRestriction();
    disposers.push(() => {
      if (offMcpRestrict) {
        try {
          offMcpRestrict();
        } catch {
          /* ignore */
        }
        offMcpRestrict = undefined;
      }
    });

    // Layer 2: Monotonic execution guard for MCP tools
    const scopedToolsForGuard = safeService<HostContext["tools"]>(agent.ctx, "tools");
    if (scopedToolsForGuard?.guard) {
      const offGuard = scopedToolsForGuard.guard((exec) => {
        if (!exec?.name || !isMcpToolName(exec.name)) return undefined;
        const { effective, ownerLabel } = resolveLatest();
        const perm = checkEffectiveMcpPermission(
          effective,
          ownerLabel,
          exec.name,
          exec.args,
          knownMcpServerNames()
        );
        return perm.allowed
          ? undefined
          : perm.reason || `MCP tool "${exec.name}" is not delegated to ${ownerLabel}.`;
      });
      if (typeof offGuard === "function") disposers.push(offGuard);
    }

    // Environment selection helper (binds `ctx.toolEnvironments` to Workspace OpenShell sandbox)
    let bindEnvPromise: Promise<void> | null = null;
    const ensureEnvironmentSelected = async (): Promise<void> => {
      const { latestWs } = resolveLatest();
      ensureEnvironmentRegisteredForWorkspace(latestWs);
      const toolEnvs = ctx.toolEnvironments;
      if (!toolEnvs) return;
      const currentSel = toolEnvs.selectionOf(agent.session);
      if (currentSel?.host === latestWs.sandboxName && currentSel?.cwd === sandboxCwd) {
        return;
      }
      if (!bindEnvPromise) {
        bindEnvPromise = (async () => {
          const policyPath = await store.writeWorkspacePolicyFile(latestWs);
          await openshell.ensureWorkspaceRunning(latestWs, policyPath);
          await toolEnvs.set(agent.session, { host: latestWs.sandboxName, cwd: sandboxCwd });
        })().finally(() => {
          bindEnvPromise = null;
        });
      }
      await bindEnvPromise;
    };

    // Layer 3: Pre-execute barrier (ensures OpenShell binding + pre-turn host->sandbox delta sync + approval gates + post-mutation sync)
    let lastPreSyncCheckAt = 0;
    if (typeof agent.ctx.on === "function") {
      const offPre = agent.ctx.on(
        "tools/pre-execute",
        async (exec: any, next: () => Promise<any>) => {
          const toolName = String(exec?.name ?? "");
          const { latestWs, effective, ownerLabel } = resolveLatest();

          // Guarantee session tools never fall back to host Bubblewrap even if gateway started after blank session creation
          if (!isMcpToolName(toolName)) {
            await ensureEnvironmentSelected();
            openshell.touchActivity(latestWs.sandboxName);
            const now = Date.now();
            if (now - lastPreSyncCheckAt > 1500) {
              lastPreSyncCheckAt = now;
              await sync.syncBeforeTurn(latestWs);
            }
          }

          if (!effective.autoApprove && MUTATING_TOOLS.has(toolName)) {
            return {
              kind: "ask",
              reason: `Allow "${toolName}" inside OpenShell workspace "${latestWs.title}" (${latestWs.sandboxName})?`,
              displayReason: { en: `Allow "${toolName}" in ${latestWs.title}?` },
            };
          }

          if (isMcpToolName(toolName)) {
            const perm = checkEffectiveMcpPermission(
              effective,
              ownerLabel,
              toolName,
              exec?.args,
              knownMcpServerNames()
            );
            if (!perm.allowed) {
              return {
                kind: "deny",
                reason: perm.reason || `MCP tool "${toolName}" is not delegated to ${ownerLabel}.`,
              };
            }
            if (effective.mcpApproval !== "auto") {
              return {
                kind: "ask",
                reason: `Allow ${ownerLabel} to call host MCP tool "${toolName}"?`,
                displayReason: { en: `Allow MCP tool "${toolName}"?` },
              };
            }
          }

          try {
            return await next();
          } finally {
            if (MUTATING_TOOLS.has(toolName)) {
              scheduleDebouncedPostSync(latestWs, 450);
            }
          }
        }
      );
      if (typeof offPre === "function") disposers.push(offPre);
    }

    liveBoundSessions.set(agent.id, {
      agent,
      workspaceKey: ws.key,
      workspacePath: ws.workspacePath,
      sandboxName: ws.sandboxName,
      personaId: persona?.id,
      sandboxCwd,
      refreshPolicyAndMcp: applyPolicyAndMcpRestriction,
      ensureEnvironmentSelected,
    });
    if (disposers.length > 0) liveAgentCleanup.set(agent, disposers);

    // Warm & select the Workspace OpenShell environment asynchronously so blank session creation never blocks or bricks UI if gateway is offline
    void ensureEnvironmentSelected().catch((err) => {
      ctx.logger?.warn?.(
        "[dsh-openshell-agents] Deferred OpenShell binding for session %s (%s): %s",
        agent.id,
        ws.sandboxName,
        String(err)
      );
    });
  };

  const offAgentCreated = ctx.on?.("agent/created", async (payload: { agent: AgentLike }) => {
    if (!payload?.agent) return;
    try {
      await bindWorkspaceAndPersonaRuntime(payload.agent);
    } catch (err) {
      ctx.logger?.error?.(
        "[dsh-openshell-agents] Error preparing workspace runtime for session %s: %s",
        payload.agent.id,
        String(err)
      );
    }
    try {
      await applyPersonaModel(payload.agent);
    } catch (err) {
      ctx.logger?.warn?.(
        "[dsh-openshell-agents] Persona model was not applied to session %s: %s",
        payload.agent.id,
        String(err)
      );
    }
  });

  // Track turn start / end on every bound OpenShell session for idle-sleep prevention and guaranteed post-turn host persistence
  const offSessionEvent = ctx.on?.("session/event", (session: SessionLike, ev: any) => {
    if (!session?.id || !ev?.type) return;
    const bound = liveBoundSessions.get(session.id);
    if (!bound) return;

    if (ev.type === "turn/start") {
      if (!turnReleases.has(session.id)) {
        turnReleases.set(session.id, openshell.beginTurn(bound.sandboxName));
      }
      const ws = store.getWorkspaceByPath(bound.workspacePath);
      if (ws) {
        void bound
          .ensureEnvironmentSelected()
          .then(() => sync.syncBeforeTurn(ws))
          .catch(() => {});
      }
    } else if (ev.type === "turn/end") {
      const rel = turnReleases.get(session.id);
      if (rel) {
        turnReleases.delete(session.id);
        rel();
      }
      const ws = store.getWorkspaceByPath(bound.workspacePath);
      if (ws) {
        scheduleDebouncedPostSync(ws, 120);
      }
    }
  });

  const offMcpStatus = ctx.on?.("mcp-manager/status", () => {
    refreshLiveSessions();
  });

  // React live when user switches the Mode / Agent Preset dropdown on a blank New Session
  const offPresetSelected = ctx.on?.(
    "agent-preset/selected",
    (sessionId: string, presetId: string) => {
      const liveAgent = ctx.agents?.get(sessionId);
      if (!liveAgent) return;
      void bindWorkspaceAndPersonaRuntime(liveAgent, presetId).catch((err) => {
        ctx.logger?.error?.(
          "[dsh-openshell-agents] Failed switching preset %s on %s: %s",
          presetId,
          sessionId,
          String(err)
        );
      });
      // This handler runs while DSH publishes the preset change, so change the model on the next tick.
      setTimeout(() => {
        void applyPersonaModel(liveAgent, presetId ?? null).catch((err) => {
          ctx.logger?.warn?.(
            "[dsh-openshell-agents] Persona model was not applied after preset switch on %s: %s",
            sessionId,
            String(err)
          );
        });
      }, 0);
    }
  );

  const resolveTargetWorkspaceInput = async (opts?: {
    workspaceId?: string;
    workspacePath?: string;
    fallbackSession?: SessionLike;
  }): Promise<{ workspace: WorkspaceSandboxConfig; policyPath: string }> => {
    const hostWorkspaces = listRegisteredHostWorkspaces(ctx);
    if (opts?.workspaceId && opts.workspaceId.trim()) {
      const hit = hostWorkspaces.find((w) => w.id === opts.workspaceId!.trim());
      if (hit) {
        const res = await store.ensureWorkspace({
          workspacePath: hit.path,
          workspaceId: hit.id,
          title: hit.title,
        });
        ensureEnvironmentRegisteredForWorkspace(res.workspace);
        return res;
      }
      const stored = store.getWorkspaceById(opts.workspaceId.trim());
      if (stored) {
        const policyPath = await store.writeWorkspacePolicyFile(stored);
        ensureEnvironmentRegisteredForWorkspace(stored);
        return { workspace: stored, policyPath };
      }
    }
    if (opts?.workspacePath && opts.workspacePath.trim()) {
      const canon = canonicalizeWorkspacePath(opts.workspacePath);
      await mkdir(canon, { recursive: true });
      const hit = hostWorkspaces.find((w) => canonicalizeWorkspacePath(w.path) === canon);
      const res = await store.ensureWorkspace({
        workspacePath: canon,
        workspaceId: hit?.id,
        title: hit?.title,
      });
      ensureEnvironmentRegisteredForWorkspace(res.workspace);
      return res;
    }
    if (opts?.fallbackSession) {
      return resolveWorkspaceForSession(opts.fallbackSession);
    }
    const defWs = resolveDefaultHostWorkspace(ctx);
    await mkdir(defWs.cwd, { recursive: true });
    const res = await store.ensureWorkspace({
      workspacePath: defWs.cwd,
      workspaceId: defWs.workspaceId,
      title: defWs.title,
    });
    ensureEnvironmentRegisteredForWorkspace(res.workspace);
    return res;
  };

  const createWorkspaceSession = async (opts: {
    workspace: WorkspaceSandboxConfig;
    persona?: AgentPersona;
    kind: "chat" | "task" | "schedule" | "team";
    title?: string;
    sandboxCwd?: string;
  }): Promise<{ sessionId: string; agent: AgentLike }> => {
    const sessionController = safeService<SessionControllerLike>(ctx, "sessionController");
    if (!sessionController) throw new Error("Session controller is not available yet.");

    const { workspace, persona, kind, title, sandboxCwd } = opts;
    const prefix = persona ? `agent-${persona.id}` : "ws";
    const sessionId = `${prefix}-${randomUUID().slice(0, 8)}`;
    const presetId = persona ? presetIdForAgent(persona.id) : undefined;

    if (persona && !presetDisposers.has(persona.id)) {
      await registerPresetForPersona(persona);
    }

    pendingSessionMeta.set(sessionId, {
      workspacePath: workspace.workspacePath,
      workspaceId: workspace.workspaceId,
      agentId: persona?.id,
      sandboxCwd,
      kind,
    });

    try {
      await store.bindSession({
        sessionId,
        workspacePath: workspace.workspacePath,
        workspaceId: workspace.workspaceId,
        agentId: persona?.id,
        kind,
        title: title || persona?.name || workspace.title,
        createdAt: new Date().toISOString(),
      });

      const createReq = workspace.workspaceId
        ? { sessionId, workspaceId: workspace.workspaceId, ...(presetId ? { agentPreset: presetId } : {}) }
        : { sessionId, cwd: workspace.workspacePath, ...(presetId ? { agentPreset: presetId } : {}) };

      const created = await sessionController.create(createReq);
      const resolved = await sessionController.resolveAgent(created.sessionId);
      if ("error" in resolved) throw resolved.error;
      if (title && title.trim()) {
        await sessionController
          .rename({ sessionId: created.sessionId, title: title.trim().slice(0, 100) })
          .catch(() => {});
      }
      return { sessionId: created.sessionId, agent: resolved.agent };
    } finally {
      pendingSessionMeta.delete(sessionId);
    }
  };

  const runPersonaTaskInWorkspace = async (opts: {
    workspace: WorkspaceSandboxConfig;
    persona: AgentPersona;
    task: string;
    sessionId?: string;
    isolateWorktree?: boolean;
    timeoutSec?: number;
    signal?: AbortSignal;
    wait?: boolean;
  }): Promise<{
    sessionId: string;
    reply?: string;
    timedOut?: boolean;
    worktreePath?: string;
    worktreeBranch?: string;
  }> => {
    const { workspace, persona, task, wait = true } = opts;
    const sessionController = safeService<SessionControllerLike>(ctx, "sessionController");
    if (!sessionController) throw new Error("Session controller is not available.");

    const policyPath = await store.writeWorkspacePolicyFile(workspace);
    await openshell.ensureWorkspaceRunning(workspace, policyPath);
    await sync.syncBeforeTurn(workspace);

    let worktreeInfo: { worktreePath: string; branchName: string } | undefined;
    if (opts.isolateWorktree) {
      worktreeInfo = await openshell.createParallelWorktree(
        workspace.sandboxName,
        `${persona.id}-${randomUUID().slice(0, 6)}`
      );
    }

    let sessionId: string;
    let liveAgent: AgentLike;
    if (opts.sessionId) {
      const existing = store.getSessionBinding(opts.sessionId);
      if (existing?.agentId && existing.agentId !== persona.id) {
        throw new Error(
          `Session "${opts.sessionId}" belongs to a different persona ("${existing.agentId}").`
        );
      }
      await store.bindSession({
        sessionId: opts.sessionId,
        workspacePath: workspace.workspacePath,
        workspaceId: workspace.workspaceId,
        agentId: persona.id,
        kind: "task",
        title: `${persona.name}: ${task.slice(0, 56)}`,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      });
      const resolved = await sessionController.resolveAgent(opts.sessionId);
      if ("error" in resolved) throw resolved.error;
      sessionId = opts.sessionId;
      liveAgent = resolved.agent;
    } else {
      const shortTask = task.replace(/\s+/g, " ").trim().slice(0, 52);
      const created = await createWorkspaceSession({
        workspace,
        persona,
        kind: "task",
        title: `${persona.name}: ${shortTask}${task.length > 52 ? "…" : ""}`,
        sandboxCwd: worktreeInfo?.worktreePath,
      });
      sessionId = created.sessionId;
      liveAgent = created.agent;
    }

    // Ensure toolEnvironments is bound before dispatching prompt
    const liveEntry = liveBoundSessions.get(sessionId);
    if (liveEntry) {
      await liveEntry.ensureEnvironmentSelected();
    }

    const beforeSeq =
      typeof liveAgent.session.seq === "number"
        ? liveAgent.session.seq + 1
        : typeof liveAgent.session.snapshotEvents === "function"
          ? liveAgent.session.snapshotEvents().length
          : 0;
    let lastObservedReply = "";
    const offEv =
      wait && typeof ctx.on === "function"
        ? ctx.on("session/event", (s: SessionLike, ev: any) => {
            if (s?.id !== sessionId) return;
            const text = extractAssistantTextFromEvent(ev);
            if (text) lastObservedReply = text;
          })
        : undefined;

    const releaseTurn = openshell.beginTurn(workspace.sandboxName);
    const promptAbort = new AbortController();
    const effectiveTask = worktreeInfo
      ? `[Isolated parallel git worktree active at \`${worktreeInfo.worktreePath}\` on branch \`${worktreeInfo.branchName}\`. Commit your changes to this branch when complete so the lead can merge them cleanly.]\n\n${task}`
      : task;

    try {
      await sessionController.prompt(
        {
          sessionId,
          requestId: `dsh-os-agents-${randomUUID()}`,
          content: [{ type: "text", text: effectiveTask }],
          delivery: "turn",
        },
        opts.signal ?? promptAbort.signal
      );
    } catch (err) {
      releaseTurn();
      try {
        offEv?.();
      } catch {
        /* ignore */
      }
      throw err;
    }

    if (!wait) {
      releaseTurn();
      try {
        offEv?.();
      } catch {
        /* ignore */
      }
      return {
        sessionId,
        worktreePath: worktreeInfo?.worktreePath,
        worktreeBranch: worktreeInfo?.branchName,
      };
    }

    const timeoutMs = Math.max(15_000, Math.min(1_800_000, (opts.timeoutSec ?? 300) * 1000));
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = (): void => {
      try {
        liveAgent.cancel("user");
      } catch {
        /* ignore */
      }
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      await Promise.race([
        liveAgent.whenIdle(),
        new Promise<void>((resolveTimeout) => {
          timer = setTimeout(() => {
            timedOut = true;
            try {
              liveAgent.cancel("user");
            } catch {
              /* ignore */
            }
            resolveTimeout();
          }, timeoutMs);
        }),
      ]);
    } finally {
      releaseTurn();
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      try {
        offEv?.();
      } catch {
        /* ignore */
      }
    }

    await sync.syncAfterTurn(workspace).catch(() => {});

    const reply = lastObservedReply || extractLastAssistantReply(liveAgent.session, beforeSeq);
    return {
      sessionId,
      reply:
        reply ||
        (timedOut
          ? "Task timed out before the specialist produced a final summary."
          : "(Specialist completed with no text output.)"),
      timedOut,
      worktreePath: worktreeInfo?.worktreePath,
      worktreeBranch: worktreeInfo?.branchName,
    };
  };

  const buildStateSnapshot = async (): Promise<AgentsStateSnapshot> => {
    await syncRegistryWorkspacesIntoStore();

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
          let matchedAgentId = targetSessionId
            ? store.getAgentIdForSession(targetSessionId)
            : undefined;
          if (!matchedAgentId) {
            const presetAgent = agentIdFromPreset(item?.target?.create?.agentPreset);
            if (presetAgent && store.getPersona(presetAgent)) matchedAgentId = presetAgent;
          }
          if (!matchedAgentId && typeof item?.prompt === "string") {
            const match = item.prompt.match(
              /invoke_(?:workspace|sandbox)_agent[^a-zA-Z0-9_-]+(?:agent[=:"'\s]+)?([a-z0-9][a-z0-9-]{0,31})/i
            );
            if (match && store.getPersona(match[1])) {
              matchedAgentId = match[1].toLowerCase();
            }
          }
          const binding = targetSessionId ? store.getSessionBinding(targetSessionId) : undefined;
          allSchedules.push({
            id: String(item.id),
            title: String(item.title ?? ""),
            prompt: String(item.prompt ?? ""),
            status: item.status === "paused" || item.status === "ended" ? item.status : "active",
            kind: String(item.kind ?? ""),
            scheduledAt: String(item.scheduledAt ?? ""),
            targetKind: String(item.target?.kind ?? ""),
            targetSessionId,
            workspacePath: binding?.workspacePath || item?.target?.create?.cwd,
            agentId: matchedAgentId,
          });
        }
      } catch (err) {
        ctx.logger?.warn?.("[dsh-openshell-agents] Unable to list schedules: %s", String(err));
      }
    }

    const personaDefs = store.listPersonas();
    const personaById = new Map(personaDefs.map((p) => [p.id, p]));

    const personas: AgentPersonaView[] = personaDefs.map((p) => ({
      ...p,
      presetId: presetIdForAgent(p.id),
      recentSessions: store.listSessionsForPersona(p.id, 6),
      schedules: allSchedules.filter((s) => s.agentId === p.id),
    }));

    const wsConfigs = store.listWorkspaces();
    const wsByPath = new Map(wsConfigs.map((w) => [w.workspacePath, w]));

    const activeSessionCounts = new Map<string, number>();
    for (const live of liveBoundSessions.values()) {
      activeSessionCounts.set(
        live.workspaceKey,
        (activeSessionCounts.get(live.workspaceKey) ?? 0) + 1
      );
    }

    const workspaces: WorkspaceSandboxView[] = wsConfigs.map((ws) => {
      const sb = sandboxes.get(ws.sandboxName);
      const syncInfo = sync.getSyncState(ws.key);
      return {
        ...ws,
        status: sb ? sb.status : "not-created",
        sandboxPhase: sb?.phase,
        syncStatus: syncInfo.status,
        syncError: syncInfo.error,
        activeSessions: activeSessionCounts.get(ws.key) ?? 0,
      };
    });

    const sessionMap: Record<string, SessionRuntimeIdentity> = {};
    for (const binding of store.listAllSessionBindings()) {
      const ws = binding.workspacePath ? wsByPath.get(binding.workspacePath) : undefined;
      if (!ws) continue;
      const persona = binding.agentId ? personaById.get(binding.agentId) : undefined;
      const effective = resolveEffectiveSessionPolicy(ws, persona);
      sessionMap[binding.sessionId] = {
        sessionId: binding.sessionId,
        workspacePath: ws.workspacePath,
        workspaceId: ws.workspaceId,
        workspaceTitle: ws.title,
        sandboxName: ws.sandboxName,
        networkPreset: ws.networkPreset,
        networkAccess: ws.networkAccess,
        autoApprove: effective.autoApprove,
        agentId: persona?.id,
        agentName: persona?.name,
        kind: binding.kind,
      };
    }

    const defWs = resolveDefaultHostWorkspace(ctx);
    const models = await listModelOptions();

    return {
      personas,
      workspaces,
      sessionMap,
      providers,
      mcpServers: listMcpServers(),
      defaultWorkspace: defWs.cwd,
      defaultWorkspaceId: defWs.workspaceId,
      baseImage: openshell.baseImage,
      autoResources: openshell.autoResources,
      openshellHealthy: healthy,
      openshellError: error,
      models,
      defaultModel: currentDefaultModel(models),
    };
  };

  // Register concurrency-safe tools for discovering & running multiple Agent Personas in parallel inside a Workspace
  const offTools: (() => void)[] = [];
  if (ctx.tools?.register) {
    const registerListTool = (toolName: string) =>
      ctx.tools!.register({
        name: toolName,
        description:
          "List configured specialist Agent Personas that can be invoked in parallel inside the current Workspace's OpenShell sandbox via invoke_workspace_agent.",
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
              personas: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    id: { type: "string" },
                    name: { type: "string" },
                    description: { type: "string" },
                    mcpAccess: { type: "string" },
                  },
                  required: ["id", "name", "description", "mcpAccess"],
                },
              },
            },
            required: ["personas"],
          },
          render: (_args: unknown, value: any) => {
            const list = Array.isArray(value?.personas) ? value.personas : [];
            if (list.length === 0) {
              return [
                {
                  type: "text",
                  text: "No specialist Agent Personas are configured yet. Create personas in the Agents sidebar view.",
                },
              ];
            }
            const lines = list.map(
              (a: any) =>
                `- ${a.id} (${a.name}) [mcp:${a.mcpAccess}]: ${a.description || "Specialist persona"}`
            );
            return [{ type: "text", text: `Available specialist Agent Personas:\n${lines.join("\n")}` }];
          },
        },
        execute: async () => {
          const list = store.listPersonas();
          return {
            personas: list.map((p) => ({
              id: p.id,
              name: p.name,
              description: p.description,
              mcpAccess: String(p.mcpAccess),
            })),
          };
        },
      });

    const registerInvokeTool = (toolName: string) =>
      ctx.tools!.register({
        name: toolName,
        description:
          "Delegate a task to a specialist Agent Persona inside the current Workspace's OpenShell sandbox (/workspace). Concurrency-safe: call in parallel across multiple personas to collaborate concurrently inside the same Workspace. Set isolateWorktree: true when parallel writers edit overlapping files in a git repo.",
        parameters: {
          type: "object",
          properties: {
            agent: {
              type: "string",
              description:
                "The ID (slug) or display name of the specialist Agent Persona to invoke (call list_workspace_agents first if unsure).",
            },
            task: {
              type: "string",
              description: "Clear instructions describing what the specialist should accomplish.",
            },
            sessionId: {
              type: "string",
              description:
                "Optional existing Session ID belonging to this persona to continue instead of starting a new Session.",
            },
            isolateWorktree: {
              type: "boolean",
              description:
                "Optional. When true and /workspace is a git repository, runs this specialist in an isolated git worktree branch inside the sandbox so parallel edits never collide.",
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
              worktreeBranch: { type: "string" },
              reply: { type: "string" },
              timedOut: { type: "boolean" },
            },
            required: ["ok", "agentId", "agentName", "sandboxName", "sessionId", "reply", "timedOut"],
          },
          render: (_args: unknown, value: any) => [
            {
              type: "text",
              text: `[Persona: ${value.agentName} (@${value.agentId}) | Sandbox: ${value.sandboxName}${value.worktreeBranch ? ` | Branch: ${value.worktreeBranch}` : ""} | Session: ${value.sessionId}${value.timedOut ? " | TIMED OUT" : ""}]\n\n${value.reply}`,
            },
          ],
        },
        execute: async (rawArgs: any, exec: any) => {
          const agentQuery = String(rawArgs?.agent ?? "").trim();
          const task = String(rawArgs?.task ?? "").trim();
          if (!agentQuery) throw new Error("Missing required argument: agent");
          if (!task) throw new Error("Missing required argument: task");

          const persona = store.getPersona(agentQuery);
          if (!persona) {
            const available = store
              .listPersonas()
              .map((p) => p.id)
              .join(", ");
            throw new Error(
              `Unknown specialist persona "${agentQuery}". Available personas: ${available || "(none)"}`
            );
          }

          const callerSession: SessionLike | undefined = exec?.agent?.session;
          const { workspace } = await resolveTargetWorkspaceInput({
            fallbackSession: callerSession,
          });

          const result = await runPersonaTaskInWorkspace({
            workspace,
            persona,
            task,
            sessionId:
              typeof rawArgs?.sessionId === "string" && rawArgs.sessionId.trim()
                ? rawArgs.sessionId.trim()
                : undefined,
            isolateWorktree: rawArgs?.isolateWorktree === true,
            timeoutSec:
              typeof rawArgs?.timeoutSeconds === "number" ? rawArgs.timeoutSeconds : 300,
            signal: exec?.signal,
            wait: true,
          });

          return {
            ok: !result.timedOut,
            agentId: persona.id,
            agentName: persona.name,
            sandboxName: workspace.sandboxName,
            sessionId: result.sessionId,
            ...(result.worktreeBranch ? { worktreeBranch: result.worktreeBranch } : {}),
            reply: result.reply ?? "",
            timedOut: Boolean(result.timedOut),
          };
        },
      });

    offTools.push(registerListTool("list_workspace_agents"));
    offTools.push(registerInvokeTool("invoke_workspace_agent"));
    // Keep backwards-compatible aliases for existing saved schedules & prompts
    offTools.push(registerListTool("list_sandbox_agents"));
    offTools.push(registerInvokeTool("invoke_sandbox_agent"));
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

    // --- Persona CRUD Routes ---
    {
      path: `${API_PREFIX}/create`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<CreatePersonaInput>(req);
        const persona = await store.createPersona(body);
        await registerPresetForPersona(persona, store.listPersonas().length);
        notifyPresetsUpdated();
        return { persona, state: await buildStateSnapshot() };
      }, true),
    },
    {
      path: `${API_PREFIX}/update`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<UpdatePersonaInput>(req);
        const { persona } = await store.updatePersona(body);
        await registerPresetForPersona(persona);
        notifyPresetsUpdated();
        refreshLiveSessions({ personaId: persona.id });
        return { persona, state: await buildStateSnapshot() };
      }, true),
    },
    {
      path: `${API_PREFIX}/delete`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<{ id?: string }>(req);
        const id = String(body.id ?? "").trim();
        if (!id) throw new Error("Persona id is required.");
        await unregisterPresetForPersona(id);
        await store.deletePersona(id);
        notifyPresetsUpdated();
        return { deleted: id, state: await buildStateSnapshot() };
      }, true),
    },

    // --- Workspace Sandbox Configuration & Lifecycle Routes ---
    {
      path: `${API_PREFIX}/workspace/update`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<UpdateWorkspaceSandboxInput>(req);
        const { workspace, policyPath, policyChanged } = await store.updateWorkspace(body);
        await openshell.lintPolicy(policyPath);
        ensureEnvironmentRegisteredForWorkspace(workspace);
        refreshLiveSessions({ workspaceKey: workspace.key });
        if (policyChanged) {
          await openshell.applyPolicyIfExists(workspace.sandboxName, policyPath);
        }
        return { workspace, state: await buildStateSnapshot() };
      }, true),
    },
    {
      path: `${API_PREFIX}/workspace/lifecycle`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<{
          workspacePath?: string;
          workspaceId?: string;
          action?: WorkspaceLifecycleAction;
        }>(req);
        const { workspace, policyPath } = await resolveTargetWorkspaceInput({
          workspaceId: body.workspaceId,
          workspacePath: body.workspacePath,
        });

        let syncSummary: { pushed?: number; pulled?: number; deleted?: number } | undefined;
        switch (body.action) {
          case "wake":
            await openshell.ensureWorkspaceRunning(workspace, policyPath);
            syncSummary = await sync.syncBeforeTurn(workspace);
            break;
          case "sleep":
            await sync.syncAfterTurn(workspace).catch(() => {});
            await openshell.sleepSandbox(workspace.sandboxName);
            break;
          case "stop":
            await sync.syncAfterTurn(workspace).catch(() => {});
            await openshell.stopSandbox(workspace.sandboxName);
            break;
          case "reset":
            await sync.clearManifest(workspace.key);
            sync.invalidateSandboxCache(workspace.sandboxName, workspace.key);
            await openshell.resetWorkspaceSandbox(workspace, policyPath);
            syncSummary = await sync.syncBeforeTurn(workspace);
            break;
          case "sync":
            await openshell.ensureWorkspaceRunning(workspace, policyPath);
            syncSummary = await sync.syncBidirectionalNow(workspace);
            break;
          default:
            throw new Error(`Unsupported workspace sandbox action: ${String(body.action)}`);
        }

        return {
          action: body.action,
          workspaceKey: workspace.key,
          sandboxName: workspace.sandboxName,
          syncSummary,
          state: await buildStateSnapshot(),
        };
      }, true),
    },
    {
      path: `${API_PREFIX}/workspace/logs`,
      methods: ["GET"],
      fetch: wrapHandler(async (req) => {
        const url = new URL(req.url);
        const workspaceId = url.searchParams.get("workspaceId")?.trim() || undefined;
        const workspacePath = url.searchParams.get("workspacePath")?.trim() || undefined;
        const tail = Number(url.searchParams.get("tail") || "100");
        const { workspace } = await resolveTargetWorkspaceInput({ workspaceId, workspacePath });
        const logs = await openshell.getLogs(
          workspace.sandboxName,
          Number.isFinite(tail) ? tail : 100
        );
        return { sandboxName: workspace.sandboxName, workspacePath: workspace.workspacePath, logs };
      }, false),
    },

    // --- Session, Team Chat, Task Run, and Schedule Routes ---
    {
      path: `${API_PREFIX}/chat`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<{
          id?: string;
          workspaceId?: string;
          workspacePath?: string;
          title?: string;
          initialPrompt?: string;
        }>(req);
        const id = String(body.id ?? "").trim();
        const persona = id ? store.getPersona(id) : undefined;
        if (id && !persona) throw new Error(`Agent persona "${id}" not found.`);

        const { workspace } = await resolveTargetWorkspaceInput({
          workspaceId: body.workspaceId,
          workspacePath: body.workspacePath,
        });
        const { sessionId } = await createWorkspaceSession({
          workspace,
          persona,
          kind: "chat",
          title: body.title,
        });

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

        return {
          sessionId,
          workspacePath: workspace.workspacePath,
          sandboxName: workspace.sandboxName,
          agentId: persona?.id,
          presetId: persona ? presetIdForAgent(persona.id) : undefined,
          state: await buildStateSnapshot(),
        };
      }, true),
    },
    {
      path: `${API_PREFIX}/team-chat`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<CreateTeamChatInput>(req);
        const sessionController = safeService<SessionControllerLike>(ctx, "sessionController");
        if (!sessionController) throw new Error("Session controller is not available yet.");

        const memberIds = [
          ...new Set((body.memberAgentIds ?? []).map((s) => String(s).trim()).filter(Boolean)),
        ];
        for (const mid of memberIds) {
          if (!store.getPersona(mid)) throw new Error(`Unknown specialist persona "${mid}".`);
        }

        const leadPersona = body.leadAgentId?.trim()
          ? store.getPersona(body.leadAgentId.trim())
          : undefined;
        if (body.leadAgentId?.trim() && !leadPersona) {
          throw new Error(`Unknown lead persona "${body.leadAgentId}".`);
        }

        const { workspace } = await resolveTargetWorkspaceInput({
          workspaceId: body.workspaceId,
          workspacePath: body.workspacePath,
        });

        const teamTitle = (
          body.title?.trim() ||
          (leadPersona ? `Team: ${leadPersona.name}` : `Team: ${workspace.title}`)
        ).slice(0, 100);
        const sessionId = `team-${randomUUID().slice(0, 8)}`;

        pendingTeamRosters.set(sessionId, memberIds);
        pendingSessionMeta.set(sessionId, {
          workspacePath: workspace.workspacePath,
          workspaceId: workspace.workspaceId,
          agentId: leadPersona?.id,
          kind: "team",
        });

        try {
          await store.setTeamRoster(sessionId, {
            memberAgentIds: memberIds,
            workspacePath: workspace.workspacePath,
            title: teamTitle,
            createdAt: new Date().toISOString(),
          });

          const presetId = leadPersona ? presetIdForAgent(leadPersona.id) : undefined;
          if (leadPersona && !presetDisposers.has(leadPersona.id)) {
            await registerPresetForPersona(leadPersona);
          }

          await store.bindSession({
            sessionId,
            workspacePath: workspace.workspacePath,
            workspaceId: workspace.workspaceId,
            agentId: leadPersona?.id,
            kind: "team",
            title: teamTitle,
            createdAt: new Date().toISOString(),
          });

          const createReq = workspace.workspaceId
            ? {
                sessionId,
                workspaceId: workspace.workspaceId,
                ...(presetId ? { agentPreset: presetId } : {}),
              }
            : {
                sessionId,
                cwd: workspace.workspacePath,
                ...(presetId ? { agentPreset: presetId } : {}),
              };

          const created = await sessionController.create(createReq);
          const resolved = await sessionController.resolveAgent(created.sessionId);
          if ("error" in resolved) throw resolved.error;

          const teamSvc = safeService<AgentTeamServiceLike>(ctx, "agentTeams");
          if (teamSvc?.setEnabled) {
            await teamSvc.setEnabled(resolved.agent, true, lifetime.signal);
          }

          await sessionController
            .rename({ sessionId: created.sessionId, title: teamTitle })
            .catch(() => {});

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
            workspacePath: workspace.workspacePath,
            sandboxName: workspace.sandboxName,
            teamEnabled: Boolean(teamSvc?.isEnabled?.(resolved.agent)),
            leadAgentId: leadPersona?.id,
            memberAgentIds: memberIds,
            state: await buildStateSnapshot(),
          };
        } finally {
          pendingTeamRosters.delete(sessionId);
          pendingSessionMeta.delete(sessionId);
        }
      }, true),
    },
    {
      path: `${API_PREFIX}/run`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<{
          id?: string;
          workspaceId?: string;
          workspacePath?: string;
          task?: string;
          isolateWorktree?: boolean;
          wait?: boolean;
          timeoutSec?: number;
        }>(req);
        const id = String(body.id ?? "").trim();
        const task = String(body.task ?? "").trim();
        const persona = store.getPersona(id);
        if (!persona) throw new Error(`Agent persona "${id}" not found.`);
        if (!task) throw new Error("Task prompt is required.");

        const { workspace } = await resolveTargetWorkspaceInput({
          workspaceId: body.workspaceId,
          workspacePath: body.workspacePath,
        });
        const res = await runPersonaTaskInWorkspace({
          workspace,
          persona,
          task,
          isolateWorktree: body.isolateWorktree === true,
          wait: body.wait === true,
          timeoutSec: body.timeoutSec,
          signal: lifetime.signal,
        });
        return {
          ...res,
          agentId: persona.id,
          workspacePath: workspace.workspacePath,
          sandboxName: workspace.sandboxName,
          state: await buildStateSnapshot(),
        };
      }, true),
    },
    {
      path: `${API_PREFIX}/schedule`,
      methods: ["POST"],
      fetch: wrapHandler(async (req) => {
        const body = await readJsonBody<CreateAgentScheduleInput>(req);
        const persona = store.getPersona(String(body.id ?? "").trim());
        if (!persona) throw new Error(`Agent persona "${body.id}" not found.`);
        const scheduleSvc = safeService<ScheduleServiceLike>(ctx, "schedule");
        if (!scheduleSvc?.create) throw new Error("DSH Schedule service is not active.");
        const title = String(body.title ?? "").trim();
        const prompt = String(body.prompt ?? "").trim();
        if (!title) throw new Error("Schedule title is required.");
        if (!prompt) throw new Error("Schedule prompt is required.");

        const { workspace } = await resolveTargetWorkspaceInput({
          workspaceId: body.workspaceId,
          workspacePath: body.workspacePath || persona.defaultWorkspacePath,
        });

        const timing = toScheduleTiming(body.timing);
        if (body.mode === "persistent") {
          let sessionId = persona.defaultSessionId;
          const existingBinding = sessionId ? store.getSessionBinding(sessionId) : undefined;
          if (
            !sessionId ||
            existingBinding?.agentId !== persona.id ||
            existingBinding?.workspacePath !== workspace.workspacePath
          ) {
            const created = await createWorkspaceSession({
              workspace,
              persona,
              kind: "schedule",
              title: `${persona.name} (${workspace.title})`,
            });
            sessionId = created.sessionId;
            await store.setDefaultSession(persona.id, sessionId, workspace.workspacePath);
          }
          const createdTask = await scheduleSvc.create({
            title,
            prompt,
            timing,
            target: { kind: "session", sessionId },
          });
          return { task: createdTask, sessionId, state: await buildStateSnapshot() };
        }

        // Each run starts a new session in the persona's own mode, so it uses the
        // persona's instructions, permissions, and model directly.
        if (!presetDisposers.has(persona.id)) {
          await registerPresetForPersona(persona);
        }
        const createdTask = await scheduleSvc.create({
          title,
          prompt,
          timing,
          target: {
            kind: "new",
            create: { cwd: workspace.workspacePath, agentPreset: presetIdForAgent(persona.id) },
          },
        });
        return { task: createdTask, state: await buildStateSnapshot() };
      }, true),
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
    ctx.logger?.info?.(
      "[dsh-openshell-agents] Registered %d authenticated API routes under %s",
      routeDisposers.length,
      API_PREFIX
    );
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
    openshell.stopIdleWatchdog();
    for (const timer of postSyncTimers.values()) {
      clearTimeout(timer);
    }
    postSyncTimers.clear();
    for (const rel of turnReleases.values()) {
      try {
        rel();
      } catch {
        /* ignore */
      }
    }
    turnReleases.clear();
    liveBoundSessions.clear();
    try {
      offAgentCreated?.();
    } catch {
      /* ignore */
    }
    try {
      offSessionEvent?.();
    } catch {
      /* ignore */
    }
    try {
      offMcpStatus?.();
    } catch {
      /* ignore */
    }
    try {
      offPresetSelected?.();
    } catch {
      /* ignore */
    }
    for (const off of offTools) {
      try {
        off();
      } catch {
        /* ignore */
      }
    }
    for (const off of envDisposers.values()) {
      try {
        off();
      } catch {
        /* ignore */
      }
    }
    envDisposers.clear();
    for (const off of presetDisposers.values()) {
      void off().catch(() => {});
    }
    presetDisposers.clear();
    for (const off of routeDisposers) {
      try {
        off();
      } catch {
        /* ignore */
      }
    }
    routeDisposers = [];
  };
}
