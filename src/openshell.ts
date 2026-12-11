import { execFile, spawn } from "node:child_process";
import { access, mkdir, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";
import type {
  EnvironmentChannel,
  EnvironmentOpenContext,
  HostContext,
  Logger,
} from "./host-types.js";
import { sandboxNameFor } from "./store.js";
import type { AgentDefinition, AgentRuntimeStatus } from "./types.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_BASE_IMAGE = process.env.DSH_AGENTS_BASE_IMAGE?.trim() || "dsh-openshell-base:latest";
const OPENSHELL_BIN = process.env.DSH_OPENSHELL_BIN?.trim() || "openshell";

export interface SandboxInfo {
  name: string;
  phase: string;
  status: AgentRuntimeStatus;
  id?: string;
  createdAt?: string;
}

function mapPhaseToStatus(phase: string | undefined): AgentRuntimeStatus {
  const p = String(phase ?? "").trim().toLowerCase();
  if (p === "ready" || p === "running") return "ready";
  if (p === "suspended" || p === "paused" || p === "sleeping") return "sleeping";
  if (p === "stopped" || p === "exited" || p === "terminated") return "stopped";
  if (p === "creating" || p === "pending" || p === "starting" || p === "provisioning" || p === "resuming") return "creating";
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
  private readonly logger?: Logger;
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(options?: { baseImage?: string; logger?: Logger }) {
    this.baseImage = options?.baseImage || DEFAULT_BASE_IMAGE;
    this.logger = options?.logger;
  }

  private async runCli(args: string[], timeoutMs = 120_000): Promise<{ stdout: string; stderr: string }> {
    try {
      const result = await execFileAsync(OPENSHELL_BIN, args, {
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
    const gate = new Promise<void>((r) => { resolveNext = r; });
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

  async listSandboxes(): Promise<{ healthy: boolean; sandboxes: Map<string, SandboxInfo>; error?: string }> {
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

  async ensureRunning(agent: AgentDefinition, policyPath: string): Promise<void> {
    const sbName = sandboxNameFor(agent.id);
    await this.serialize(sbName, async () => {
      const { healthy, sandboxes, error } = await this.listSandboxes();
      if (!healthy) {
        throw new Error(`Sandbox backend unavailable: ${error ?? "gateway not reachable"}`);
      }
      const existing = sandboxes.get(sbName);
      if (existing) {
        if (existing.status === "ready") return;
        if (existing.status === "sleeping") {
          this.logger?.info?.("[dsh-agents] Resuming sandbox %s", sbName);
          await this.runCli(["sandbox", "resume", sbName], 60_000);
          return;
        }
        if (existing.status === "stopped") {
          this.logger?.info?.("[dsh-agents] Starting stopped sandbox %s", sbName);
          await this.runCli(["sandbox", "start", sbName], 60_000);
          return;
        }
        if (existing.status === "creating") {
          // Wait briefly for in-flight creation to settle
          for (let i = 0; i < 20; i++) {
            await new Promise((r) => setTimeout(r, 1000));
            const next = (await this.listSandboxes()).sandboxes.get(sbName);
            if (next?.status === "ready") return;
            if (!next || next.status === "error") break;
          }
        }
      }

      await this.lintPolicy(policyPath);
      this.logger?.info?.("[dsh-agents] Creating sandbox %s from %s", sbName, this.baseImage);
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
        String(agent.cpu),
        "--memory",
        `${agent.memoryMb}M`,
        "--label",
        "managed-by=dsh-agents",
        "--label",
        `dsh-agent-id=${agent.id}`,
      ];
      for (const provider of agent.providers) {
        args.push("--provider", provider);
      }
      await this.runCli(args, 180_000);
    });
  }

  async applyPolicyIfExists(agentId: string, policyPath: string): Promise<void> {
    const sbName = sandboxNameFor(agentId);
    await this.lintPolicy(policyPath);
    await this.serialize(sbName, async () => {
      const { sandboxes } = await this.listSandboxes();
      const existing = sandboxes.get(sbName);
      if (!existing) return;
      if (existing.status === "ready") {
        await this.runCli(["policy", "set", sbName, "--policy", policyPath, "--wait"], 60_000);
      }
    });
  }

  async sleepSandbox(agentId: string): Promise<void> {
    const sbName = sandboxNameFor(agentId);
    await this.serialize(sbName, async () => {
      const { sandboxes } = await this.listSandboxes();
      const existing = sandboxes.get(sbName);
      if (!existing || existing.status === "sleeping" || existing.status === "stopped") return;
      try {
        await this.runCli(["sandbox", "suspend", sbName], 45_000);
      } catch {
        // Fallback to stop if compute driver does not support checkpoint/suspend
        await this.runCli(["sandbox", "stop", sbName], 45_000);
      }
    });
  }

  async stopSandbox(agentId: string): Promise<void> {
    const sbName = sandboxNameFor(agentId);
    await this.serialize(sbName, async () => {
      const { sandboxes } = await this.listSandboxes();
      if (!sandboxes.has(sbName)) return;
      await this.runCli(["sandbox", "stop", sbName], 45_000);
    });
  }

  async deleteSandbox(agentId: string): Promise<void> {
    const sbName = sandboxNameFor(agentId);
    await this.serialize(sbName, async () => {
      const { sandboxes } = await this.listSandboxes();
      if (!sandboxes.has(sbName)) return;
      await this.runCli(["sandbox", "delete", sbName], 60_000);
    });
  }

  async resetSandbox(agent: AgentDefinition, policyPath: string): Promise<void> {
    await this.deleteSandbox(agent.id);
    // Give OpenShell gateway a brief moment to complete async container removal
    const sbName = sandboxNameFor(agent.id);
    for (let i = 0; i < 15; i++) {
      const { sandboxes } = await this.listSandboxes();
      if (!sandboxes.has(sbName)) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    await this.ensureRunning(agent, policyPath);
  }

  async syncUpload(agent: AgentDefinition, policyPath: string, localPath: string, sandboxPath = "/workspace"): Promise<void> {
    const resolvedLocal = resolve(localPath.trim());
    if (!isAbsolute(resolvedLocal)) {
      throw new Error("Host path must be an absolute path.");
    }
    await access(resolvedLocal);
    const info = await stat(resolvedLocal);
    if (!info.isDirectory() && !info.isFile()) {
      throw new Error(`Host path "${resolvedLocal}" is not a file or directory.`);
    }
    if (!sandboxPath.startsWith("/workspace")) {
      throw new Error("Sandbox destination path must be inside /workspace.");
    }
    await this.ensureRunning(agent, policyPath);
    const sbName = sandboxNameFor(agent.id);
    await this.runCli(["sandbox", "upload", sbName, resolvedLocal, sandboxPath], 180_000);
  }

  async syncDownload(agent: AgentDefinition, policyPath: string, localPath: string, sandboxPath = "/workspace"): Promise<void> {
    const resolvedLocal = resolve(localPath.trim());
    if (!isAbsolute(resolvedLocal)) {
      throw new Error("Host destination path must be an absolute path.");
    }
    if (!sandboxPath.startsWith("/workspace")) {
      throw new Error("Sandbox source path must be inside /workspace.");
    }
    await mkdir(resolvedLocal, { recursive: true });
    await this.ensureRunning(agent, policyPath);
    const sbName = sandboxNameFor(agent.id);
    await this.runCli(["sandbox", "download", sbName, sandboxPath, resolvedLocal], 180_000);
  }

  async getLogs(agentId: string, tail = 80): Promise<string> {
    const sbName = sandboxNameFor(agentId);
    const { sandboxes } = await this.listSandboxes();
    if (!sandboxes.has(sbName)) {
      return "Agent workspace has not been started yet.";
    }
    try {
      const { stdout, stderr } = await this.runCli(
        ["logs", sbName, "--tail", String(Math.max(10, Math.min(500, tail)))],
        15_000
      );
      return (stdout || stderr || "").trim() || "(No recent activity logs.)";
    } catch (err) {
      return `Unable to read logs: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async openDaemonChannel(
    ctx: HostContext,
    agent: AgentDefinition,
    policyPath: string,
    openContext: EnvironmentOpenContext
  ): Promise<EnvironmentChannel> {
    await this.ensureRunning(agent, policyPath);
    openContext.signal.throwIfAborted();

    const sbName = sandboxNameFor(agent.id);
    const argv = [
      OPENSHELL_BIN,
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
      subprocessSvc = typeof ctx.get === "function" ? ctx.get<HostContext["subprocess"]>("subprocess") : ctx.subprocess;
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
        throw new Error(`Agent "${agent.name}" execution channel dropped piped streams.`);
      }
      const detail = (): string => child.collected.stderr?.readFrom(0).text.trim() ?? "";
      const ended = child.done.then(
        (outcome) =>
          new Error(
            `Agent "${agent.name}" sandbox daemon exited (${outcome.signal ?? `code ${outcome.exitCode}`}): ${detail()}`
          ),
        (err: unknown) =>
          new Error(`Agent "${agent.name}" sandbox daemon failed: ${(err as Error)?.message ?? String(err)}: ${detail()}`)
      );
      return {
        input: child.stdout,
        output: child.stdin,
        security: { kind: "authenticated-transport" },
        ended,
        close: () => {
          child.terminate();
        },
      };
    }

    // Fallback to node:child_process.spawn
    const child = spawn(argv[0], argv.slice(1), {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, OPENSHELL_COLOR: "never" },
    });
    const stderrChunks: string[] = [];
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrChunks.length < 32) stderrChunks.push(chunk.toString("utf8"));
    });
    const ended = new Promise<Error>((resolveEnded) => {
      child.once("error", (err) => {
        resolveEnded(new Error(`Agent "${agent.name}" sandbox daemon error: ${err.message}`));
      });
      child.once("exit", (code, signal) => {
        resolveEnded(
          new Error(
            `Agent "${agent.name}" sandbox daemon exited (${signal ?? `code ${code}`}): ${stderrChunks.join("").trim()}`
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
        try {
          child.kill("SIGTERM");
        } catch {
          /* ignore */
        }
      },
    };
  }
}
