export type NetworkPreset = "offline" | "dev" | "research" | "custom";
export type NetworkAccessMode = "read-only" | "full";
export type McpAccessMode = "none" | "selected" | "all";
export type McpApprovalMode = "ask" | "auto";

export type PersonaMcpAccessMode = "inherit" | McpAccessMode;
export type PersonaMcpApprovalMode = "inherit" | McpApprovalMode;
export type PersonaAutoApproveMode = "inherit" | boolean;

/** Model that a persona's sessions start on. `null` means the DSH default model. */
export interface PersonaModelChoice {
  provider: string;
  model: string;
}

/** One model that the persona editor offers. */
export interface ModelOption {
  provider: string;
  model: string;
  name: string;
  /** Display name of the provider, shown when two providers offer similar models. */
  providerName?: string;
}

export type SandboxRuntimeStatus =
  | "ready"
  | "sleeping"
  | "stopped"
  | "creating"
  | "not-created"
  | "error";

/** Backwards-compatible alias */
export type AgentRuntimeStatus = SandboxRuntimeStatus;

export type WorkspaceSyncStatus = "idle" | "syncing" | "synced" | "error";

export interface WorkspaceSandboxConfig {
  /** Stable 12-char sha256 key of canonical workspacePath */
  key: string;
  /** Canonical host filesystem directory path */
  workspacePath: string;
  /** Linked DSH workspaceRegistry UUID when registered */
  workspaceId?: string;
  /** Human-readable workspace title */
  title: string;
  /** Deterministic <= 19-char OpenShell sandbox name (`os-<slug>-<hash4>`) */
  sandboxName: string;
  networkPreset: NetworkPreset;
  networkAccess: NetworkAccessMode;
  customDomains: string[];
  providers: string[];
  autoApprove: boolean;
  mcpAccess: McpAccessMode;
  mcpServers: string[];
  mcpApproval: McpApprovalMode;
  lastSyncedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceSandboxView extends WorkspaceSandboxConfig {
  status: SandboxRuntimeStatus;
  sandboxPhase?: string;
  syncStatus: WorkspaceSyncStatus;
  syncError?: string;
  activeSessions: number;
}

export interface UpdateWorkspaceSandboxInput {
  workspacePath?: string;
  workspaceId?: string;
  title?: string;
  networkPreset?: NetworkPreset;
  networkAccess?: NetworkAccessMode;
  customDomains?: string[];
  providers?: string[];
  autoApprove?: boolean;
  mcpAccess?: McpAccessMode;
  mcpServers?: string[];
  mcpApproval?: McpApprovalMode;
}

export type WorkspaceLifecycleAction = "wake" | "sleep" | "stop" | "reset" | "sync";

/**
 * Reusable specialist Agent Persona. Runs inside whichever Workspace OpenShell
 * sandbox a session or parallel team task executes in.
 */
export interface AgentPersona {
  id: string;
  name: string;
  description: string;
  instructions: string;
  autoApprove: PersonaAutoApproveMode;
  mcpAccess: PersonaMcpAccessMode;
  mcpServers: string[];
  mcpApproval: PersonaMcpApprovalMode;
  /** Model for new sessions of this persona; absent or null uses the DSH default model. */
  model?: PersonaModelChoice | null;
  defaultSessionId?: string;
  defaultWorkspacePath?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentSessionBinding {
  sessionId: string;
  workspacePath: string;
  workspaceId?: string;
  agentId?: string;
  kind: "chat" | "task" | "schedule" | "team";
  title?: string;
  createdAt: string;
}

export interface SessionRuntimeIdentity {
  sessionId: string;
  workspacePath: string;
  workspaceId?: string;
  workspaceTitle: string;
  sandboxName: string;
  networkPreset: NetworkPreset;
  networkAccess: NetworkAccessMode;
  autoApprove: boolean;
  agentId?: string;
  agentName?: string;
  kind: "chat" | "task" | "schedule" | "team";
}

export interface AgentScheduleSummary {
  id: string;
  title: string;
  prompt: string;
  status: "active" | "paused" | "ended";
  kind: string;
  scheduledAt: string;
  targetKind: string;
  targetSessionId?: string;
  workspacePath?: string;
  agentId?: string;
}

export interface AgentPersonaView extends AgentPersona {
  presetId: string;
  recentSessions: AgentSessionBinding[];
  schedules: AgentScheduleSummary[];
}

export interface McpServerSummary {
  name: string;
  state: string;
  toolCount: number;
  configured: boolean;
  error?: string;
}

export interface AutoResourceAllocation {
  cpu: number;
  memoryMb: number;
  idleSleepMinutes: number;
}

export interface AgentsStateSnapshot {
  personas: AgentPersonaView[];
  workspaces: WorkspaceSandboxView[];
  sessionMap: Record<string, SessionRuntimeIdentity>;
  providers: string[];
  mcpServers: McpServerSummary[];
  defaultWorkspace: string;
  defaultWorkspaceId?: string;
  baseImage: string;
  autoResources: AutoResourceAllocation;
  openshellHealthy: boolean;
  openshellError?: string;
  /** Models that DSH advertises, for the persona model picker. */
  models: ModelOption[];
  /** Model that new sessions use when a persona does not set one. */
  defaultModel?: ModelOption;
}

export interface CreatePersonaInput {
  id?: string;
  name: string;
  description?: string;
  instructions?: string;
  autoApprove?: PersonaAutoApproveMode;
  mcpAccess?: PersonaMcpAccessMode;
  mcpServers?: string[];
  mcpApproval?: PersonaMcpApprovalMode;
  model?: PersonaModelChoice | null;
}

export interface UpdatePersonaInput {
  id: string;
  name?: string;
  description?: string;
  instructions?: string;
  autoApprove?: PersonaAutoApproveMode;
  mcpAccess?: PersonaMcpAccessMode;
  mcpServers?: string[];
  mcpApproval?: PersonaMcpApprovalMode;
  model?: PersonaModelChoice | null;
}

export type ScheduleTimingInput =
  | { kind: "every"; everySeconds: number }
  | { kind: "daily"; time: string; timeZone: string }
  | { kind: "weekly"; time: string; timeZone: string; weekdays: number[] }
  | { kind: "cron"; expression: string; timeZone: string }
  | { kind: "after"; afterSeconds: number };

export interface CreateAgentScheduleInput {
  id: string;
  workspacePath?: string;
  workspaceId?: string;
  title: string;
  prompt: string;
  timing: ScheduleTimingInput;
  mode: "persistent" | "fresh";
}

export interface CreateTeamChatInput {
  title?: string;
  workspaceId?: string;
  workspacePath?: string;
  leadAgentId?: string;
  memberAgentIds: string[];
  goal?: string;
}
