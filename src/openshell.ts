import { execFile, spawn } from "node:child_process";
import { cpus, totalmem } from "node:os";
import { promisify } from "node:util";
import type {
  EnvironmentChannel,
  EnvironmentOpenContext,
  HostContext,
  Logger,
} from "./host-types.js";
import type {
  AutoResourceAllocation,
  SandboxRuntimeStatus,
  WorkspaceSandboxConfig,
} from "./types.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_BASE_IMAGE = process.env.DSH_AGENTS_BASE_IMAGE?.trim() || "dsh-openshell-base:latest";

function openshellBin(): string {
  return process.env.DSH_OPENSHELL_BIN?.trim() || "openshell";
}

export interface SandboxInfo {
  name: string;
  phase: string;
  status: SandboxRuntimeStatus;
  id?: string;
  createdAt?: string;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Automatically size per-workspace OpenShell container limits from host hardware
 * so users never have to configure vCPU or RAM manually.
 */
export function resolveAutoResources(
  hostCpuCount = cpus().length || 2,
  hostTotalBytes = totalmem() || 4 * 1024 * 1024 * 1024,
  env: Record<string, string | undefined> = process.env
): AutoResourceAllocation {
  const envCpu = env.DSH_OPENSHELL_CPU ? Number(env.DSH_OPENSHELL_CPU) : NaN;
  const envMem = env.DSH_OPENSHELL_MEMORY_MB ? Number(env.DSH_OPENSHELL_MEMORY_MB) : NaN;
  const envIdle = env.DSH_OPENSHELL_IDLE_MINUTES ? Number(env.DSH_OPENSHELL_IDLE_MINUTES) : NaN;

  const defaultCpu = hostCpuCount <= 1 ? 1 : clampInt(Math.floor(hostCpuCount / 2), 2, 4);
  const cpu = Number.isFinite(envCpu) && envCpu >= 1 ? clampInt(envCpu, 1, 16) : defaultCpu;

  const hostTotalMb = Math.max(1024, Math.floor(hostTotalBytes / (1024 * 1024)));
  const maxSafeHostShare = Math.max(1024, Math.floor(hostTotalMb * 0.65));
  const quarterRounded512 = Math.round(hostTotalMb / 4 / 512) * 512;
  const defaultMem = Math.min(maxSafeHostShare, clampInt(quarterRounded512, 2048, 8192));
  const memoryMb =
    Number.isFinite(envMem) && envMem >= 512 ? clampInt(envMem, 512, 32768) : defaultMem;

  const idleSleepMinutes =
    Number.isFinite(envIdle) && envIdle >= 0 ? clampInt(envIdle, 0, 1440) : 20;

  return { cpu, memoryMb, idleSleepMinutes };
}

export function mapPhaseToStatus(phase: string | undefined): SandboxRuntimeStatus {
  const p = String(phase ?? "").trim().toLowerCase();
  if (p === "ready" || p === "running") return "ready";
  if (p === "suspended" || p === "paused" || p === "sleeping") return "sleeping";
  if (p === "stopped" || p === "exited" || p === "terminated") return "stopped";
  if (
    p === "creating" ||
    p === "pending" ||
    p === "starting" ||
    p === "provisioning" ||
    p === "resuming"
  ) {
    return "creating";
  }
  if (!p) return "not-created";
  return "error";
}

function formatExecError(err: any, fallback: string): string {
  const stderr = typeof err?.stderr === "string" ? err.stderr.trim() : "";
  const stdout = typeof err?.stdout === "string" ? err.stdout.trim() : "";
  const detail = stderr || stdout || err?.message || fallback;
  return detail.length > 600 ? `${detail.slice(0, 600)}…` : detail;
}

export class OpenShellManager {
  readonly baseImage: string;
  readonly autoResources: AutoResourceAllocation;
  private readonly logger?: Logger;
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly activeChannels = new Map<string, Set<() => void>>();
  private readonly activeTurns = new Map<string, number>();
  private readonly lastActivityAt = new Map<string, number>();
  private idleTimer?: ReturnType<typeof setInterval>;
  private readonly onBeforeAutoSleep?: (sandboxName: string) => Promise<void>;

  constructor(options?: {
    baseImage?: string;
    logger?: Logger;
    autoResources?: AutoResourceAllocation;
    onBeforeAutoSleep?: (sandboxName: string) => Promise<void>;
  }) {
    this.baseImage = options?.baseImage || DEFAULT_BASE_IMAGE;
    this.logger = options?.logger;
    this.autoResources = options?.autoResources ?? resolveAutoResources();
    this.onBeforeAutoSleep = options?.onBeforeAutoSleep;
  }

  startIdleWatchdog(): void {
    if (this.idleTimer || this.autoResources.idleSleepMinutes <= 0) return;
    const idleThresholdMs = this.autoResources.idleSleepMinutes * 60_000;
    this.idleTimer = setInterval(() => {
      void this.checkIdleSandboxes(idleThresholdMs).catch(() => {});
    }, 60_000);
    if (typeof this.idleTimer.unref === "function") {
      this.idleTimer.unref();
    }
  }

  stopIdleWatchdog(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  touchActivity(sandboxName: string): void {
    this.lastActivityAt.set(sandboxName, Date.now());
  }

  beginTurn(sandboxName: string): () => void {
    this.touchActivity(sandboxName);
    this.activeTurns.set(sandboxName, (this.activeTurns.get(sandboxName) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.touchActivity(sandboxName);
      const next = Math.max(0, (this.activeTurns.get(sandboxName) ?? 1) - 1);
      if (next === 0) {
        this.activeTurns.delete(sandboxName);
      } else {
        this.activeTurns.set(sandboxName, next);
      }
    };
  }

  hasActiveTurn(sandboxName: string): boolean {
    return (this.activeTurns.get(sandboxName) ?? 0) > 0;
  }

  closeLiveChannels(sandboxName: string): void {
    const closers = this.activeChannels.get(sandboxName);
    if (!closers) return;
    this.activeChannels.delete(sandboxName);
    for (const close of [...closers]) {
      try {
        close();
      } catch {
        /* ignore */
      }
    }
  }

  private async checkIdleSandboxes(idleThresholdMs: number): Promise<void> {
    const now = Date.now();
    const candidates: string[] = [];
    for (const [sbName, lastTs] of this.lastActivityAt.entries()) {
      if (this.hasActiveTurn(sbName)) continue;
      if (now - lastTs >= idleThresholdMs) {
        candidates.push(sbName);
      }
    }
    if (candidates.length === 0) return;

    const { healthy, sandboxes } = await this.listSandboxes();
    if (!healthy) return;

    for (const sbName of candidates) {
      if (this.hasActiveTurn(sbName)) continue;
      const lastTs = this.lastActivityAt.get(sbName) ?? now;
      if (Date.now() - lastTs < idleThresholdMs) continue;
      const sb = sandboxes.get(sbName);
      if (!sb || sb.status !== "ready") {
        this.lastActivityAt.delete(sbName);
        continue;
      }
      try {
        this.logger?.info?.(
          "[dsh-openshell-agents] Auto-suspending idle workspace sandbox %s after %dm inactivity",
          sbName,
          this.autoResources.idleSleepMinutes
        );
        await this.onBeforeAutoSleep?.(sbName).catch(() => {});
        await this.sleepSandbox(sbName);
        this.lastActivityAt.delete(sbName);
      } catch (err) {
        this.logger?.warn?.(
          "[dsh-openshell-agents] Idle auto-sleep skipped for %s: %s",
          sbName,
          String(err)
        );
      }
    }
  }

  private async runCli(
    args: string[],
    timeoutMs = 120_000
  ): Promise<{ stdout: string; stderr: string }> {
    try {
      const result = await execFileAsync(openshellBin(), args, {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, OPENSHELL_COLOR: "never" },
      });
      return {
        stdout: String(result.stdout ?? ""),
        stderr: String(result.stderr ?? ""),
      };
    } catch (err) {
      throw new Error(formatExecError(err, `openshell ${args[0] ?? ""} failed`));
    }
  }

  private serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.inFlight.get(key) ?? Promise.resolve();
    let resolveNext!: () => void;
    const gate = new Promise<void>((r) => {
      resolveNext = r;
    });
    const chained = prev.then(() => gate);
    this.inFlight.set(key, chained);
    return prev
      .then(fn)
      .finally(() => {
        resolveNext();
        if (this.inFlight.get(key) === chained) {
          this.inFlight.delete(key);
        }
      });
  }

  async listSandboxes(): Promise<{
    healthy: boolean;
    sandboxes: Map<string, SandboxInfo>;
    error?: string;
  }> {
    try {
      const { stdout } = await this.runCli(["sandbox", "list", "--output", "json"], 15_000);
      const parsed = JSON.parse(stdout || "{}");
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.sandboxes)
          ? parsed.sandboxes
          : [];
      const map = new Map<string, SandboxInfo>();
      for (const item of list) {
        if (!item || typeof item.name !== "string") continue;
        const phase = String(item.phase ?? item.status ?? "");
        map.set(item.name, {
          name: item.name,
          phase,
          status: mapPhaseToStatus(phase),
          id: typeof item.id === "string" ? item.id : undefined,
          createdAt: typeof item.created_at === "string" ? item.created_at : undefined,
        });
      }
      return { healthy: true, sandboxes: map };
    } catch (err) {
      return {
        healthy: false,
        sandboxes: new Map(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listProviders(): Promise<string[]> {
    try {
      const { stdout } = await this.runCli(["provider", "list", "--output", "json"], 10_000);
      const parsed = JSON.parse(stdout || "[]");
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.providers)
          ? parsed.providers
          : [];
      return list
        .map((p: any) => (typeof p === "string" ? p : typeof p?.name === "string" ? p.name : ""))
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  async lintPolicy(policyPath: string): Promise<void> {
    await this.runCli(["policy", "lint", policyPath], 15_000);
  }

  async ensureWorkspaceRunning(
    ws: WorkspaceSandboxConfig,
    policyPath: string
  ): Promise<{ newlyCreated: boolean }> {
    const sbName = ws.sandboxName;
    this.touchActivity(sbName);
    let newlyCreated = false;

    await this.serialize(sbName, async () => {
      const { healthy, sandboxes, error } = await this.listSandboxes();
      if (!healthy) {
        throw new Error(`OpenShell backend unavailable: ${error ?? "gateway not reachable"}`);
      }
      const existing = sandboxes.get(sbName);
      if (existing) {
        if (existing.status === "ready") return;
        if (existing.status === "sleeping") {
          this.logger?.info?.("[dsh-openshell-agents] Resuming workspace sandbox %s", sbName);
          await this.runCli(["sandbox", "resume", sbName], 60_000);
          return;
        }
        if (existing.status === "stopped") {
          this.logger?.info?.("[dsh-openshell-agents] Starting stopped workspace sandbox %s", sbName);
          await this.runCli(["sandbox", "start", sbName], 60_000);
          return;
        }
        if (existing.status === "creating") {
          for (let i = 0; i < 20; i++) {
            await new Promise((r) => setTimeout(r, 1000));
            const next = (await this.listSandboxes()).sandboxes.get(sbName);
            if (next?.status === "ready") return;
            if (!next || next.status === "error") break;
          }
        }
      }

      await this.lintPolicy(policyPath);
      this.logger?.info?.(
        "[dsh-openshell-agents] Creating workspace sandbox %s (%d vCPU, %d MB) from %s",
        sbName,
        this.autoResources.cpu,
        this.autoResources.memoryMb,
        this.baseImage
      );
      const args = [
        "sandbox",
        "create",
        "--from",
        this.baseImage,
        "--name",
        sbName,
        "--detach",
        "--no-tty",
        "--no-auto-providers",
        "--policy",
        policyPath,
        "--cpu",
        String(this.autoResources.cpu),
        "--memory",
        `${this.autoResources.memoryMb}M`,
        "--label",
        "managed-by=dsh-openshell-workspaces",
        "--label",
        `dsh-workspace-key=${ws.key}`,
      ];
      for (const provider of ws.providers) {
        args.push("--provider", provider);
      }
      await this.runCli(args, 180_000);
      newlyCreated = true;
    });

    this.touchActivity(sbName);
    return { newlyCreated };
  }

  async applyPolicyIfExists(sandboxName: string, policyPath: string): Promise<void> {
    await this.lintPolicy(policyPath);
    await this.serialize(sandboxName, async () => {
      const { sandboxes } = await this.listSandboxes();
      const existing = sandboxes.get(sandboxName);
      if (!existing) return;
      if (existing.status === "ready") {
        await this.runCli(["policy", "set", sandboxName, "--policy", policyPath, "--wait"], 60_000);
      }
    });
  }

  async sleepSandbox(sandboxName: string): Promise<void> {
    await this.serialize(sandboxName, async () => {
      this.closeLiveChannels(sandboxName);
      const { sandboxes } = await this.listSandboxes();
      const existing = sandboxes.get(sandboxName);
      if (!existing || existing.status === "sleeping" || existing.status === "stopped") return;
      try {
        await this.runCli(["sandbox", "suspend", sandboxName], 45_000);
      } catch {
        await this.runCli(["sandbox", "stop", sandboxName], 45_000);
      }
    });
  }

  async stopSandbox(sandboxName: string): Promise<void> {
    await this.serialize(sandboxName, async () => {
      this.closeLiveChannels(sandboxName);
      const { sandboxes } = await this.listSandboxes();
      if (!sandboxes.has(sandboxName)) return;
      await this.runCli(["sandbox", "stop", sandboxName], 45_000);
    });
  }

  async deleteSandbox(sandboxName: string): Promise<void> {
    await this.serialize(sandboxName, async () => {
      this.closeLiveChannels(sandboxName);
      this.lastActivityAt.delete(sandboxName);
      const { sandboxes } = await this.listSandboxes();
      if (!sandboxes.has(sandboxName)) return;
      await this.runCli(["sandbox", "delete", sandboxName], 60_000);
    });
  }

  async resetWorkspaceSandbox(ws: WorkspaceSandboxConfig, policyPath: string): Promise<void> {
    const sbName = ws.sandboxName;
    await this.deleteSandbox(sbName);
    for (let i = 0; i < 15; i++) {
      const { sandboxes } = await this.listSandboxes();
      if (!sandboxes.has(sbName)) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    await this.ensureWorkspaceRunning(ws, policyPath);
  }

  /**
   * Create an isolated git worktree inside `/tmp/dsh-wt/<tag>` in the Workspace's OpenShell sandbox
   * for parallel specialist agents when `/workspace` is a git repository.
   */
  async createParallelWorktree(
    sandboxName: string,
    tag: string
  ): Promise<{ worktreePath: string; branchName: string } | undefined> {
    const cleanTag = tag.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 40) || "worker";
    const worktreePath = `/tmp/dsh-wt/${cleanTag}`;
    const branchName = `dsh/team-${cleanTag}`;
    const script = [
      "git -C /workspace rev-parse --is-inside-work-tree >/dev/null 2>&1",
      "mkdir -p /tmp/dsh-wt",
      `rm -rf ${worktreePath}`,
      `git -C /workspace worktree prune >/dev/null 2>&1 || true`,
      `git -C /workspace worktree add -B ${branchName} ${worktreePath} HEAD >/dev/null 2>&1`,
    ].join(" && ");
    try {
      await this.runCli(
        [
          "sandbox",
          "exec",
          "--no-tty",
          "--no-login-shell",
          "--name",
          sandboxName,
          "--",
          "sh",
          "-c",
          script,
        ],
        25_000
      );
      return { worktreePath, branchName };
    } catch {
      return undefined;
    }
  }

  async getLogs(sandboxName: string, tail = 80): Promise<string> {
    const { sandboxes } = await this.listSandboxes();
    if (!sandboxes.has(sandboxName)) {
      return "Workspace sandbox has not been started yet (starts automatically on your first message).";
    }
    try {
      const { stdout, stderr } = await this.runCli(
        ["logs", "-n", String(Math.max(10, Math.min(500, tail))), sandboxName],
        15_000
      );
      return (stdout || stderr || "").trim() || "(No recent sandbox activity logs.)";
    } catch (err) {
      return `Unable to read logs: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private trackChannelCloser(sandboxName: string, closeFn: () => void): () => void {
    let set = this.activeChannels.get(sandboxName);
    if (!set) {
      set = new Set();
      this.activeChannels.set(sandboxName, set);
    }
    set.add(closeFn);
    return () => {
      set?.delete(closeFn);
      if (set && set.size === 0) {
        this.activeChannels.delete(sandboxName);
      }
    };
  }

  async openDaemonChannel(
    ctx: HostContext,
    ws: WorkspaceSandboxConfig,
    policyPath: string,
    openContext: EnvironmentOpenContext,
    hooks?: { onBeforeServe?: () => Promise<void> }
  ): Promise<EnvironmentChannel> {
    await this.ensureWorkspaceRunning(ws, policyPath);
    openContext.signal.throwIfAborted();

    if (hooks?.onBeforeServe) {
      await hooks.onBeforeServe();
      openContext.signal.throwIfAborted();
    }

    const sbName = ws.sandboxName;
    this.touchActivity(sbName);

    const argv = [
      openshellBin(),
      "sandbox",
      "exec",
      "--no-tty",
      "--no-login-shell",
      "--name",
      sbName,
      "--",
      "node",
      "/opt/dsh/daemon.js",
      "serve",
      "--stdio",
      "--ripgrep",
      "/usr/bin/rg",
    ];

    let subprocessSvc: HostContext["subprocess"] | undefined;
    try {
      subprocessSvc =
        typeof ctx.get === "function"
          ? ctx.get<HostContext["subprocess"]>("subprocess")
          : ctx.subprocess;
    } catch {
      subprocessSvc = undefined;
    }

    if (subprocessSvc?.spawn) {
      const graceMs = Math.min(2_147_483_647, (openContext.killGraceMs || 2000) + 2000);
      const child = subprocessSvc.spawn({
        argv,
        cwd: process.cwd(),
        graceMs,
        env: { OPENSHELL_COLOR: "never" },
        stdio: { stdin: "pipe", stdout: "pipe", stderr: { maxBytes: 65536 } },
      });
      if (!child.stdout || !child.stdin) {
        child.terminate();
        throw new Error(`Workspace "${ws.title}" execution channel dropped piped streams.`);
      }
      const closeFn = () => {
        child.terminate();
      };
      const untrack = this.trackChannelCloser(sbName, closeFn);
      child.stdout.on("data", () => this.touchActivity(sbName));

      const detail = (): string => child.collected.stderr?.readFrom(0).text.trim() ?? "";
      const ended = child.done.then(
        (outcome) => {
          untrack();
          return new Error(
            `Workspace "${ws.title}" OpenShell daemon exited (${outcome.signal ?? `code ${outcome.exitCode}`}): ${detail()}`
          );
        },
        (err: unknown) => {
          untrack();
          return new Error(
            `Workspace "${ws.title}" OpenShell daemon failed: ${(err as Error)?.message ?? String(err)}: ${detail()}`
          );
        }
      );
      return {
        input: child.stdout,
        output: child.stdin,
        security: { kind: "authenticated-transport" },
        ended,
        close: () => {
          untrack();
          closeFn();
        },
      };
    }

    const child = spawn(argv[0], argv.slice(1), {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, OPENSHELL_COLOR: "never" },
    });
    const closeFn = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    };
    const untrack = this.trackChannelCloser(sbName, closeFn);
    child.stdout?.on("data", () => this.touchActivity(sbName));

    const stderrChunks: string[] = [];
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrChunks.length < 32) stderrChunks.push(chunk.toString("utf8"));
    });
    const ended = new Promise<Error>((resolveEnded) => {
      child.once("error", (err) => {
        untrack();
        resolveEnded(new Error(`Workspace "${ws.title}" OpenShell daemon error: ${err.message}`));
      });
      child.once("exit", (code, signal) => {
        untrack();
        resolveEnded(
          new Error(
            `Workspace "${ws.title}" OpenShell daemon exited (${signal ?? `code ${code}`}): ${stderrChunks.join("").trim()}`
          )
        );
      });
    });
    return {
      input: child.stdout,
      output: child.stdin,
      security: { kind: "authenticated-transport" },
      ended,
      close: () => {
        untrack();
        closeFn();
      },
    };
  }
}
