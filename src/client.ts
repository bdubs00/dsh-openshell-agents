import * as React from "react";
import type {
  AgentDefinition,
  AgentLifecycleAction,
  AgentsStateSnapshot,
  AgentView,
  CreateAgentInput,
  CreateTeamChatInput,
  NetworkAccessMode,
  NetworkPreset,
  ScheduleTimingInput,
  SessionAgentIdentity,
} from "./types.js";

const h = React.createElement;

const PANEL_ID = "agents";
const PANEL_ORDER = -10;
const NS = "dsh-openshell-agents";
const STYLE_ID = "dsh-os-agents-ui-style";
const API_PREFIX = "/api/dsh-openshell-agents";
const MUTATION_HEADERS: Record<string, string> = {
  "content-type": "application/json",
  "x-dsh-openshell-agents": "1",
};

interface ClientContext {
  slots?: {
    register(meta: Record<string, unknown>, render: (...args: any[]) => React.ReactNode): (() => void) | void;
    inject?(slotName: string, callback: () => (() => void) | void): (() => void) | void;
  };
  locale?: {
    register?(ns: string, dict: Record<string, Record<string, string>>): (() => void) | void;
    bind?(ns: string): (key: string) => string;
  };
  effect?(callback: () => void | (() => void), label?: string): (() => void) | void;
  inject?(deps: readonly string[], callback: (scope: any) => void | (() => void)): (() => void) | void;
  get?<T = any>(key: string): T | undefined;
}

function resolveApiUrl(path: string): string {
  if (typeof path !== "string" || path.charAt(0) !== "/" || path.charAt(1) === "/") return path;
  if (typeof document === "undefined" || !document.baseURI) return path;
  try {
    const url = new URL(document.baseURI);
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return new URL(path.slice(1), url.href).href;
  } catch {
    return path;
  }
}

async function callApi<T = any>(subpath: string, init?: RequestInit): Promise<T> {
  const url = resolveApiUrl(`${API_PREFIX}${subpath}`);
  const res = await fetch(url, {
    credentials: "same-origin",
    ...init,
  });
  const text = await res.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Unexpected response (HTTP ${res.status})`);
  }
  if (!res.ok || !parsed?.ok) {
    throw new Error(parsed?.error || `Request failed (HTTP ${res.status})`);
  }
  return parsed.data as T;
}

const CSS = `
.dsh-ag-root{box-sizing:border-box;height:100%;min-height:0;overflow-y:auto;display:flex;flex-direction:column;align-items:center;padding:28px clamp(16px,4vw,44px) 56px;color:var(--dsw-alias-label-primary,#ececec);font-family:inherit}
.dsh-ag-wrap{width:100%;max-width:980px;display:flex;flex-direction:column;gap:20px}
.dsh-ag-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}
.dsh-ag-title-box{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}
.dsh-ag-title{margin:0;font-size:22px;font-weight:600;line-height:28px;color:var(--dsw-alias-label-primary,#ececec)}
.dsh-ag-sub{margin:0;font-size:13px;line-height:19px;color:var(--dsw-alias-label-secondary,#9b9b9b)}
.dsh-ag-head-actions{display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap}
.dsh-ag-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.12));background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,0.04));color:var(--dsw-alias-label-primary,#ececec);font-size:13px;font-weight:500;cursor:pointer;transition:background .15s,border-color .15s,opacity .15s;white-space:nowrap}
.dsh-ag-btn:hover:not(:disabled){background:var(--dsw-alias-bg-hover,rgba(255,255,255,0.09))}
.dsh-ag-btn:disabled{opacity:.5;cursor:not-allowed}
.dsh-ag-btn-primary{background:var(--dsw-alias-brand-primary,#d97757);border-color:transparent;color:#fff}
.dsh-ag-btn-primary:hover:not(:disabled){filter:brightness(1.08);background:var(--dsw-alias-brand-primary,#d97757)}
.dsh-ag-btn-danger{color:#ef4444;border-color:rgba(239,68,68,0.35)}
.dsh-ag-btn-danger:hover:not(:disabled){background:rgba(239,68,68,0.12)}
.dsh-ag-btn-sm{height:28px;padding:0 10px;font-size:12px;border-radius:7px}
.dsh-ag-banner{padding:10px 14px;border-radius:10px;font-size:13px;line-height:18px;display:flex;align-items:center;justify-content:space-between;gap:12px}
.dsh-ag-banner-ok{background:rgba(34,197,94,0.12);border:1px solid rgba(34,197,94,0.3);color:#4ade80}
.dsh-ag-banner-err{background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.3);color:#f87171}
.dsh-ag-banner-warn{background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.3);color:#fbbf24}
.dsh-ag-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,420px),1fr));gap:14px}
.dsh-ag-card{display:flex;flex-direction:column;gap:12px;padding:16px 18px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1));background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,0.03))}
.dsh-ag-card-top{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.dsh-ag-card-id{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}
.dsh-ag-name-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-ag-name{font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary,#ececec)}
.dsh-ag-slug{font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--dsw-alias-label-tertiary,#888);background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,0.05));padding:1px 6px;border-radius:5px}
.dsh-ag-status{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:500;padding:2px 8px;border-radius:999px;border:1px solid transparent;flex-shrink:0}
.dsh-ag-dot{width:7px;height:7px;border-radius:999px;display:inline-block}
.dsh-ag-st-ready{background:rgba(34,197,94,0.12);color:#4ade80;border-color:rgba(34,197,94,0.25)}
.dsh-ag-st-ready .dsh-ag-dot{background:#22c55e}
.dsh-ag-st-sleeping{background:rgba(245,158,11,0.12);color:#fbbf24;border-color:rgba(245,158,11,0.25)}
.dsh-ag-st-sleeping .dsh-ag-dot{background:#f59e0b}
.dsh-ag-st-stopped,.dsh-ag-st-not-created{background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,0.05));color:var(--dsw-alias-label-secondary,#9b9b9b);border-color:var(--dsw-alias-border-l2,rgba(255,255,255,0.08))}
.dsh-ag-st-stopped .dsh-ag-dot,.dsh-ag-st-not-created .dsh-ag-dot{background:#737373}
.dsh-ag-st-creating{background:rgba(59,130,246,0.12);color:#60a5fa;border-color:rgba(59,130,246,0.25)}
.dsh-ag-st-creating .dsh-ag-dot{background:#3b82f6}
.dsh-ag-st-error{background:rgba(239,68,68,0.12);color:#f87171;border-color:rgba(239,68,68,0.25)}
.dsh-ag-st-error .dsh-ag-dot{background:#ef4444}
.dsh-ag-desc{margin:0;font-size:13px;line-height:19px;color:var(--dsw-alias-label-secondary,#a3a3a3)}
.dsh-ag-pills{display:flex;flex-wrap:wrap;gap:6px}
.dsh-ag-pill{font-size:11px;line-height:16px;padding:2px 8px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,0.05));color:var(--dsw-alias-label-secondary,#a3a3a3);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.08))}
.dsh-ag-actions{display:flex;flex-wrap:wrap;gap:7px;padding-top:4px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.08))}
.dsh-ag-more-bar{display:flex;flex-wrap:wrap;gap:6px;padding-top:6px;border-top:1px dashed var(--dsw-alias-border-l2,rgba(255,255,255,0.08))}
.dsh-ag-sublist{display:flex;flex-direction:column;gap:4px;padding-top:4px}
.dsh-ag-sublabel{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary,#888)}
.dsh-ag-chips{display:flex;flex-wrap:wrap;gap:6px}
.dsh-ag-chip{font-size:12px;padding:3px 9px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1));background:transparent;color:var(--dsw-alias-label-primary,#ececec);cursor:pointer;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ag-chip:hover{background:var(--dsw-alias-bg-hover,rgba(255,255,255,0.08))}
.dsh-ag-empty{padding:36px 24px;border-radius:14px;border:1px dashed var(--dsw-alias-border-l2,rgba(255,255,255,0.14));text-align:center;display:flex;flex-direction:column;align-items:center;gap:12px;background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,0.02))}
.dsh-ag-empty-title{margin:0;font-size:16px;font-weight:600}
.dsh-ag-empty-desc{margin:0;font-size:13px;color:var(--dsw-alias-label-secondary,#9b9b9b);max-width:520px;line-height:20px}
.dsh-ag-empty-btns{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:4px}
.dsh-ag-backdrop{position:fixed;inset:0;background:rgba(0,0,0,0.62);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px}
.dsh-ag-modal{width:100%;max-width:580px;max-height:90vh;overflow-y:auto;border-radius:14px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.14));background:var(--dsw-alias-bg-base,#1c1c1e);color:var(--dsw-alias-label-primary,#ececec);padding:20px 22px;display:flex;flex-direction:column;gap:14px;box-shadow:0 20px 50px rgba(0,0,0,0.45)}
.dsh-ag-modal-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
.dsh-ag-modal-title{margin:0;font-size:17px;font-weight:600}
.dsh-ag-field{display:flex;flex-direction:column;gap:5px}
.dsh-ag-label{font-size:12px;font-weight:500;color:var(--dsw-alias-label-primary,#ececec)}
.dsh-ag-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,#8e8e93);line-height:16px}
.dsh-ag-input,.dsh-ag-textarea,.dsh-ag-select{box-sizing:border-box;width:100%;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.15));background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,0.05));color:var(--dsw-alias-label-primary,#ececec);font-size:13px;font-family:inherit;padding:8px 10px;outline:none}
.dsh-ag-input:focus,.dsh-ag-textarea:focus,.dsh-ag-select:focus{border-color:var(--dsw-alias-brand-primary,#d97757)}
.dsh-ag-textarea{min-height:84px;resize:vertical;line-height:19px}
.dsh-ag-row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media (max-width:540px){.dsh-ag-row{grid-template-columns:1fr}}
.dsh-ag-check{display:flex;align-items:flex-start;gap:9px;cursor:pointer;font-size:13px;line-height:18px}
.dsh-ag-check input{margin-top:3px;accent-color:var(--dsw-alias-brand-primary,#d97757)}
.dsh-ag-roster{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1));background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,0.03))}
.dsh-ag-modal-foot{display:flex;justify-content:flex-end;gap:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))}
.dsh-ag-logbox{margin:0;padding:12px;border-radius:8px;background:rgba(0,0,0,0.35);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1));font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:17px;max-height:55vh;overflow:auto;white-space:pre-wrap;word-break:break-word}
.dsh-ag-env-row{cursor:pointer}
.dsh-ag-env-place{display:flex;flex-wrap:wrap;align-items:baseline;min-width:0;height:1lh;overflow:hidden;white-space:nowrap}
.dsh-ag-env-name{flex:0 1 auto;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;font-weight:500}
.dsh-ag-env-detail{flex:1 1 0;min-width:4em;overflow:hidden;color:var(--dsw-alias-label-tertiary,#8a8a8a);text-overflow:ellipsis}
.dsh-ag-env-detail::before{padding:0 4px;content:"·"}
.dsh-ag-chat-badge{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:999px;border:1px solid rgba(217,119,87,0.35);background:rgba(217,119,87,0.12);color:var(--dsw-alias-label-primary,#ececec);font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis;transition:background .15s,border-color .15s}
.dsh-ag-chat-badge:hover{background:rgba(217,119,87,0.2);border-color:rgba(217,119,87,0.55)}
.dsh-ag-chat-badge-sb{color:var(--dsw-alias-label-secondary,#a3a3a3);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px}
.dsh-ag-row-lead{display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-brand-primary,#d97757);opacity:0.9}
.dsh-ag-row-hover{font-size:11.5px;color:var(--dsw-alias-label-secondary,#a3a3a3);display:flex;align-items:center;gap:6px;padding:2px 0}
`;

function ensureStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = STYLE_ID;
  el.textContent = CSS;
  (document.head ?? document.documentElement).appendChild(el);
}

function AgentsSidebarIcon(props: { size?: number }) {
  const size = typeof props?.size === "number" ? props.size : 16;
  return h(
    "svg",
    {
      viewBox: "0 0 16 16",
      width: size,
      height: size,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.4,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
      focusable: "false",
    } as React.SVGProps<SVGSVGElement>,
    h("rect", { x: 2.5, y: 4.5, width: 11, height: 8.5, rx: 2.2 }),
    h("path", { d: "M8 2v2.5" }),
    h("circle", { cx: 8, cy: 1.7, r: 0.7, fill: "currentColor", stroke: "none" }),
    h("circle", { cx: 6, cy: 8.5, r: 0.9, fill: "currentColor", stroke: "none" }),
    h("circle", { cx: 10, cy: 8.5, r: 0.9, fill: "currentColor", stroke: "none" }),
    h("path", { d: "M6 11h4" })
  );
}

function SandboxCubeIcon(props: { size?: number }) {
  const size = typeof props?.size === "number" ? props.size : 16;
  return h(
    "svg",
    {
      viewBox: "0 0 16 16",
      width: size,
      height: size,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.35,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
      focusable: "false",
    } as React.SVGProps<SVGSVGElement>,
    h("path", { d: "M8 1.8 13.4 4.9v6.2L8 14.2 2.6 11.1V4.9L8 1.8Z" }),
    h("path", { d: "M8 8 13.4 4.9" }),
    h("path", { d: "M8 8 2.6 4.9" }),
    h("path", { d: "M8 8v6.2" })
  );
}

// Shared reactive cache so header badges, hero badges, Environment row, and sidebar session rows stay in sync.
let cachedAgents: AgentView[] = [];
let cachedSessionMap: Record<string, SessionAgentIdentity> = {};
let cacheFetchedAt = 0;
let cacheInFlight: Promise<void> | null = null;
const cacheListeners = new Set<() => void>();

function notifyCache(): void {
  for (const fn of cacheListeners) {
    try { fn(); } catch { /* ignore */ }
  }
}

function updateCacheFromSnapshot(snap: AgentsStateSnapshot | undefined): void {
  if (!snap) return;
  cachedAgents = snap.agents ?? [];
  cachedSessionMap = snap.sessionMap ?? {};
  cacheFetchedAt = Date.now();
  notifyCache();
}

function ensureCacheFresh(force = false): void {
  if (cacheInFlight) return;
  if (!force && cacheFetchedAt > 0 && Date.now() - cacheFetchedAt < 12_000) return;
  cacheInFlight = callApi<AgentsStateSnapshot>("/state")
    .then((snap) => updateCacheFromSnapshot(snap))
    .catch(() => {})
    .finally(() => {
      cacheInFlight = null;
    });
}

function useAgentsCache(active = true): { agents: AgentView[]; sessionMap: Record<string, SessionAgentIdentity> } {
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    if (!active) return;
    const onUpdate = () => setTick((n) => n + 1);
    cacheListeners.add(onUpdate);
    ensureCacheFresh();
    return () => {
      cacheListeners.delete(onUpdate);
    };
  }, [active]);
  return { agents: cachedAgents, sessionMap: cachedSessionMap };
}

function resolveSessionAgentInfo(
  sessionId: string | undefined,
  envSel: { id?: string; cwd?: string } | null | undefined,
  agents: AgentView[],
  sessionMap: Record<string, SessionAgentIdentity>
): { agentName: string; agentId?: string; sandboxName: string; cwd: string; networkPreset?: NetworkPreset } | null {
  const mapped = sessionId ? sessionMap[sessionId] : undefined;
  const sandboxId = typeof envSel?.id === "string" && envSel.id ? envSel.id : mapped?.sandboxName;
  if (!sandboxId) return null;
  const matched = agents.find((a) => a.sandboxName === sandboxId) ?? (mapped ? agents.find((a) => a.id === mapped.agentId) : undefined);
  return {
    agentName: matched?.name || mapped?.agentName || "OpenShell Agent",
    agentId: matched?.id || mapped?.agentId,
    sandboxName: sandboxId,
    cwd: typeof envSel?.cwd === "string" && envSel.cwd ? envSel.cwd : "/workspace",
    networkPreset: matched?.networkPreset || mapped?.networkPreset,
  };
}

function statusLabel(status: AgentView["status"]): string {
  switch (status) {
    case "ready": return "Ready";
    case "sleeping": return "Sleeping";
    case "stopped": return "Stopped";
    case "creating": return "Starting…";
    case "not-created": return "Idle";
    default: return "Attention";
  }
}

function networkLabel(agent: Pick<AgentDefinition, "networkPreset" | "networkAccess" | "customDomains">): string {
  if (agent.networkPreset === "offline") return "Offline";
  const suffix = agent.networkAccess === "read-only" ? " · RO" : "";
  if (agent.networkPreset === "dev") return `Dev Packages${suffix}`;
  if (agent.networkPreset === "research") return `Dev + Research${suffix}`;
  return `Custom (${agent.customDomains.length})${suffix}`;
}

function SandboxEnvironmentRow(props: {
  sessionId?: string;
  useProjection?: (key: string) => any;
  openAgentsPanel: () => void;
}) {
  ensureStyles();
  const envSel = typeof props.useProjection === "function"
    ? props.useProjection("workingDirectoryEnvironment")
    : undefined;
  const { agents, sessionMap } = useAgentsCache(true);
  const info = resolveSessionAgentInfo(props.sessionId, envSel, agents, sessionMap);
  if (!info) return null;

  const tipLines = [
    `OpenShell sandbox: ${info.sandboxName}`,
    `Agent: ${info.agentName}${info.agentId ? ` (@${info.agentId})` : ""}`,
    `Directory: ${info.cwd}`,
    "Click to manage in Agents",
  ];

  return h(
    "div",
    {
      "data-session-panel-row": "",
      "data-session-panel-environment": "",
      className: "dsh-ag-env-row",
      role: "button",
      tabIndex: 0,
      title: tipLines.join("\n"),
      onClick: () => props.openAgentsPanel(),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          props.openAgentsPanel();
        }
      },
    } as any,
    h(
      "span",
      { "data-row-part": "body" },
      h("span", { "data-row-part": "icon", "aria-hidden": "true" }, h(SandboxCubeIcon, { size: 16 })),
      h(
        "span",
        { "data-row-part": "content" },
        h(
          "span",
          { className: "dsh-ag-env-place" },
          h("span", { className: "dsh-ag-env-name" }, info.sandboxName),
          h("span", { className: "dsh-ag-env-detail" }, info.agentName)
        )
      )
    )
  );
}

function ChatAgentBadge(props: {
  sessionId?: string;
  useProjection?: (key: string) => any;
  openAgentsPanel: () => void;
}) {
  ensureStyles();
  const envSel = typeof props.useProjection === "function"
    ? props.useProjection("workingDirectoryEnvironment")
    : undefined;
  const { agents, sessionMap } = useAgentsCache(true);
  const info = resolveSessionAgentInfo(props.sessionId, envSel, agents, sessionMap);
  if (!info) return null;

  return h(
    "button",
    {
      type: "button",
      className: "dsh-ag-chat-badge",
      title: `Talking to ${info.agentName}\nOpenShell sandbox: ${info.sandboxName} (${info.cwd})\nClick to open Agents`,
      onClick: () => props.openAgentsPanel(),
    },
    h(AgentsSidebarIcon, { size: 13 }),
    h("span", null, info.agentName),
    h("span", { className: "dsh-ag-chat-badge-sb" }, `· ${info.sandboxName}`)
  );
}

function SidebarSessionLeadingIcon(props: { sessionId?: string }) {
  ensureStyles();
  const { sessionMap } = useAgentsCache(true);
  const info = props.sessionId ? sessionMap[props.sessionId] : undefined;
  if (!info) return null;
  return h(
    "span",
    {
      className: "dsh-ag-row-lead",
      title: `Agent: ${info.agentName} (${info.sandboxName})`,
      "aria-label": `Agent: ${info.agentName}`,
    },
    h(AgentsSidebarIcon, { size: 13 })
  );
}

function SidebarSessionHoverInfo(props: { sessionId?: string }) {
  ensureStyles();
  const { sessionMap } = useAgentsCache(true);
  const info = props.sessionId ? sessionMap[props.sessionId] : undefined;
  if (!info) return null;
  return h(
    "div",
    { className: "dsh-ag-row-hover" },
    h(SandboxCubeIcon, { size: 12 }),
    h("span", null, `${info.agentName} · ${info.sandboxName}`)
  );
}

type ModalKind =
  | null
  | { type: "create"; preset?: Partial<CreateAgentInput> }
  | { type: "edit"; agent: AgentView }
  | { type: "run"; agent: AgentView }
  | { type: "schedule"; agent: AgentView }
  | { type: "sync"; agent: AgentView }
  | { type: "logs"; agent: AgentView }
  | { type: "delete"; agent: AgentView }
  | { type: "team" };

function AgentFormModal(props: {
  mode: "create" | "edit";
  initial?: Partial<CreateAgentInput> | AgentView;
  providers: string[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (payload: CreateAgentInput & { id?: string }) => Promise<void>;
}) {
  const init = props.initial as Partial<AgentView> | undefined;
  const [name, setName] = React.useState(init?.name ?? "");
  const [id, setId] = React.useState(init?.id ?? "");
  const [description, setDescription] = React.useState(init?.description ?? "");
  const [instructions, setInstructions] = React.useState(init?.instructions ?? "");
  const [networkPreset, setNetworkPreset] = React.useState<NetworkPreset>(init?.networkPreset ?? "dev");
  const [networkAccess, setNetworkAccess] = React.useState<NetworkAccessMode>(init?.networkAccess ?? "full");
  const [domainsText, setDomainsText] = React.useState((init?.customDomains ?? []).join("\n"));
  const [autoApprove, setAutoApprove] = React.useState(init?.autoApprove !== false);
  const [hostSyncPath, setHostSyncPath] = React.useState(init?.hostSyncPath ?? "");
  const [selectedProviders, setSelectedProviders] = React.useState<string[]>(init?.providers ?? []);
  const [cpu, setCpu] = React.useState(init?.cpu ?? 2);
  const [memoryMb, setMemoryMb] = React.useState(init?.memoryMb ?? 4096);
  const [startNow, setStartNow] = React.useState(props.mode === "create");
  const [error, setError] = React.useState<string | null>(null);

  const toggleProvider = (provider: string) => {
    setSelectedProviders((prev) =>
      prev.includes(provider) ? prev.filter((p) => p !== provider) : [...prev, provider]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const customDomains = domainsText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await props.onSubmit({
        id: props.mode === "edit" ? init?.id : id.trim() || undefined,
        name: name.trim(),
        description: description.trim(),
        instructions: instructions.trim(),
        networkPreset,
        networkAccess,
        customDomains,
        providers: selectedProviders,
        autoApprove,
        hostSyncPath: hostSyncPath.trim() || undefined,
        cpu,
        memoryMb,
        startNow: props.mode === "create" ? startNow : undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return h(
    "div",
    { className: "dsh-ag-backdrop", onClick: (e: React.MouseEvent) => { if (e.target === e.currentTarget && !props.busy) props.onClose(); } },
    h(
      "form",
      { className: "dsh-ag-modal", onSubmit: handleSubmit },
      h(
        "div",
        { className: "dsh-ag-modal-head" },
        h("h3", { className: "dsh-ag-modal-title" }, props.mode === "create" ? "New Agent" : `Edit ${init?.name ?? "Agent"}`),
        h("button", { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", onClick: props.onClose, disabled: props.busy }, "Close")
      ),
      error ? h("div", { className: "dsh-ag-banner dsh-ag-banner-err" }, error) : null,
      h(
        "div",
        { className: "dsh-ag-row" },
        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", { className: "dsh-ag-label" }, "Name"),
          h("input", {
            className: "dsh-ag-input",
            required: true,
            maxLength: 64,
            placeholder: "e.g. Research Coder",
            value: name,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value),
          })
        ),
        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", { className: "dsh-ag-label" }, props.mode === "create" ? "ID Slug (optional)" : "ID Slug"),
          h("input", {
            className: "dsh-ag-input",
            disabled: props.mode === "edit",
            placeholder: "auto from name",
            value: id,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setId(e.target.value),
          })
        )
      ),
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", { className: "dsh-ag-label" }, "Description"),
        h("input", {
          className: "dsh-ag-input",
          maxLength: 280,
          placeholder: "Short summary of what this agent specializes in (visible to teams and scheduled tasks)",
          value: description,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDescription(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", { className: "dsh-ag-label" }, "System Instructions"),
        h("textarea", {
          className: "dsh-ag-textarea",
          placeholder: "Optional persona, coding standards, research methodology, or reporting format…",
          value: instructions,
          onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setInstructions(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-row" },
        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", { className: "dsh-ag-label" }, "Network Access"),
          h(
            "select",
            {
              className: "dsh-ag-select",
              value: networkPreset,
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setNetworkPreset(e.target.value as NetworkPreset),
            },
            h("option", { value: "offline" }, "Offline (no outbound network)"),
            h("option", { value: "dev" }, "Dev Packages (GitHub, npm, PyPI, Go)"),
            h("option", { value: "research" }, "Dev + Research (Docs, arXiv, Wikipedia, HF)"),
            h("option", { value: "custom" }, "Custom Domain Allowlist")
          )
        ),
        networkPreset !== "offline"
          ? h(
              "div",
              { className: "dsh-ag-field" },
              h("label", { className: "dsh-ag-label" }, "Allowed Traffic Mode"),
              h(
                "select",
                {
                  className: "dsh-ag-select",
                  value: networkAccess,
                  onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setNetworkAccess(e.target.value as NetworkAccessMode),
                },
                h("option", { value: "full" }, "Full HTTPS to listed domains"),
                h("option", { value: "read-only" }, "Read-only REST (GET/HEAD only)")
              )
            )
          : h(
              "div",
              { className: "dsh-ag-field" },
              h("label", { className: "dsh-ag-label" }, "Isolation"),
              h("div", { className: "dsh-ag-hint", style: { paddingTop: 6 } }, "All outbound network connections from the agent's workspace are blocked.")
            )
      ),
      networkPreset !== "offline"
        ? h(
            "div",
            { className: "dsh-ag-field" },
            h("label", { className: "dsh-ag-label" }, networkPreset === "custom" ? "Allowed Domains (required)" : "Extra Allowed Domains (optional)"),
            h("textarea", {
              className: "dsh-ag-textarea",
              style: { minHeight: 58 },
              placeholder: "One per line or comma-separated, e.g. github.com, *.example.com",
              value: domainsText,
              onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setDomainsText(e.target.value),
            }),
            h("span", { className: "dsh-ag-hint" }, "Subdomain wildcards like *.example.com are supported; bare * is disallowed for safety.")
          )
        : null,
      h(
        "label",
        { className: "dsh-ag-check" },
        h("input", {
          type: "checkbox",
          checked: autoApprove,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setAutoApprove(e.target.checked),
        }),
        h(
          "span",
          null,
          h("strong", null, "Auto-approve tool actions inside workspace"),
          h("div", { className: "dsh-ag-hint" }, "Recommended for unattended tasks. File edits and shell commands stay confined to this agent's isolated workspace.")
        )
      ),
      h(
        "div",
        { className: "dsh-ag-row" },
        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", { className: "dsh-ag-label" }, "CPU Cores"),
          h(
            "select",
            {
              className: "dsh-ag-select",
              value: String(cpu),
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setCpu(Number(e.target.value)),
            },
            h("option", { value: "1" }, "1 vCPU"),
            h("option", { value: "2" }, "2 vCPU"),
            h("option", { value: "4" }, "4 vCPU"),
            h("option", { value: "6" }, "6 vCPU")
          )
        ),
        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", { className: "dsh-ag-label" }, "Memory Limit"),
          h(
            "select",
            {
              className: "dsh-ag-select",
              value: String(memoryMb),
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setMemoryMb(Number(e.target.value)),
            },
            h("option", { value: "2048" }, "2 GB"),
            h("option", { value: "4096" }, "4 GB"),
            h("option", { value: "8192" }, "8 GB")
          )
        )
      ),
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", { className: "dsh-ag-label" }, "Default Host Sync Folder (optional)"),
        h("input", {
          className: "dsh-ag-input",
          placeholder: "/home/bdubs/workspace/my-project",
          value: hostSyncPath,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setHostSyncPath(e.target.value),
        })
      ),
      props.providers.length > 0
        ? h(
            "div",
            { className: "dsh-ag-field" },
            h("label", { className: "dsh-ag-label" }, "Credential Providers (optional)"),
            h(
              "div",
              { className: "dsh-ag-pills" },
              props.providers.map((p) =>
                h(
                  "label",
                  { key: p, className: "dsh-ag-check", style: { marginRight: 10 } },
                  h("input", {
                    type: "checkbox",
                    checked: selectedProviders.includes(p),
                    onChange: () => toggleProvider(p),
                  }),
                  h("span", null, p)
                )
              )
            )
          )
        : null,
      props.mode === "create"
        ? h(
            "label",
            { className: "dsh-ag-check" },
            h("input", {
              type: "checkbox",
              checked: startNow,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) => setStartNow(e.target.checked),
            }),
            h("span", null, "Prepare workspace immediately (otherwise starts automatically on first use)")
          )
        : null,
      h(
        "div",
        { className: "dsh-ag-modal-foot" },
        h("button", { type: "button", className: "dsh-ag-btn", onClick: props.onClose, disabled: props.busy }, "Cancel"),
        h(
          "button",
          { type: "submit", className: "dsh-ag-btn dsh-ag-btn-primary", disabled: props.busy },
          props.busy ? "Saving…" : props.mode === "create" ? "Create Agent" : "Save Changes"
        )
      )
    )
  );
}

function TeamChatModal(props: {
  agents: AgentView[];
  busy: boolean;
  onClose: () => void;
  onStart: (payload: CreateTeamChatInput) => Promise<void>;
}) {
  const [title, setTitle] = React.useState("Agent Team");
  const [leadAgentId, setLeadAgentId] = React.useState<string>("");
  const [selectedMembers, setSelectedMembers] = React.useState<string[]>(() => props.agents.map((a) => a.id));
  const [goal, setGoal] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);

  const toggleMember = (id: string) => {
    setSelectedMembers((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await props.onStart({
        title: title.trim() || "Agent Team",
        leadAgentId: leadAgentId || undefined,
        memberAgentIds: selectedMembers,
        goal: goal.trim() || undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return h(
    "div",
    { className: "dsh-ag-backdrop", onClick: (e: React.MouseEvent) => { if (e.target === e.currentTarget && !props.busy) props.onClose(); } },
    h(
      "form",
      { className: "dsh-ag-modal", onSubmit: handleSubmit },
      h(
        "div",
        { className: "dsh-ag-modal-head" },
        h("h3", { className: "dsh-ag-modal-title" }, "Start Agent Team Chat"),
        h("button", { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", onClick: props.onClose, disabled: props.busy }, "Close")
      ),
      error ? h("div", { className: "dsh-ag-banner dsh-ag-banner-err" }, error) : null,
      h(
        "p",
        { className: "dsh-ag-desc" },
        "Opens a native DSH Agent Teams session (with Shared Tasks board and subagent collaboration) pre-briefed to coordinate your isolated specialist Agents in parallel."
      ),
      h(
        "div",
        { className: "dsh-ag-row" },
        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", { className: "dsh-ag-label" }, "Team Session Title"),
          h("input", {
            className: "dsh-ag-input",
            value: title,
            maxLength: 100,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setTitle(e.target.value),
          })
        ),
        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", { className: "dsh-ag-label" }, "Team Lead Environment"),
          h(
            "select",
            {
              className: "dsh-ag-select",
              value: leadAgentId,
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setLeadAgentId(e.target.value),
            },
            h("option", { value: "" }, "Default Workspace (Host Lead)"),
            props.agents.map((a) => h("option", { key: a.id, value: a.id }, `Sandbox: ${a.name} (${a.sandboxName})`))
          )
        )
      ),
      props.agents.length > 0
        ? h(
            "div",
            { className: "dsh-ag-field" },
            h("label", { className: "dsh-ag-label" }, "Specialist Sandbox Roster (callable in parallel)"),
            h(
              "div",
              { className: "dsh-ag-roster" },
              props.agents.map((a) =>
                h(
                  "label",
                  { key: a.id, className: "dsh-ag-check" },
                  h("input", {
                    type: "checkbox",
                    checked: selectedMembers.includes(a.id),
                    onChange: () => toggleMember(a.id),
                  }),
                  h(
                    "span",
                    null,
                    h("strong", null, a.name),
                    h("span", { className: "dsh-ag-slug", style: { marginLeft: 6 } }, a.sandboxName),
                    a.description ? h("div", { className: "dsh-ag-hint" }, a.description) : null
                  )
                )
              )
            )
          )
        : null,
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", { className: "dsh-ag-label" }, "Initial Mission / Goal (optional)"),
        h("textarea", {
          className: "dsh-ag-textarea",
          placeholder: "Leave blank to start interactively, or enter a mission to launch immediately…",
          value: goal,
          onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setGoal(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-modal-foot" },
        h("button", { type: "button", className: "dsh-ag-btn", onClick: props.onClose, disabled: props.busy }, "Cancel"),
        h("button", { type: "submit", className: "dsh-ag-btn dsh-ag-btn-primary", disabled: props.busy }, props.busy ? "Launching…" : "Launch Team Chat")
      )
    )
  );
}

function RunTaskModal(props: {
  agent: AgentView;
  busy: boolean;
  onClose: () => void;
  onRun: (task: string, syncFromHost?: string) => Promise<void>;
}) {
  const [task, setTask] = React.useState("");
  const [syncFromHost, setSyncFromHost] = React.useState(props.agent.hostSyncPath ?? "");
  const [doSync, setDoSync] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task.trim()) {
      setError("Please describe the task to run.");
      return;
    }
    setError(null);
    try {
      await props.onRun(task.trim(), doSync && syncFromHost.trim() ? syncFromHost.trim() : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return h(
    "div",
    { className: "dsh-ag-backdrop", onClick: (e: React.MouseEvent) => { if (e.target === e.currentTarget && !props.busy) props.onClose(); } },
    h(
      "form",
      { className: "dsh-ag-modal", onSubmit: handleSubmit },
      h(
        "div",
        { className: "dsh-ag-modal-head" },
        h("h3", { className: "dsh-ag-modal-title" }, `Run Task — ${props.agent.name}`),
        h("button", { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", onClick: props.onClose, disabled: props.busy }, "Close")
      ),
      error ? h("div", { className: "dsh-ag-banner dsh-ag-banner-err" }, error) : null,
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", { className: "dsh-ag-label" }, "Task Instructions"),
        h("textarea", {
          className: "dsh-ag-textarea",
          style: { minHeight: 110 },
          required: true,
          placeholder: "Describe what this agent should research, build, or verify in /workspace…",
          value: task,
          onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setTask(e.target.value),
        })
      ),
      h(
        "label",
        { className: "dsh-ag-check" },
        h("input", {
          type: "checkbox",
          checked: doSync,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDoSync(e.target.checked),
        }),
        h("span", null, "Upload host folder into /workspace before starting")
      ),
      doSync
        ? h(
            "div",
            { className: "dsh-ag-field" },
            h("input", {
              className: "dsh-ag-input",
              placeholder: "/home/bdubs/workspace/project",
              value: syncFromHost,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) => setSyncFromHost(e.target.value),
            })
          )
        : null,
      h(
        "div",
        { className: "dsh-ag-modal-foot" },
        h("button", { type: "button", className: "dsh-ag-btn", onClick: props.onClose, disabled: props.busy }, "Cancel"),
        h("button", { type: "submit", className: "dsh-ag-btn dsh-ag-btn-primary", disabled: props.busy }, props.busy ? "Starting…" : "Run & Open Session")
      )
    )
  );
}

function ScheduleModal(props: {
  agent: AgentView;
  busy: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    title: string;
    prompt: string;
    timing: ScheduleTimingInput;
    mode: "persistent" | "fresh";
  }) => Promise<void>;
}) {
  const localTz = React.useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  }, []);

  const [title, setTitle] = React.useState(`${props.agent.name}: Routine Task`);
  const [prompt, setPrompt] = React.useState("");
  const [kind, setKind] = React.useState<"every" | "daily" | "weekly" | "cron">("daily");
  const [everyMinutes, setEveryMinutes] = React.useState("60");
  const [dailyTime, setDailyTime] = React.useState("09:00");
  const [cronExpr, setCronExpr] = React.useState("0 9 * * 1-5");
  const [weekdays, setWeekdays] = React.useState<number[]>([1, 3, 5]);
  const [mode, setMode] = React.useState<"persistent" | "fresh">("persistent");
  const [error, setError] = React.useState<string | null>(null);

  const toggleDay = (d: number) => {
    setWeekdays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    let timing: ScheduleTimingInput;
    if (kind === "every") {
      const mins = Number(everyMinutes);
      if (!Number.isFinite(mins) || mins < 1) {
        setError("Interval must be at least 1 minute.");
        return;
      }
      timing = { kind: "every", everySeconds: Math.round(mins * 60) };
    } else if (kind === "daily") {
      const hhmm = dailyTime.length === 5 ? `${dailyTime}:00` : dailyTime;
      timing = { kind: "daily", time: hhmm, timeZone: localTz };
    } else if (kind === "weekly") {
      if (weekdays.length === 0) {
        setError("Select at least one weekday.");
        return;
      }
      const hhmm = dailyTime.length === 5 ? `${dailyTime}:00` : dailyTime;
      timing = { kind: "weekly", time: hhmm, timeZone: localTz, weekdays };
    } else {
      timing = { kind: "cron", expression: cronExpr.trim(), timeZone: localTz };
    }

    try {
      await props.onSubmit({
        title: title.trim(),
        prompt: prompt.trim(),
        timing,
        mode,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const dayNames = [
    [1, "Mon"],
    [2, "Tue"],
    [3, "Wed"],
    [4, "Thu"],
    [5, "Fri"],
    [6, "Sat"],
    [7, "Sun"],
  ] as const;

  return h(
    "div",
    { className: "dsh-ag-backdrop", onClick: (e: React.MouseEvent) => { if (e.target === e.currentTarget && !props.busy) props.onClose(); } },
    h(
      "form",
      { className: "dsh-ag-modal", onSubmit: handleSubmit },
      h(
        "div",
        { className: "dsh-ag-modal-head" },
        h("h3", { className: "dsh-ag-modal-title" }, `Schedule Automation — ${props.agent.name}`),
        h("button", { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", onClick: props.onClose, disabled: props.busy }, "Close")
      ),
      error ? h("div", { className: "dsh-ag-banner dsh-ag-banner-err" }, error) : null,
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", { className: "dsh-ag-label" }, "Task Title"),
        h("input", {
          className: "dsh-ag-input",
          required: true,
          maxLength: 120,
          value: title,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setTitle(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", { className: "dsh-ag-label" }, "Autonomous Prompt"),
        h("textarea", {
          className: "dsh-ag-textarea",
          required: true,
          placeholder: "What should this agent check, build, summarize, or run on each trigger?",
          value: prompt,
          onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setPrompt(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-row" },
        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", { className: "dsh-ag-label" }, "Cadence"),
          h(
            "select",
            {
              className: "dsh-ag-select",
              value: kind,
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setKind(e.target.value as any),
            },
            h("option", { value: "every" }, "Every N minutes"),
            h("option", { value: "daily" }, "Daily"),
            h("option", { value: "weekly" }, "Weekly"),
            h("option", { value: "cron" }, "Cron expression")
          )
        ),
        kind === "every"
          ? h(
              "div",
              { className: "dsh-ag-field" },
              h("label", { className: "dsh-ag-label" }, "Interval (minutes)"),
              h("input", {
                className: "dsh-ag-input",
                type: "number",
                min: 1,
                value: everyMinutes,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) => setEveryMinutes(e.target.value),
              })
            )
          : kind === "cron"
            ? h(
                "div",
                { className: "dsh-ag-field" },
                h("label", { className: "dsh-ag-label" }, `Cron (${localTz})`),
                h("input", {
                  className: "dsh-ag-input",
                  placeholder: "0 9 * * 1-5",
                  value: cronExpr,
                  onChange: (e: React.ChangeEvent<HTMLInputElement>) => setCronExpr(e.target.value),
                })
              )
            : h(
                "div",
                { className: "dsh-ag-field" },
                h("label", { className: "dsh-ag-label" }, `Time (${localTz})`),
                h("input", {
                  className: "dsh-ag-input",
                  type: "time",
                  value: dailyTime,
                  onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDailyTime(e.target.value),
                })
              )
      ),
      kind === "weekly"
        ? h(
            "div",
            { className: "dsh-ag-field" },
            h("label", { className: "dsh-ag-label" }, "Weekdays"),
            h(
              "div",
              { className: "dsh-ag-pills" },
              dayNames.map(([num, label]) =>
                h(
                  "button",
                  {
                    key: num,
                    type: "button",
                    className: `dsh-ag-btn dsh-ag-btn-sm ${weekdays.includes(num) ? "dsh-ag-btn-primary" : ""}`,
                    onClick: () => toggleDay(num),
                  },
                  label
                )
              )
            )
          )
        : null,
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", { className: "dsh-ag-label" }, "Session Mode"),
        h(
          "select",
          {
            className: "dsh-ag-select",
            value: mode,
            onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setMode(e.target.value as any),
          },
          h("option", { value: "persistent" }, "Direct Agent Session (wakes this agent directly, remembers prior runs)"),
          h("option", { value: "fresh" }, "Fresh Session Each Run (delegates via invoke_sandbox_agent)")
        ),
        h("span", { className: "dsh-ag-hint" }, "Created tasks also appear in the native Automation tasks panel where you can run, pause, or inspect history.")
      ),
      h(
        "div",
        { className: "dsh-ag-modal-foot" },
        h("button", { type: "button", className: "dsh-ag-btn", onClick: props.onClose, disabled: props.busy }, "Cancel"),
        h("button", { type: "submit", className: "dsh-ag-btn dsh-ag-btn-primary", disabled: props.busy }, props.busy ? "Creating…" : "Create Automation Task")
      )
    )
  );
}

function SyncModal(props: {
  agent: AgentView;
  defaultWorkspace: string;
  busy: boolean;
  onClose: () => void;
  onSync: (direction: "upload" | "download", hostPath: string, sandboxPath: string) => Promise<void>;
}) {
  const [hostPath, setHostPath] = React.useState(props.agent.hostSyncPath || props.defaultWorkspace);
  const [sandboxPath, setSandboxPath] = React.useState("/workspace");
  const [error, setError] = React.useState<string | null>(null);

  const run = async (direction: "upload" | "download") => {
    setError(null);
    try {
      await props.onSync(direction, hostPath.trim(), sandboxPath.trim() || "/workspace");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return h(
    "div",
    { className: "dsh-ag-backdrop", onClick: (e: React.MouseEvent) => { if (e.target === e.currentTarget && !props.busy) props.onClose(); } },
    h(
      "div",
      { className: "dsh-ag-modal" },
      h(
        "div",
        { className: "dsh-ag-modal-head" },
        h("h3", { className: "dsh-ag-modal-title" }, `Sync Files — ${props.agent.name}`),
        h("button", { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", onClick: props.onClose, disabled: props.busy }, "Close")
      ),
      error ? h("div", { className: "dsh-ag-banner dsh-ag-banner-err" }, error) : null,
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", { className: "dsh-ag-label" }, "Host Folder Path"),
        h("input", {
          className: "dsh-ag-input",
          value: hostPath,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setHostPath(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", { className: "dsh-ag-label" }, "Agent Workspace Path"),
        h("input", {
          className: "dsh-ag-input",
          value: sandboxPath,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setSandboxPath(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-modal-foot" },
        h("button", { type: "button", className: "dsh-ag-btn", disabled: props.busy, onClick: () => run("download") }, props.busy ? "Working…" : "Download Workspace → Host"),
        h("button", { type: "button", className: "dsh-ag-btn dsh-ag-btn-primary", disabled: props.busy, onClick: () => run("upload") }, props.busy ? "Working…" : "Upload Host → Workspace")
      )
    )
  );
}

function LogsModal(props: {
  agent: AgentView;
  onClose: () => void;
}) {
  const [logs, setLogs] = React.useState("Loading activity logs…");
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const data = await callApi<{ logs: string }>(`/logs?id=${encodeURIComponent(props.agent.id)}&tail=100`);
      setLogs(data.logs || "(No logs yet.)");
    } catch (err) {
      setLogs(`Failed to load logs: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [props.agent.id]);

  React.useEffect(() => {
    void load();
  }, [load]);

  return h(
    "div",
    { className: "dsh-ag-backdrop", onClick: (e: React.MouseEvent) => { if (e.target === e.currentTarget) props.onClose(); } },
    h(
      "div",
      { className: "dsh-ag-modal", style: { maxWidth: 720 } },
      h(
        "div",
        { className: "dsh-ag-modal-head" },
        h("h3", { className: "dsh-ag-modal-title" }, `Activity Log — ${props.agent.name}`),
        h(
          "div",
          { style: { display: "flex", gap: 8 } },
          h("button", { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", onClick: load, disabled: loading }, "Refresh"),
          h("button", { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", onClick: props.onClose }, "Close")
        )
      ),
      h("pre", { className: "dsh-ag-logbox" }, logs)
    )
  );
}

function AgentsPanel(props: { openSession: (sessionId: string) => void }) {
  ensureStyles();
  const [snapshot, setSnapshot] = React.useState<AgentsStateSnapshot | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [modalBusy, setModalBusy] = React.useState(false);
  const [modal, setModal] = React.useState<ModalKind>(null);
  const [expandedMore, setExpandedMore] = React.useState<Record<string, boolean>>({});
  const [notice, setNotice] = React.useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const applySnapshot = (data: AgentsStateSnapshot | undefined) => {
    if (!data) return;
    setSnapshot(data);
    updateCacheFromSnapshot(data);
  };

  const refresh = React.useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await callApi<AgentsStateSnapshot>("/state");
      applySnapshot(data);
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  const showNotice = (kind: "ok" | "err", text: string) => {
    setNotice({ kind, text });
  };

  const handleChat = async (agent: AgentView) => {
    setBusyId(agent.id);
    setNotice(null);
    try {
      const data = await callApi<{ sessionId: string; state?: AgentsStateSnapshot }>("/chat", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({ id: agent.id }),
      });
      if (data.state) applySnapshot(data.state);
      props.openSession(data.sessionId);
    } catch (err) {
      showNotice("err", `Could not open chat with ${agent.name}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleLifecycle = async (agent: AgentView, action: AgentLifecycleAction) => {
    setBusyId(agent.id);
    setNotice(null);
    try {
      const res = await callApi<{ state: AgentsStateSnapshot }>("/lifecycle", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({ id: agent.id, action }),
      });
      applySnapshot(res.state);
      const verbs: Record<AgentLifecycleAction, string> = {
        wake: "woke up",
        sleep: "put to sleep",
        stop: "stopped",
        reset: "reset to a clean workspace",
      };
      showNotice("ok", `${agent.name} ${verbs[action]}.`);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateOrEdit = async (payload: CreateAgentInput & { id?: string }) => {
    setModalBusy(true);
    try {
      const endpoint = modal?.type === "edit" ? "/update" : "/create";
      const res = await callApi<{ agent: AgentDefinition; state: AgentsStateSnapshot }>(endpoint, {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify(payload),
      });
      applySnapshot(res.state);
      setModal(null);
      showNotice("ok", modal?.type === "edit" ? `Updated ${res.agent.name}.` : `Created agent ${res.agent.name}.`);
    } finally {
      setModalBusy(false);
    }
  };

  const handleDelete = async (agent: AgentView) => {
    setModalBusy(true);
    try {
      const res = await callApi<{ state: AgentsStateSnapshot }>("/delete", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({ id: agent.id }),
      });
      applySnapshot(res.state);
      setModal(null);
      showNotice("ok", `Deleted agent ${agent.name}.`);
    } catch (err) {
      showNotice("err", err instanceof Error ? err.message : String(err));
    } finally {
      setModalBusy(false);
    }
  };

  const agents = snapshot?.agents ?? [];

  return h(
    "div",
    { className: "dsh-ag-root" },
    h(
      "div",
      { className: "dsh-ag-wrap" },
      h(
        "div",
        { className: "dsh-ag-head" },
        h(
          "div",
          { className: "dsh-ag-title-box" },
          h("h2", { className: "dsh-ag-title" }, "Agents"),
          h(
            "p",
            { className: "dsh-ag-sub" },
            "Persistent specialist agents with isolated workspaces, native workspace grouping, Agent Teams, and autonomous scheduling."
          )
        ),
        h(
          "div",
          { className: "dsh-ag-head-actions" },
          h("button", { type: "button", className: "dsh-ag-btn", onClick: () => void refresh(), disabled: loading }, loading ? "Refreshing…" : "Refresh"),
          agents.length > 0
            ? h("button", { type: "button", className: "dsh-ag-btn", onClick: () => setModal({ type: "team" }) }, "Start Team Chat")
            : null,
          h("button", { type: "button", className: "dsh-ag-btn dsh-ag-btn-primary", onClick: () => setModal({ type: "create" }) }, "+ New Agent")
        )
      ),

      snapshot && !snapshot.openshellHealthy
        ? h(
            "div",
            { className: "dsh-ag-banner dsh-ag-banner-warn" },
            `Workspace isolation runtime needs attention: ${snapshot.openshellError || "service unreachable"}`
          )
        : null,

      notice
        ? h(
            "div",
            { className: `dsh-ag-banner ${notice.kind === "ok" ? "dsh-ag-banner-ok" : "dsh-ag-banner-err"}` },
            h("span", null, notice.text),
            h("button", { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", onClick: () => setNotice(null) }, "Dismiss")
          )
        : null,

      loading && !snapshot
        ? h("div", { className: "dsh-ag-empty" }, h("p", { className: "dsh-ag-empty-desc" }, "Loading agents…"))
        : agents.length === 0
          ? h(
              "div",
              { className: "dsh-ag-empty" },
              h("h3", { className: "dsh-ag-empty-title" }, "No agents yet"),
              h(
                "p",
                { className: "dsh-ag-empty-desc" },
                "Create a dedicated agent with its own persistent Linux workspace (Node 24, Python 3 + uv, Go, git, gh, ripgrep). Each agent gets its own Workspace group in the sidebar and can be invoked by Agent Teams or Automation tasks."
              ),
              h(
                "div",
                { className: "dsh-ag-empty-btns" },
                h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-ag-btn dsh-ag-btn-primary",
                    onClick: () =>
                      setModal({
                        type: "create",
                        preset: {
                          name: "Research Coder",
                          description: "Full-stack coding and technical research agent with GitHub, package registries, and documentation access.",
                          instructions:
                            "Work methodically inside /workspace. Prefer reproducible scripts, verify builds and tests before reporting back, and keep deliverables neatly organized.",
                          networkPreset: "research",
                          networkAccess: "full",
                          autoApprove: true,
                        },
                      }),
                  },
                  "Starter: Research Coder"
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "dsh-ag-btn",
                    onClick: () =>
                      setModal({
                        type: "create",
                        preset: {
                          name: "Offline Analyst",
                          description: "Air-gapped Python and Go data/code analysis agent with zero outbound network access.",
                          instructions:
                            "Analyze files uploaded to /workspace completely offline. Produce clear, verifiable reports and scripts without relying on external network calls.",
                          networkPreset: "offline",
                          autoApprove: true,
                        },
                      }),
                  },
                  "Starter: Offline Analyst"
                ),
                h(
                  "button",
                  { type: "button", className: "dsh-ag-btn", onClick: () => setModal({ type: "create" }) },
                  "Create Custom Agent"
                )
              )
            )
          : h(
              "div",
              { className: "dsh-ag-grid" },
              agents.map((agent) => {
                const isBusy = busyId === agent.id;
                const moreOpen = Boolean(expandedMore[agent.id]);
                return h(
                  "div",
                  { key: agent.id, className: "dsh-ag-card" },
                  h(
                    "div",
                    { className: "dsh-ag-card-top" },
                    h(
                      "div",
                      { className: "dsh-ag-card-id" },
                      h(
                        "div",
                        { className: "dsh-ag-name-row" },
                        h("span", { className: "dsh-ag-name" }, agent.name),
                        h("span", { className: "dsh-ag-slug" }, `@${agent.id}`),
                        h("span", { className: "dsh-ag-slug", title: "OpenShell sandbox name" }, agent.sandboxName)
                      )
                    ),
                    h(
                      "span",
                      { className: `dsh-ag-status dsh-ag-st-${agent.status}` },
                      h("span", { className: "dsh-ag-dot" }),
                      statusLabel(agent.status)
                    )
                  ),

                  agent.description
                    ? h("p", { className: "dsh-ag-desc" }, agent.description)
                    : h("p", { className: "dsh-ag-desc", style: { opacity: 0.6 } }, "No description provided."),

                  h(
                    "div",
                    { className: "dsh-ag-pills" },
                    h("span", { className: "dsh-ag-pill" }, networkLabel(agent)),
                    h("span", { className: "dsh-ag-pill" }, agent.autoApprove ? "Auto-approve" : "Ask before actions"),
                    h("span", { className: "dsh-ag-pill" }, `${agent.cpu} vCPU · ${Math.round(agent.memoryMb / 1024)} GB`),
                    agent.schedules.length > 0
                      ? h("span", { className: "dsh-ag-pill" }, `${agent.schedules.length} schedule${agent.schedules.length === 1 ? "" : "s"}`)
                      : null
                  ),

                  h(
                    "div",
                    { className: "dsh-ag-actions" },
                    h(
                      "button",
                      {
                        type: "button",
                        className: "dsh-ag-btn dsh-ag-btn-primary dsh-ag-btn-sm",
                        disabled: isBusy,
                        onClick: () => void handleChat(agent),
                      },
                      isBusy ? "Opening…" : "Chat"
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        className: "dsh-ag-btn dsh-ag-btn-sm",
                        disabled: isBusy,
                        onClick: () => setModal({ type: "run", agent }),
                      },
                      "Run Task"
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        className: "dsh-ag-btn dsh-ag-btn-sm",
                        disabled: isBusy,
                        onClick: () => setModal({ type: "schedule", agent }),
                      },
                      "Schedule"
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        className: "dsh-ag-btn dsh-ag-btn-sm",
                        disabled: isBusy,
                        onClick: () => setModal({ type: "sync", agent }),
                      },
                      "Sync"
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        className: "dsh-ag-btn dsh-ag-btn-sm",
                        onClick: () => setExpandedMore((prev) => ({ ...prev, [agent.id]: !prev[agent.id] })),
                      },
                      moreOpen ? "Less" : "More"
                    )
                  ),

                  moreOpen
                    ? h(
                        "div",
                        { className: "dsh-ag-more-bar" },
                        agent.status === "ready"
                          ? h(
                              "button",
                              { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", disabled: isBusy, onClick: () => void handleLifecycle(agent, "sleep") },
                              "Sleep"
                            )
                          : h(
                              "button",
                              { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", disabled: isBusy, onClick: () => void handleLifecycle(agent, "wake") },
                              "Wake"
                            ),
                        h(
                          "button",
                          { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", disabled: isBusy, onClick: () => void handleLifecycle(agent, "reset") },
                          "Reset Workspace"
                        ),
                        h(
                          "button",
                          { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", onClick: () => setModal({ type: "logs", agent }) },
                          "Activity Log"
                        ),
                        h(
                          "button",
                          { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm", onClick: () => setModal({ type: "edit", agent }) },
                          "Edit"
                        ),
                        h(
                          "button",
                          { type: "button", className: "dsh-ag-btn dsh-ag-btn-sm dsh-ag-btn-danger", onClick: () => setModal({ type: "delete", agent }) },
                          "Delete"
                        )
                      )
                    : null,

                  agent.recentSessions.length > 0
                    ? h(
                        "div",
                        { className: "dsh-ag-sublist" },
                        h("span", { className: "dsh-ag-sublabel" }, "Recent Sessions"),
                        h(
                          "div",
                          { className: "dsh-ag-chips" },
                          agent.recentSessions.slice(0, 3).map((s) =>
                            h(
                              "button",
                              {
                                key: s.sessionId,
                                type: "button",
                                className: "dsh-ag-chip",
                                title: s.title || s.sessionId,
                                onClick: () => props.openSession(s.sessionId),
                              },
                              s.title || s.sessionId
                            )
                          )
                        )
                      )
                    : null,

                  agent.schedules.length > 0
                    ? h(
                        "div",
                        { className: "dsh-ag-sublist" },
                        h("span", { className: "dsh-ag-sublabel" }, "Scheduled Tasks"),
                        h(
                          "div",
                          { className: "dsh-ag-pills" },
                          agent.schedules.slice(0, 3).map((sc) =>
                            h(
                              "span",
                              { key: sc.id, className: "dsh-ag-pill", title: sc.prompt },
                              `${sc.title} (${sc.status})`
                            )
                          )
                        )
                      )
                    : null
                );
              })
            )
    ),

    modal?.type === "create"
      ? h(AgentFormModal, {
          mode: "create",
          initial: modal.preset,
          providers: snapshot?.providers ?? [],
          busy: modalBusy,
          onClose: () => setModal(null),
          onSubmit: handleCreateOrEdit,
        })
      : null,

    modal?.type === "edit"
      ? h(AgentFormModal, {
          mode: "edit",
          initial: modal.agent,
          providers: snapshot?.providers ?? [],
          busy: modalBusy,
          onClose: () => setModal(null),
          onSubmit: handleCreateOrEdit,
        })
      : null,

    modal?.type === "team"
      ? h(TeamChatModal, {
          agents,
          busy: modalBusy,
          onClose: () => setModal(null),
          onStart: async (payload) => {
            setModalBusy(true);
            try {
              const res = await callApi<{ sessionId: string; state?: AgentsStateSnapshot }>("/team-chat", {
                method: "POST",
                headers: MUTATION_HEADERS,
                body: JSON.stringify(payload),
              });
              if (res.state) applySnapshot(res.state);
              setModal(null);
              props.openSession(res.sessionId);
            } finally {
              setModalBusy(false);
            }
          },
        })
      : null,

    modal?.type === "run"
      ? h(RunTaskModal, {
          agent: modal.agent,
          busy: modalBusy,
          onClose: () => setModal(null),
          onRun: async (task, syncFromHost) => {
            setModalBusy(true);
            try {
              const res = await callApi<{ sessionId: string; state?: AgentsStateSnapshot }>("/run", {
                method: "POST",
                headers: MUTATION_HEADERS,
                body: JSON.stringify({ id: modal.agent.id, task, syncFromHost, wait: false }),
              });
              if (res.state) applySnapshot(res.state);
              setModal(null);
              props.openSession(res.sessionId);
            } finally {
              setModalBusy(false);
            }
          },
        })
      : null,

    modal?.type === "schedule"
      ? h(ScheduleModal, {
          agent: modal.agent,
          busy: modalBusy,
          onClose: () => setModal(null),
          onSubmit: async (payload) => {
            setModalBusy(true);
            try {
              const res = await callApi<{ state: AgentsStateSnapshot }>("/schedule", {
                method: "POST",
                headers: MUTATION_HEADERS,
                body: JSON.stringify({ id: modal.agent.id, ...payload }),
              });
              applySnapshot(res.state);
              setModal(null);
              showNotice("ok", `Scheduled "${payload.title}" for ${modal.agent.name}.`);
            } finally {
              setModalBusy(false);
            }
          },
        })
      : null,

    modal?.type === "sync"
      ? h(SyncModal, {
          agent: modal.agent,
          defaultWorkspace: snapshot?.defaultWorkspace || "/home/bdubs/workspace",
          busy: modalBusy,
          onClose: () => setModal(null),
          onSync: async (direction, hostPath, sandboxPath) => {
            setModalBusy(true);
            try {
              await callApi("/sync", {
                method: "POST",
                headers: MUTATION_HEADERS,
                body: JSON.stringify({ id: modal.agent.id, direction, hostPath, sandboxPath }),
              });
              setModal(null);
              showNotice("ok", direction === "upload" ? `Uploaded ${hostPath} → ${sandboxPath}.` : `Downloaded ${sandboxPath} → ${hostPath}.`);
            } finally {
              setModalBusy(false);
            }
          },
        })
      : null,

    modal?.type === "logs"
      ? h(LogsModal, { agent: modal.agent, onClose: () => setModal(null) })
      : null,

    modal?.type === "delete"
      ? h(
          "div",
          { className: "dsh-ag-backdrop", onClick: (e: React.MouseEvent) => { if (e.target === e.currentTarget && !modalBusy) setModal(null); } },
          h(
            "div",
            { className: "dsh-ag-modal", style: { maxWidth: 440 } },
            h("h3", { className: "dsh-ag-modal-title" }, `Delete "${modal.agent.name}"?`),
            h(
              "p",
              { className: "dsh-ag-desc" },
              "This permanently removes the agent definition, unregisters its Workspace group, and destroys its isolated /workspace container. Past chat logs remain stored."
            ),
            h(
              "div",
              { className: "dsh-ag-modal-foot" },
              h("button", { type: "button", className: "dsh-ag-btn", disabled: modalBusy, onClick: () => setModal(null) }, "Cancel"),
              h(
                "button",
                { type: "button", className: "dsh-ag-btn dsh-ag-btn-danger", disabled: modalBusy, onClick: () => void handleDelete(modal.agent) },
                modalBusy ? "Deleting…" : "Delete Agent"
              )
            )
          )
        )
      : null
  );
}

export const name = "dsh-openshell-agents-client";
export const inject = ["slots", "locale"];

export function apply(ctx: ClientContext): void {
  ensureStyles();

  const registerLocale = () =>
    ctx.locale?.register?.(NS, {
      en: { title: "Agents" },
      zh: { title: "智能体" },
    });

  if (typeof ctx.effect === "function") {
    ctx.effect(() => registerLocale(), "dsh-openshell-agents: locale");
  } else {
    registerLocale();
  }

  let uiWorkspaceService: { openSession?(sessionId: string): void } | undefined;
  let layoutService: { selectPanel?(id: string | null): void } | undefined;

  if (typeof ctx.inject === "function") {
    try {
      ctx.inject(["uiWorkspace"], (scope: any) => {
        uiWorkspaceService = scope?.uiWorkspace;
        return () => {
          if (uiWorkspaceService === scope?.uiWorkspace) uiWorkspaceService = undefined;
        };
      });
    } catch { /* optional */ }
    try {
      ctx.inject(["layout"], (scope: any) => {
        layoutService = scope?.layout;
        return () => {
          if (layoutService === scope?.layout) layoutService = undefined;
        };
      });
    } catch { /* optional */ }
  }

  const openSession = (sessionId: string) => {
    if (uiWorkspaceService && typeof uiWorkspaceService.openSession === "function") {
      uiWorkspaceService.openSession(sessionId);
      return;
    }
    if (layoutService && typeof layoutService.selectPanel === "function") {
      layoutService.selectPanel(null);
    }
  };

  const openAgentsPanel = () => {
    if (layoutService && typeof layoutService.selectPanel === "function") {
      layoutService.selectPanel(PANEL_ID);
    }
  };

  const mountMainPanel = () =>
    ctx.slots?.register(
      { name: "main", key: PANEL_ID, locale: NS },
      () => h(AgentsPanel, { openSession })
    );

  const mountSidebarEntry = () =>
    ctx.slots?.register(
      {
        name: "sidebar.panellist",
        id: PANEL_ID,
        order: PANEL_ORDER,
        label: () => ctx.locale?.bind?.(NS)?.("title") || "Agents",
        locale: NS,
      },
      (ownerProps?: { size?: number }) => h(AgentsSidebarIcon, { size: ownerProps?.size })
    );

  const mountEnvironmentRow = () =>
    ctx.slots?.register(
      {
        name: "conversation.session.panel.environment.row",
        id: "dsh-openshell-sandbox",
        order: 10,
        locale: NS,
      },
      (ownerProps?: { sessionId?: string; useProjection?: (key: string) => any }) =>
        h(SandboxEnvironmentRow, {
          sessionId: ownerProps?.sessionId,
          useProjection: ownerProps?.useProjection,
          openAgentsPanel,
        })
    );

  const mountHeaderBadge = () =>
    ctx.slots?.register(
      {
        name: "conversation.session.header.actions",
        id: "dsh-openshell-agent-badge",
        order: 0,
        locale: NS,
      },
      (ownerProps?: { sessionId?: string; useProjection?: (key: string) => any }) =>
        h(ChatAgentBadge, {
          sessionId: ownerProps?.sessionId,
          useProjection: ownerProps?.useProjection,
          openAgentsPanel,
        })
    );

  const mountHeroBadge = () =>
    ctx.slots?.register(
      {
        name: "conversation.hero.options",
        id: "dsh-openshell-hero-badge",
        order: 0,
        locale: NS,
      },
      (ownerProps?: { sessionId?: string; useProjection?: (key: string) => any }) =>
        h(ChatAgentBadge, {
          sessionId: ownerProps?.sessionId,
          useProjection: ownerProps?.useProjection,
          openAgentsPanel,
        })
    );

  const mountSidebarRowLeading = () =>
    ctx.slots?.register(
      {
        name: "sidebar.session.row.leading",
        id: "dsh-openshell-row-icon",
        order: 10,
        locale: NS,
      },
      (ownerProps?: { sessionId?: string }) => h(SidebarSessionLeadingIcon, { sessionId: ownerProps?.sessionId })
    );

  const mountSidebarRowHover = () =>
    ctx.slots?.register(
      {
        name: "sidebar.session.row.hover",
        id: "dsh-openshell-row-hover",
        order: 10,
        locale: NS,
      },
      (ownerProps?: { sessionId?: string }) => h(SidebarSessionHoverInfo, { sessionId: ownerProps?.sessionId })
    );

  if (typeof ctx.slots?.inject === "function") {
    ctx.slots.inject("main", mountMainPanel);
    ctx.slots.inject("sidebar.panellist", mountSidebarEntry);
    ctx.slots.inject("conversation.session.panel.environment.row", mountEnvironmentRow);
    ctx.slots.inject("conversation.session.header.actions", mountHeaderBadge);
    ctx.slots.inject("conversation.hero.options", mountHeroBadge);
    ctx.slots.inject("sidebar.session.row.leading", mountSidebarRowLeading);
    ctx.slots.inject("sidebar.session.row.hover", mountSidebarRowHover);
  } else {
    mountMainPanel();
    mountSidebarEntry();
    mountEnvironmentRow();
    mountHeaderBadge();
    mountHeroBadge();
    mountSidebarRowLeading();
    mountSidebarRowHover();
  }
}
