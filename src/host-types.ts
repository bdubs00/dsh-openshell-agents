import type { Readable, Writable } from "node:stream";

export interface Logger {
  info?(...args: unknown[]): void;
  warn?(...args: unknown[]): void;
  error?(...args: unknown[]): void;
  debug?(...args: unknown[]): void;
}

export interface EnvironmentInfo {
  readonly handle: string;
  readonly displayName: string;
}

export interface EnvironmentOpenContext {
  readonly signal: AbortSignal;
  readonly killGraceMs: number;
}

export interface EnvironmentChannel {
  readonly input: Readable;
  readonly output: Writable;
  readonly security: { readonly kind: "authenticated-transport" };
  readonly ended: Promise<Error>;
  close(): void;
}

export interface EnvironmentTransport {
  open(context: EnvironmentOpenContext): Promise<EnvironmentChannel>;
}

export interface EnvironmentRegistry {
  handle(id: string): string;
  register(info: EnvironmentInfo, transport: EnvironmentTransport): () => void;
  get?(handle: string): EnvironmentInfo;
  list?(): readonly EnvironmentInfo[];
}

export interface ToolEnvironmentService {
  set(
    session: SessionLike,
    target: { readonly host: string; readonly cwd: string } | undefined
  ): Promise<{ readonly host: string; readonly cwd: string } | undefined>;
  selectionOf(session: SessionLike): { readonly host: string; readonly cwd: string } | undefined;
}

export interface SessionEventLike {
  readonly seq?: number;
  readonly type: string;
  readonly time?: number;
  readonly data?: any;
}

export interface SessionLike {
  readonly id: string;
  readonly seq?: number;
  readonly header?: {
    readonly id?: string;
    readonly cwd?: string;
    readonly origin?: string;
    readonly parentSession?: string;
    readonly agentPreset?: string;
  };
  readonly events?: readonly SessionEventLike[];
  snapshotEvents?(fromSeq?: number, toSeqExclusive?: number): readonly SessionEventLike[];
  /** Header of the latest recorded model request; undefined until the first request. */
  requestHeader?(): unknown;
  append(type: string, data: unknown): unknown;
  flush?(): Promise<void>;
}

export interface SystemPromptService {
  section(def: {
    readonly name: string;
    readonly order: number;
    readonly text: string | ((ctx: any) => string);
    readonly interpolate?: boolean;
  }): () => void;
  context?(def: {
    readonly name: string;
    readonly order: number;
    readonly text: string | ((ctx: any) => string);
    readonly interpolate?: boolean;
    readonly required?: boolean;
  }): () => void;
}

export interface AgentLike {
  readonly id: string;
  readonly session: SessionLike;
  readonly status: "idle" | "running";
  readonly ctx: HostContext;
  whenIdle(): Promise<void>;
  cancel(cause: string, options?: { keepInbox?: boolean }): void;
  /** Durable model selection for future steps of this Agent. */
  readonly model?: {
    current(): { readonly provider: string; readonly model: string; readonly reasoningEffort?: string } | undefined;
    select(selection: { provider: string; model: string; reasoningEffort?: string }): void;
  };
  prompt?(message: unknown): void;
  send?(message: unknown, target: "next-turn" | "next-step", wakeup: boolean): void;
}

export interface SessionControllerLike {
  create(req: {
    workspaceId?: string;
    cwd?: string;
    sessionId?: string;
    agentPreset?: string;
  }): Promise<{ readonly sessionId: string; readonly agentPreset?: string }>;
  rename(req: { sessionId: string; title: string }): Promise<{ readonly title: string; readonly seq: number }>;
  resolveAgent(sessionId: string): Promise<{ readonly agent: AgentLike } | { readonly error: Error }>;
  prompt(
    req: {
      sessionId: string;
      requestId?: string;
      content: readonly { readonly type: "text"; readonly text: string }[];
      delivery?: "turn" | "steer";
    },
    signal: AbortSignal
  ): Promise<unknown>;
}

export interface ScheduleServiceLike {
  create(request: {
    readonly title: string;
    readonly prompt: string;
    readonly timing: Record<string, unknown>;
    readonly target?:
      | { readonly kind: "session"; readonly sessionId: string }
      | { readonly kind: "new_once"; readonly create?: { readonly cwd?: string; readonly agentPreset?: string } }
      | { readonly kind: "new"; readonly create?: { readonly cwd?: string; readonly agentPreset?: string } };
  }): Promise<any>;
  list(request?: { active?: boolean; limit?: number; offset?: number }): Promise<{
    readonly items: readonly any[];
    readonly total: number;
  }>;
  run?(request: { readonly id: string }, signal?: AbortSignal): Promise<any>;
  edit?(request: Record<string, unknown>, actorSessionId?: string, signal?: AbortSignal): Promise<any>;
}

export interface WorkspaceEntityLike {
  readonly id: string;
  readonly path: string;
  readonly title: string;
  readonly sessionIds?: readonly string[];
  setTitle?(title: string): Promise<void>;
  attachSession?(sessionId: string): Promise<void>;
}

export interface WorkspaceRegistryLike {
  create(path: string, title?: string): Promise<WorkspaceEntityLike>;
  get(id: string): WorkspaceEntityLike | undefined;
  list(): readonly WorkspaceEntityLike[];
  delete(id: string): Promise<boolean>;
}

export interface AgentPresetRegistryLike {
  register(def: {
    readonly id: string;
    readonly name?: string;
    readonly description?: string;
    readonly order?: number;
    readonly plugins: readonly Record<string, unknown>[];
  }): Promise<() => Promise<void>>;
  presetForSession(session: SessionLike): string | null;
  list?(): Promise<readonly { id: string; name?: string; description?: string; broken?: string }[]>;
}

export interface AgentTeamServiceLike {
  isEnabled(caller: AgentLike): boolean;
  setEnabled(agent: AgentLike, enabled: boolean, signal?: AbortSignal): Promise<void>;
}

export interface McpManagedServerViewLike {
  readonly name: string;
  readonly configured: boolean;
  readonly status?: {
    readonly state?: string;
    readonly toolCount?: number;
    readonly lastError?: string;
    readonly reason?: string;
  };
}

export interface McpManagerServiceLike {
  list(): readonly McpManagedServerViewLike[];
}

export interface ConnectionFetchRegistration {
  readonly path: string;
  readonly methods: readonly string[];
  readonly requestBody?: "buffered" | "stream";
  fetch(req: Request): Promise<Response> | Response;
}

/** Subset of the DSH LLM service that lists advertised models. */
export interface LlmCatalogLike {
  listProviders?(): readonly { readonly id?: string; readonly name?: string; readonly displayName?: string }[];
  listModels?(provider: string): Promise<readonly { readonly provider: string; readonly id: string; readonly name: string }[]>;
}

export interface HostContext {
  logger?: Logger;
  environments?: EnvironmentRegistry;
  toolEnvironments?: ToolEnvironmentService;
  systemPrompt?: SystemPromptService;
  tools?: {
    register(tool: any): () => void;
    getAll?(scope?: unknown): readonly { readonly name: string }[];
    restrict?(filter: { readonly allow?: readonly string[]; readonly deny?: readonly string[] }): () => void;
    guard?(
      guard: (exec: { readonly name: string; readonly args?: Record<string, unknown> }) => string | { readonly reason: string } | undefined
    ): () => void;
  };
  agents?: {
    get(id: string): AgentLike | undefined;
    list?(): readonly AgentLike[];
  };
  sessions?: {
    get(id: string): SessionLike | undefined;
    list(): readonly SessionLike[];
  };
  sessionController?: SessionControllerLike;
  schedule?: ScheduleServiceLike;
  workspaceRegistry?: WorkspaceRegistryLike;
  agentPresets?: AgentPresetRegistryLike;
  agentTeams?: AgentTeamServiceLike;
  mcpManager?: McpManagerServiceLike;
  llm?: LlmCatalogLike;
  agentDefaultModel?: {
    currentSelection(): { readonly provider: string; readonly model: string; readonly reasoningEffort?: string };
  };
  extend?(meta: Record<string, unknown>): HostContext;
  connection?: {
    fetch?: {
      register(route: ConnectionFetchRegistration): () => void;
    };
  };
  sandboxPolicy?: {
    resolve(req: { session?: SessionLike }): { readonly mode: string };
  };
  approval?: {
    effectivePolicy?(session: SessionLike): "ask" | "never";
  };
  subprocess?: {
    spawn(opts: {
      argv: string[];
      cwd: string;
      graceMs?: number;
      env?: Record<string, string | undefined>;
      stdio: {
        stdin: "pipe";
        stdout: "pipe";
        stderr: { maxBytes: number };
      };
    }): {
      stdin?: Writable;
      stdout?: Readable;
      collected: { stderr?: { readFrom(offset: number): { text: string } } };
      done: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>;
      terminate(): void;
    };
  };
  get?<T = unknown>(key: string): T | undefined;
  inject?(deps: readonly string[], callback: (ctx: HostContext) => void | (() => void)): () => void;
  effect?(callback: () => void | (() => void), label?: string): () => void;
  on?(event: string, listener: (...args: any[]) => any): () => void;
  emit?(event: string, ...args: unknown[]): void;
}
