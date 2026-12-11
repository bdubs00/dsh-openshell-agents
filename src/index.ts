import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  AgentLike,
  AgentTeamServiceLike,
  ConnectionFetchRegistration,
  EnvironmentTransport,
  HostContext,
  ScheduleServiceLike,
  SessionControllerLike,
  SessionLike,
  WorkspaceEntityLike,
  WorkspaceRegistryLike,
} from "./host-types.js";
import { DEFAULT_BASE_IMAGE, OpenShellManager } from "./openshell.js";
import { DEV_PRESET_DOMAINS } from "./policy.js";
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

function resolveDefaultHostWorkspace(ctx: HostContext, store: AgentStore): { workspaceId?: string; cwd: string } {
  const registry = safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry");
  const agentWsIds = new Set(store.listAgents().map((a) => a.workspaceId).filter(Boolean));
  if (registry && typeof registry.list === "function") {
    const all = [...registry.list()];
    const nonAgent = all.find((ws) => !agentWsIds.has(ws.id));
    if (nonAgent) return { workspaceId: nonAgent.id, cwd: nonAgent.path };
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

function buildAgentSystemPrompt(agent: AgentDefinition): string {
  const sections: string[] = [
    `You are "${agent.name}" (agent id: ${agent.id}, sandbox: ${sandboxNameFor(agent.id)}), a dedicated specialist agent running inside your own isolated Linux workspace.`,
  ];
  if (agent.description) {
    sections.push(`Role summary: ${agent.description}`);
  }
  sections.push(
    [
      "Environment details:",
      "- Your persistent working directory is `/workspace` (files here persist across conversations and scheduled runs until the agent is reset).",
      "- Pre-installed toolchain: Node.js 24, Python 3 (with pip and uv), Go, git, GitHub CLI (`gh`), ripgrep (`rg`), jq, sqlite3, and build-essential.",
      `- Network policy: ${describeNetworkPolicy(agent)}`,
      "- Your file tools (`read`, `write`, `edit`, `glob`, `grep`) and `bash` execute directly inside your isolated workspace.",
    ].join("\n")
  );
  if (agent.instructions) {
    sections.push(`Agent instructions:\n${agent.instructions}`);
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
    "2. Isolated OpenShell **Specialist Agents** via `list_sandbox_agents` and `invoke_sandbox_agent` (which is concurrency-safe and can be called in parallel across multiple specialists).",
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

  const envDisposers = new Map<string, () => void>();
  const pendingBindings = new Map<string, string>();
  const pendingTeamRosters = new Map<string, string[]>();
  const lifetime = new AbortController();

  // Ensure each Agent has a dedicated native DSH Workspace so its chats group neatly in the sidebar instead of "Ungrouped".
  const ensureAgentWorkspace = async (agent: AgentDefinition): Promise<WorkspaceEntityLike | undefined> => {
    const wsRegistry = safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry");
    if (!wsRegistry) return undefined;
    const dir = agent.workspacePath || store.workspacePathFor(agent.id);
    await mkdir(dir, { recursive: true });
    let ws = agent.workspaceId ? wsRegistry.get(agent.workspaceId) : undefined;
    if (!ws) {
      ws = await wsRegistry.create(dir, `Agent: ${agent.name}`);
      await store.setWorkspaceLink(agent.id, ws.id, ws.path);
    }
    return ws;
  };

  const syncAllAgentWorkspaces = async (): Promise<void> => {
    for (const agent of store.listAgents()) {
      try {
        await ensureAgentWorkspace(agent);
      } catch (err) {
        ctx.logger?.warn?.("[dsh-openshell-agents] Workspace sync failed for %s: %s", agent.id, String(err));
      }
    }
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

  // Sync DSH Workspaces for existing Agents as soon as workspaceRegistry is ready
  if (safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry")) {
    void syncAllAgentWorkspaces();
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["workspaceRegistry"], () => {
      void syncAllAgentWorkspaces();
    });
  }

  // Resolve which Agent (if any) owns a Session: direct binding, Agent Workspace cwd, or parent subagent lineage.
  const resolveAgentForSession = (
    session: SessionLike
  ): { agentDef: AgentDefinition; inheritedFromParent: boolean } | undefined => {
    const directId = pendingBindings.get(session.id) ?? store.getAgentIdForSession(session.id);
    if (directId) {
      const def = store.getAgent(directId);
      if (def) return { agentDef: def, inheritedFromParent: false };
    }

    // If user clicked the native "+" New Session button on an Agent's Workspace in the sidebar, bind automatically!
    const byWs = store.getAgentByWorkspacePath(session.header?.cwd);
    if (byWs) {
      const isSubagent = session.header?.origin === "subagent";
      return { agentDef: byWs, inheritedFromParent: isSubagent };
    }

    // Propagate parent's OpenShell sandbox to subagent / native Agent Team children!
    const parentId = session.header?.parentSession;
    if (parentId) {
      const parentAgentId = pendingBindings.get(parentId) ?? store.getAgentIdForSession(parentId);
      if (parentAgentId) {
        const def = store.getAgent(parentAgentId);
        if (def) return { agentDef: def, inheritedFromParent: true };
      }
      const parentSession = ctx.sessions?.get(parentId);
      if (parentSession) {
        const inherited = resolveAgentForSession(parentSession);
        if (inherited) return { agentDef: inherited.agentDef, inheritedFromParent: true };
      }
    }

    return undefined;
  };

  const bindAgentRuntime = async (agent: AgentLike): Promise<void> => {
    // 0. If this session is a coordinated Team Chat with a specialist roster, inject the Team roster prompt
    const teamMemberIds = pendingTeamRosters.get(agent.id) ?? store.getTeamRoster(agent.id)?.memberAgentIds;
    if (teamMemberIds && teamMemberIds.length > 0) {
      const sysPrompt = safeService<HostContext["systemPrompt"]>(agent.ctx, "systemPrompt");
      sysPrompt?.section?.({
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
    }

    const match = resolveAgentForSession(agent.session);
    if (!match) return;
    const { agentDef: def, inheritedFromParent } = match;

    // Persist binding for workspace-created non-subagent sessions so UI badges & recent list always know the owner
    if (!inheritedFromParent && !store.getAgentIdForSession(agent.id)) {
      await store.bindSession({
        sessionId: agent.id,
        agentId: def.id,
        kind: "chat",
        title: `Agent: ${def.name}`,
        createdAt: new Date().toISOString(),
      });
    }

    // 1. Inject Agent persona (for direct Agent sessions; subagent children keep their own delegated role prompt)
    if (!inheritedFromParent) {
      const agentSysPrompt = safeService<HostContext["systemPrompt"]>(agent.ctx, "systemPrompt");
      agentSysPrompt?.section?.({
        name: "dsh-openshell-agents:persona",
        order: 250,
        interpolate: false,
        text: () => {
          const current = store.getAgent(def.id) ?? def;
          return buildAgentSystemPrompt(current);
        },
      });
    }

    // 2. Configure sandbox mode & approval policy (OpenShell provides the real container + Landlock + network sandbox)
    const sandboxPolicy = safeService<HostContext["sandboxPolicy"]>(ctx, "sandboxPolicy");
    const currentSandbox = sandboxPolicy?.resolve?.({ session: agent.session })?.mode;
    if (currentSandbox !== "danger-full-access") {
      agent.session.append("sandbox/mode", { mode: "danger-full-access" });
    }

    const desiredApproval: "ask" | "never" = def.autoApprove ? "never" : "ask";
    const approvalSvc = safeService<HostContext["approval"]>(ctx, "approval");
    const currentApproval = approvalSvc?.effectivePolicy?.(agent.session);
    if (currentApproval !== desiredApproval) {
      agent.session.append("approval/policy", { policy: desiredApproval });
    }

    if (!def.autoApprove && typeof agent.ctx.on === "function") {
      agent.ctx.on("tools/pre-execute", async (exec: any, next: () => Promise<any>) => {
        const latest = store.getAgent(def.id) ?? def;
        if (latest.autoApprove) return next();
        if (MUTATING_TOOLS.has(exec?.name)) {
          return {
            kind: "ask",
            reason: `Agent "${latest.name}" wants to run "${exec.name}" inside sandbox ${sandboxNameFor(latest.id)}.`,
            displayReason: { en: `Allow ${latest.name} to run "${exec.name}"?` },
          };
        }
        return next();
      });
    }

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

  const createBoundSession = async (
    agentDef: AgentDefinition,
    kind: "chat" | "task" | "schedule" | "team",
    title?: string
  ): Promise<{ sessionId: string; agent: AgentLike }> => {
    const sessionController = safeService<SessionControllerLike>(ctx, "sessionController");
    if (!sessionController) {
      throw new Error("Session controller is not available yet.");
    }
    const ws = await ensureAgentWorkspace(agentDef);
    const sessionId = `agent-${agentDef.id}-${randomUUID().slice(0, 8)}`;
    pendingBindings.set(sessionId, agentDef.id);
    try {
      await store.bindSession({
        sessionId,
        agentId: agentDef.id,
        kind,
        title: title || agentDef.name,
        createdAt: new Date().toISOString(),
      });
      const createReq = ws
        ? { sessionId, workspaceId: ws.id }
        : { sessionId, cwd: resolveDefaultHostWorkspace(ctx, store).cwd };
      const created = await sessionController.create(createReq);
      const resolved = await sessionController.resolveAgent(created.sessionId);
      if ("error" in resolved) throw resolved.error;
      const finalTitle = (title || agentDef.name).trim().slice(0, 100);
      await sessionController.rename({ sessionId: created.sessionId, title: finalTitle }).catch(() => {});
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
      defaultWorkspace: resolveDefaultHostWorkspace(ctx, store).cwd,
      baseImage: openshell.baseImage,
      openshellHealthy: healthy,
      openshellError: error,
    };
  };

  // Register collision-free, concurrency-safe tools for discovering & invoking isolated OpenShell specialist Agents.
  // Note: DSH's built-in subagent control owns `list_agents`, so we use `list_sandbox_agents` and `invoke_sandbox_agent`.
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
          "Delegate a task to a configured specialist Agent inside its own isolated OpenShell sandbox (/workspace with Node 24, Python 3/uv, Go, git, gh, ripgrep). Concurrency-safe: you may call this in parallel across multiple distinct specialist Agents to run a multi-agent team concurrently. Automatically wakes the sandbox, runs to completion in a tracked Session under that Agent's Workspace, and returns its final reply and Session ID.",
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
        await ensureAgentWorkspace(agent).catch((err) => {
          ctx.logger?.warn?.("[dsh-openshell-agents] Workspace creation warning for %s: %s", agent.id, String(err));
        });
        if (body.startNow) {
          try {
            await openshell.ensureRunning(agent, policyPath);
          } catch (err) {
            unregisterEnvironmentForAgent(agent.id);
            const removed = await store.deleteAgent(agent.id);
            if (removed?.workspaceId) {
              await safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry")?.delete(removed.workspaceId).catch(() => {});
            }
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
        const { agent, policyPath, policyChanged, nameChanged } = await store.updateAgent(body);
        await openshell.lintPolicy(policyPath);
        registerEnvironmentForAgent(agent);
        if (nameChanged && agent.workspaceId) {
          const ws = safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry")?.get(agent.workspaceId);
          await ws?.setTitle?.(`Agent: ${agent.name}`).catch(() => {});
        }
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
        await openshell.deleteSandbox(id).catch((err) => {
          ctx.logger?.warn?.("[dsh-openshell-agents] Sandbox cleanup warning for %s: %s", id, String(err));
        });
        const removed = await store.deleteAgent(id);
        if (removed?.workspaceId) {
          await safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry")?.delete(removed.workspaceId).catch(() => {});
        }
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
        const { sessionId } = await createBoundSession(def, "chat", body.title || `${def.name} Chat`);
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
        return { sessionId, agentId: def.id, state: await buildStateSnapshot() };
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

          let createReq: { sessionId: string; workspaceId?: string; cwd?: string };
          if (leadDef) {
            await store.bindSession({
              sessionId,
              agentId: leadDef.id,
              kind: "team",
              title: teamTitle,
              createdAt: new Date().toISOString(),
            });
            const ws = await ensureAgentWorkspace(leadDef);
            createReq = ws ? { sessionId, workspaceId: ws.id } : { sessionId, cwd: resolveDefaultHostWorkspace(ctx, store).cwd };
          } else {
            const defWs = resolveDefaultHostWorkspace(ctx, store);
            createReq = defWs.workspaceId ? { sessionId, workspaceId: defWs.workspaceId } : { sessionId, cwd: defWs.cwd };
          }

          const created = await sessionController.create(createReq);
          const resolved = await sessionController.resolveAgent(created.sessionId);
          if ("error" in resolved) throw resolved.error;

          // Enable DSH's native Agent Teams mode (Shared tasks board + team_task_* + subagent tools)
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
          target: { kind: "new", create: { cwd: resolveDefaultHostWorkspace(ctx, store).cwd } },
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
    try { offAgentCreated?.(); } catch { /* ignore */ }
    for (const off of offTools) {
      try { off(); } catch { /* ignore */ }
    }
    for (const off of envDisposers.values()) {
      try { off(); } catch { /* ignore */ }
    }
    envDisposers.clear();
    for (const off of routeDisposers) {
      try { off(); } catch { /* ignore */ }
    }
    routeDisposers = [];
  };
}
