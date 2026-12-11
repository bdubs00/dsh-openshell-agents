export type NetworkPreset = "offline" | "dev" | "research" | "custom";
export type NetworkAccessMode = "read-only" | "full";
export type McpAccessMode = "none" | "selected" | "all";
export type McpApprovalMode = "ask" | "auto";
export type AgentRuntimeStatus =
  | "ready"
  | "sleeping"
  | "stopped"
  | "creating"
  | "not-created"
  | "error";

export interface AgentDefinition {
  id: string;
  name: string;
  description: string;
  instructions: string;
  networkPreset: NetworkPreset;
  networkAccess: NetworkAccessMode;
  customDomains: string[];
  providers: string[];
  autoApprove: boolean;
  mcpAccess: McpAccessMode;
  mcpServers: string[];
  mcpApproval: McpApprovalMode;
  hostSyncPath?: string;
  cpu: number;
  memoryMb: number;
  defaultSessionId?: string;
  workspaceId?: string;
  workspacePath?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentSessionBinding {
  sessionId: string;
  agentId: string;
  kind: "chat" | "task" | "schedule" | "team";
  title?: string;
  createdAt: string;
}

export interface SessionAgentIdentity {
  sessionId: string;
  agentId: string;
  agentName: string;
  sandboxName: string;
  networkPreset: NetworkPreset;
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
  agentId?: string;
}

export interface AgentView extends AgentDefinition {
  presetId: string;
  status: AgentRuntimeStatus;
  sandboxName: string;
  sandboxPhase?: string;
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

export interface AgentsStateSnapshot {
  agents: AgentView[];
  sessionMap: Record<string, SessionAgentIdentity>;
  providers: string[];
  mcpServers: McpServerSummary[];
  defaultWorkspace: string;
  baseImage: string;
  openshellHealthy: boolean;
  openshellError?: string;
}

export interface CreateAgentInput {
  id?: string;
  name: string;
  description?: string;
  instructions?: string;
  networkPreset?: NetworkPreset;
  networkAccess?: NetworkAccessMode;
  customDomains?: string[];
  providers?: string[];
  autoApprove?: boolean;
  mcpAccess?: McpAccessMode;
  mcpServers?: string[];
  mcpApproval?: McpApprovalMode;
  hostSyncPath?: string;
  cpu?: number;
  memoryMb?: number;
  startNow?: boolean;
}

export interface UpdateAgentInput {
  id: string;
  name?: string;
  description?: string;
  instructions?: string;
  networkPreset?: NetworkPreset;
  networkAccess?: NetworkAccessMode;
  customDomains?: string[];
  providers?: string[];
  autoApprove?: boolean;
  mcpAccess?: McpAccessMode;
  mcpServers?: string[];
  mcpApproval?: McpApprovalMode;
  hostSyncPath?: string;
  cpu?: number;
  memoryMb?: number;
}

export type AgentLifecycleAction = "wake" | "sleep" | "stop" | "reset";

export type ScheduleTimingInput =
  | { kind: "every"; everySeconds: number }
  | { kind: "daily"; time: string; timeZone: string }
  | { kind: "weekly"; time: string; timeZone: string; weekdays: number[] }
  | { kind: "cron"; expression: string; timeZone: string }
  | { kind: "after"; afterSeconds: number };

export interface CreateAgentScheduleInput {
  id: string;
  title: string;
  prompt: string;
  timing: ScheduleTimingInput;
  mode: "persistent" | "fresh";
}

export interface CreateTeamChatInput {
  title?: string;
  leadAgentId?: string;
  memberAgentIds: string[];
  goal?: string;
}
