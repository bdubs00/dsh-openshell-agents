import { spawn } from "node:child_process";
import { lstat, mkdir, readdir, readFile, realpath, rename, rmdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import type { Logger } from "./host-types.js";
import type { WorkspaceSandboxConfig, WorkspaceSyncStatus } from "./types.js";

function openshellBin(): string {
  return process.env.DSH_OPENSHELL_BIN?.trim() || "openshell";
}

function sandboxWorkspaceRoot(): string {
  return process.env.DSH_OPENSHELL_SANDBOX_ROOT?.trim() || "/workspace";
}

/**
 * Largest stdin payload sent to one `openshell sandbox exec`. The CLI rejects
 * piped stdin above 4 MiB, so each batch stays well under it.
 */
const EXEC_STDIN_BUDGET_BYTES = 3 * 1024 * 1024;

/** Host files at or above this size go through `openshell sandbox upload`, one file per call. */
const LARGE_FILE_BYTES = 2 * 1024 * 1024;

/** Most paths in one tar batch, so that one batch never runs long. */
const MAX_FILES_PER_BATCH = 4000;

const TAR_BLOCK = 512;

/** Bytes that one regular file adds to a GNU tar stream: header, long-name header, and padded data. */
function tarEntryBytes(relPath: string, size: number): number {
  const nameBytes = Buffer.byteLength(relPath, "utf8");
  const longName = nameBytes > 99 ? TAR_BLOCK + Math.ceil((nameBytes + 1) / TAR_BLOCK) * TAR_BLOCK : 0;
  return TAR_BLOCK + longName + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
}

/**
 * Split weighted items into batches whose weight stays under a budget.
 * An item heavier than the budget gets a batch of its own.
 */
export function packBatches<T>(
  items: readonly T[],
  weightOf: (item: T) => number,
  budget: number,
  maxCount = MAX_FILES_PER_BATCH
): T[][] {
  const batches: T[][] = [];
  let cur: T[] = [];
  let curWeight = 0;
  for (const item of items) {
    const w = Math.max(0, weightOf(item));
    if (cur.length > 0 && (curWeight + w > budget || cur.length >= maxCount)) {
      batches.push(cur);
      cur = [];
      curWeight = 0;
    }
    cur.push(item);
    curWeight += w;
  }
  if (cur.length > 0) batches.push(cur);
  return batches;
}

/** Bytes of one path in a NUL-separated list. */
function nulListBytes(relPath: string): number {
  return Buffer.byteLength(relPath, "utf8") + 1;
}

/** Directories skipped anywhere in the workspace tree during host <-> sandbox sync. */
export const EXCLUDED_DIR_NAMES = new Set([
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".next",
  ".nuxt",
  ".turbo",
  ".parcel-cache",
  ".cache",
]);

/** Top-level container home/runtime directories & files inside `/workspace` never synced to host. */
export const EXCLUDED_TOP_LEVEL = new Set([
  ".config",
  ".local",
  ".npm",
  ".cargo",
  ".rustup",
  ".go",
  ".gitconfig",
  ".bash_history",
  ".python_history",
  ".lesshst",
  // Seed marker used when /workspace/.config is not writable (for example, created by root).
  ".dsh-sync-state.json",
]);

/** Individual filenames skipped anywhere in the tree. */
export const EXCLUDED_FILE_NAMES = new Set([
  ".DS_Store",
  "Thumbs.db",
]);

export interface ScannedFileStat {
  mtimeMs: number;
  size: number;
}

export interface SyncManifestEntry {
  hostMtimeMs: number;
  hostSize: number;
  sandboxMtimeMs: number;
  sandboxSize: number;
}

export interface SyncManifestFile {
  version: 1;
  workspaceKey: string;
  workspacePath: string;
  sandboxName: string;
  updatedAt: string;
  files: Record<string, SyncManifestEntry>;
}

export interface SyncDeltaPlan {
  toTransfer: string[];
  toDelete: string[];
}

export function isSafeRelativePath(relPath: string): boolean {
  if (!relPath || typeof relPath !== "string") return false;
  if (relPath.includes("\0") || relPath.startsWith("/") || relPath.startsWith("\\")) return false;
  const segments = relPath.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return false;
  }
  return true;
}

export function isExcludedRelativePath(relPath: string): boolean {
  if (!isSafeRelativePath(relPath)) return true;
  const parts = relPath.split("/");
  if (EXCLUDED_TOP_LEVEL.has(parts[0])) return true;
  if (relPath === ".git/index.lock") return true;
  const fileName = parts[parts.length - 1];
  if (EXCLUDED_FILE_NAMES.has(fileName) || fileName.includes(".dsh-sync-tmp")) return true;
  for (let i = 0; i < parts.length - 1; i++) {
    if (EXCLUDED_DIR_NAMES.has(parts[i])) return true;
  }
  if (EXCLUDED_DIR_NAMES.has(fileName)) return true;
  return false;
}

/**
 * Pure delta calculation for Host -> Sandbox sync before a turn starts.
 */
export function computeHostToSandboxDelta(
  hostFiles: ReadonlyMap<string, ScannedFileStat>,
  manifestFiles: Readonly<Record<string, SyncManifestEntry>>,
  sandboxFiles?: ReadonlyMap<string, ScannedFileStat>
): SyncDeltaPlan {
  const toTransfer: string[] = [];
  const toDelete: string[] = [];

  for (const [relPath, hostStat] of hostFiles.entries()) {
    if (isExcludedRelativePath(relPath)) continue;
    const prev = manifestFiles[relPath];
    if (!prev || prev.hostMtimeMs !== hostStat.mtimeMs || prev.hostSize !== hostStat.size) {
      toTransfer.push(relPath);
    }
  }

  for (const [relPath, prev] of Object.entries(manifestFiles)) {
    if (isExcludedRelativePath(relPath)) continue;
    if (!hostFiles.has(relPath)) {
      // Only delete in sandbox if sandbox copy wasn't independently modified since last sync
      if (sandboxFiles) {
        const sbStat = sandboxFiles.get(relPath);
        if (!sbStat) continue;
        if (sbStat.mtimeMs !== prev.sandboxMtimeMs || sbStat.size !== prev.sandboxSize) {
          continue;
        }
      }
      toDelete.push(relPath);
    }
  }

  toTransfer.sort();
  toDelete.sort();
  return { toTransfer, toDelete };
}

/**
 * Pure delta calculation for Sandbox -> Host sync after a turn finishes or before sleep.
 */
export function computeSandboxToHostDelta(
  sandboxFiles: ReadonlyMap<string, ScannedFileStat>,
  manifestFiles: Readonly<Record<string, SyncManifestEntry>>,
  hostFiles: ReadonlyMap<string, ScannedFileStat>
): SyncDeltaPlan {
  const toTransfer: string[] = [];
  const toDelete: string[] = [];

  for (const [relPath, sbStat] of sandboxFiles.entries()) {
    if (isExcludedRelativePath(relPath)) continue;
    const prev = manifestFiles[relPath];
    if (!prev || prev.sandboxMtimeMs !== sbStat.mtimeMs || prev.sandboxSize !== sbStat.size) {
      toTransfer.push(relPath);
    }
  }

  for (const [relPath, prev] of Object.entries(manifestFiles)) {
    if (isExcludedRelativePath(relPath)) continue;
    if (!sandboxFiles.has(relPath)) {
      const hostStat = hostFiles.get(relPath);
      if (!hostStat) continue;
      // Preserve file on host if the user modified it on host while the turn was running
      if (hostStat.mtimeMs !== prev.hostMtimeMs || hostStat.size !== prev.hostSize) {
        continue;
      }
      toDelete.push(relPath);
    }
  }

  toTransfer.sort();
  toDelete.sort();
  return { toTransfer, toDelete };
}

/**
 * Fast async scan of a host directory, pruning excluded directories before descending.
 */
export async function scanLocalDirectory(rootDir: string): Promise<Map<string, ScannedFileStat>> {
  const out = new Map<string, ScannedFileStat>();
  const resolvedRoot = resolve(rootDir);

  const walk = async (currentAbs: string, relPrefix: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(currentAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      if (isExcludedRelativePath(relPath)) continue;

      const fullPath = join(currentAbs, name);
      if (entry.isDirectory()) {
        await walk(fullPath, relPath);
      } else if (entry.isFile()) {
        try {
          const st = await lstat(fullPath);
          if (st.isFile()) {
            out.set(relPath, {
              mtimeMs: Math.floor(st.mtimeMs),
              size: st.size,
            });
          }
        } catch {
          /* disappeared mid-scan */
        }
      } else if (entry.isSymbolicLink()) {
        // Allow intra-workspace relative symlinks only
        try {
          const realTarget = await realpath(fullPath);
          if (realTarget === resolvedRoot || realTarget.startsWith(`${resolvedRoot}${sep}`)) {
            const lst = await lstat(fullPath);
            out.set(relPath, {
              mtimeMs: Math.floor(lst.mtimeMs),
              size: lst.size,
            });
          }
        } catch {
          /* broken or external symlink */
        }
      }
    }
  };

  await walk(resolvedRoot, "");
  return out;
}

/**
 * Self-contained Node script executed inside `/workspace` via `openshell sandbox exec`.
 * Scans `/workspace` with identical exclusion rules and reports seed marker + file map as JSON.
 */
function buildSandboxScanScript(root: string): string {
  return `
const fs = require("node:fs");
const path = require("node:path");
const ROOT = ${JSON.stringify(root)};
const EX_DIRS = new Set(${JSON.stringify([...EXCLUDED_DIR_NAMES])});
const EX_TOP = new Set(${JSON.stringify([...EXCLUDED_TOP_LEVEL])});
const EX_FILES = new Set(${JSON.stringify([...EXCLUDED_FILE_NAMES])});

let seededKey = null;
for (const rel of [".config/dsh-sync-state.json", ".dsh-sync-state.json"]) {
  try {
    const raw = fs.readFileSync(path.posix.join(ROOT, rel), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.workspaceKey === "string") { seededKey = parsed.workspaceKey; break; }
  } catch {}
}

const files = {};
function walk(absDir, relPrefix) {
  let entries;
  try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    const name = ent.name;
    const rel = relPrefix ? relPrefix + "/" + name : name;
    if (!relPrefix && EX_TOP.has(name)) continue;
    if (rel === ".git/index.lock") continue;
    if (EX_FILES.has(name) || name.includes(".dsh-sync-tmp")) continue;
    if (EX_DIRS.has(name)) continue;
    const full = path.join(absDir, name);
    if (ent.isDirectory()) {
      walk(full, rel);
    } else if (ent.isFile()) {
      try {
        const st = fs.lstatSync(full);
        if (st.isFile()) files[rel] = [Math.floor(st.mtimeMs), st.size];
      } catch {}
    } else if (ent.isSymbolicLink()) {
      try {
        const real = fs.realpathSync(full);
        if (real === ROOT || real.startsWith(ROOT + "/")) {
          const lst = fs.lstatSync(full);
          files[rel] = [Math.floor(lst.mtimeMs), lst.size];
        }
      } catch {}
    }
  }
}
walk(ROOT, "");
process.stdout.write(JSON.stringify({ seededKey, files }));
`.trim();
}

function buildSandboxMarkSeededScript(root: string): string {
  return `
const fs = require("node:fs");
const path = require("node:path");
const ROOT = ${JSON.stringify(root)};
const key = process.argv[1] || "";
// Keep container-only config out of git status. Best effort: /workspace/.config can belong to root.
try {
  const gitCfgDir = path.posix.join(ROOT, ".config/git");
  fs.mkdirSync(gitCfgDir, { recursive: true });
  const igPath = path.posix.join(gitCfgDir, "ignore");
  let cur = "";
  try { cur = fs.readFileSync(igPath, "utf8"); } catch {}
  const lines = new Set(cur.split("\\n").map(s => s.trim()).filter(Boolean));
  let changed = false;
  for (const entry of ["/.config/", "/.gitconfig", "/.dsh-sync-state.json"]) {
    if (!lines.has(entry)) { lines.add(entry); changed = true; }
  }
  if (changed || !fs.existsSync(igPath)) {
    fs.writeFileSync(igPath, [...lines].join("\\n") + "\\n", "utf8");
  }
} catch {}
const state = JSON.stringify({ workspaceKey: key, updatedAt: new Date().toISOString() }) + "\\n";
try {
  fs.writeFileSync(path.posix.join(ROOT, ".config/dsh-sync-state.json"), state, "utf8");
} catch {
  fs.writeFileSync(path.posix.join(ROOT, ".dsh-sync-state.json"), state, "utf8");
}
`.trim();
}

function buildSandboxDeleteScript(root: string): string {
  return `
const fs = require("node:fs");
const path = require("node:path");
const ROOT = ${JSON.stringify(root)};
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => { raw += c; });
process.stdin.on("end", () => {
  const list = JSON.parse(raw || "[]");
  for (const rel of list) {
    if (typeof rel !== "string" || !rel || rel.includes("\\0") || rel.startsWith("/")) continue;
    const resolved = path.posix.resolve(ROOT, rel);
    if (!resolved.startsWith(ROOT + "/")) continue;
    try { fs.rmSync(resolved, { force: true }); } catch {}
    let dir = path.posix.dirname(resolved);
    while (dir.startsWith(ROOT + "/") && dir !== ROOT) {
      try {
        if (fs.readdirSync(dir).length === 0) {
          fs.rmdirSync(dir);
          dir = path.posix.dirname(dir);
        } else break;
      } catch { break; }
    }
  }
});
`.trim();
}

function execWithStdin(
  cmd: string,
  args: string[],
  stdinPayload?: string | Buffer,
  timeoutMs = 120_000
): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolveDone, rejectDone) => {
    const child = spawn(cmd, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, OPENSHELL_COLOR: "never" },
    });

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      rejectDone(new Error(`${cmd} ${args.slice(0, 3).join(" ")} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout?.on("data", (c: Buffer) => outChunks.push(c));
    child.stderr?.on("data", (c: Buffer) => {
      if (errChunks.length < 64) errChunks.push(c);
    });

    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectDone(err);
    });

    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stderr = Buffer.concat(errChunks).toString("utf8").trim();
      if (code === 0) {
        resolveDone({ stdout: Buffer.concat(outChunks), stderr });
      } else {
        rejectDone(new Error(stderr || `${cmd} exited with ${signal ?? `code ${code}`}`));
      }
    });

    child.stdin?.on("error", () => {});
    if (stdinPayload !== undefined) {
      child.stdin?.write(stdinPayload);
    }
    child.stdin?.end();
  });
}

function pipeProcesses(
  producer: { cmd: string; args: string[]; stdin?: Buffer | string },
  consumer: { cmd: string; args: string[] },
  timeoutMs = 180_000
): Promise<void> {
  return new Promise((resolvePipe, rejectPipe) => {
    const prod = spawn(producer.cmd, producer.args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, OPENSHELL_COLOR: "never" },
    });
    const cons = spawn(consumer.cmd, consumer.args, {
      stdio: ["pipe", "ignore", "pipe"],
      env: { ...process.env, OPENSHELL_COLOR: "never" },
    });

    const errChunks: string[] = [];
    let prodDone = false;
    let consDone = false;
    let settled = false;

    const fail = (msg: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { prod.kill("SIGTERM"); } catch { /* ignore */ }
      try { cons.kill("SIGTERM"); } catch { /* ignore */ }
      rejectPipe(new Error(msg));
    };

    const timer = setTimeout(() => {
      fail(`Sync stream timed out after ${timeoutMs}ms`);
    }, timeoutMs);

    prod.stderr?.on("data", (c: Buffer) => {
      if (errChunks.length < 32) errChunks.push(c.toString("utf8"));
    });
    cons.stderr?.on("data", (c: Buffer) => {
      if (errChunks.length < 32) errChunks.push(c.toString("utf8"));
    });

    prod.stdout?.pipe(cons.stdin!);
    prod.stdout?.on("error", () => {});
    cons.stdin?.on("error", () => {});

    prod.once("error", (err) => fail(`Sync producer error: ${err.message}`));
    cons.once("error", (err) => fail(`Sync consumer error: ${err.message}`));

    const checkBothDone = () => {
      if (!settled && prodDone && consDone) {
        settled = true;
        clearTimeout(timer);
        resolvePipe();
      }
    };

    prod.once("exit", (code, sig) => {
      if (code !== 0) {
        fail(`Sync tar pack failed (${sig ?? `code ${code}`}): ${errChunks.join("").trim()}`);
        return;
      }
      prodDone = true;
      checkBothDone();
    });

    cons.once("exit", (code, sig) => {
      if (code !== 0) {
        fail(`Sync tar extract failed (${sig ?? `code ${code}`}): ${errChunks.join("").trim()}`);
        return;
      }
      consDone = true;
      checkBothDone();
    });

    prod.stdin?.on("error", () => {});
    if (producer.stdin !== undefined) {
      prod.stdin?.write(producer.stdin);
    }
    prod.stdin?.end();
  });
}

async function verifyNoSymlinkAncestorOutsideRoot(rootDir: string, relPath: string): Promise<boolean> {
  const resolvedRoot = resolve(rootDir);
  const parts = relPath.split("/");
  let cur = resolvedRoot;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = join(cur, parts[i]);
    try {
      const lst = await lstat(cur);
      if (lst.isSymbolicLink()) {
        const real = await realpath(cur);
        if (real !== resolvedRoot && !real.startsWith(`${resolvedRoot}${sep}`)) {
          return false;
        }
      }
    } catch (err: any) {
      if (err?.code === "ENOENT") return true;
      return false;
    }
  }
  const finalTarget = join(resolvedRoot, ...parts);
  try {
    const lst = await lstat(finalTarget);
    if (lst.isSymbolicLink()) {
      const real = await realpath(finalTarget);
      if (real !== resolvedRoot && !real.startsWith(`${resolvedRoot}${sep}`)) {
        return false;
      }
    }
  } catch {
    /* file does not exist yet — safe to create */
  }
  return true;
}

export class WorkspaceSyncEngine {
  private readonly manifestPathForKey: (workspaceKey: string) => string;
  private readonly onSynced?: (workspacePath: string, timestamp: string) => Promise<void>;
  private readonly logger?: Logger;
  private readonly locks = new Map<string, Promise<void>>();
  private readonly seededInMemory = new Set<string>();
  private readonly statusByKey = new Map<string, { status: WorkspaceSyncStatus; error?: string }>();

  constructor(opts: {
    manifestPathForKey: (workspaceKey: string) => string;
    onSynced?: (workspacePath: string, timestamp: string) => Promise<void>;
    logger?: Logger;
  }) {
    this.manifestPathForKey = opts.manifestPathForKey;
    this.onSynced = opts.onSynced;
    this.logger = opts.logger;
  }

  getSyncState(workspaceKey: string): { status: WorkspaceSyncStatus; error?: string } {
    return this.statusByKey.get(workspaceKey) ?? { status: "idle" };
  }

  invalidateSandboxCache(sandboxName: string, workspaceKey?: string): void {
    this.seededInMemory.delete(sandboxName);
    if (workspaceKey) {
      this.statusByKey.delete(workspaceKey);
    }
  }

  private serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const chained = prev.then(() => gate);
    this.locks.set(key, chained);
    return prev
      .then(fn)
      .finally(() => {
        release();
        if (this.locks.get(key) === chained) {
          this.locks.delete(key);
        }
      });
  }

  private async readManifest(ws: WorkspaceSandboxConfig): Promise<SyncManifestFile | undefined> {
    const file = this.manifestPathForKey(ws.key);
    try {
      const raw = await readFile(file, "utf8");
      const parsed = JSON.parse(raw) as SyncManifestFile;
      if (parsed && parsed.version === 1 && parsed.workspaceKey === ws.key && parsed.files) {
        return parsed;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  private async writeManifest(
    ws: WorkspaceSandboxConfig,
    hostFiles: ReadonlyMap<string, ScannedFileStat>,
    sandboxFiles: ReadonlyMap<string, ScannedFileStat>
  ): Promise<string> {
    const files: Record<string, SyncManifestEntry> = {};
    const allPaths = new Set<string>([...hostFiles.keys(), ...sandboxFiles.keys()]);
    for (const rel of allPaths) {
      if (isExcludedRelativePath(rel)) continue;
      const hStat = hostFiles.get(rel);
      const sStat = sandboxFiles.get(rel);
      if (hStat && sStat) {
        files[rel] = {
          hostMtimeMs: hStat.mtimeMs,
          hostSize: hStat.size,
          sandboxMtimeMs: sStat.mtimeMs,
          sandboxSize: sStat.size,
        };
      }
    }
    const updatedAt = new Date().toISOString();
    const payload: SyncManifestFile = {
      version: 1,
      workspaceKey: ws.key,
      workspacePath: ws.workspacePath,
      sandboxName: ws.sandboxName,
      updatedAt,
      files,
    };
    const filePath = this.manifestPathForKey(ws.key);
    await mkdir(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${randomUUID().slice(0, 8)}.dsh-sync-tmp`;
    await writeFile(tmp, `${JSON.stringify(payload)}\n`, "utf8");
    await rename(tmp, filePath);
    await this.onSynced?.(ws.workspacePath, updatedAt).catch(() => {});
    return updatedAt;
  }

  async clearManifest(workspaceKey: string): Promise<void> {
    await rm(this.manifestPathForKey(workspaceKey), { force: true }).catch(() => {});
  }

  private async scanSandbox(sandboxName: string): Promise<{
    seededKey: string | null;
    files: Map<string, ScannedFileStat>;
  }> {
    const { stdout } = await execWithStdin(
      openshellBin(),
      [
        "sandbox",
        "exec",
        "--no-tty",
        "--no-login-shell",
        "--name",
        sandboxName,
        "--",
        "node",
        "-e",
        buildSandboxScanScript(sandboxWorkspaceRoot()),
      ],
      undefined,
      45_000
    );
    const parsed = JSON.parse(stdout.toString("utf8") || "{}") as {
      seededKey?: string | null;
      files?: Record<string, [number, number]>;
    };
    const map = new Map<string, ScannedFileStat>();
    if (parsed.files && typeof parsed.files === "object") {
      for (const [rel, tuple] of Object.entries(parsed.files)) {
        if (isExcludedRelativePath(rel) || !Array.isArray(tuple)) continue;
        map.set(rel, { mtimeMs: Number(tuple[0]) || 0, size: Number(tuple[1]) || 0 });
      }
    }
    return {
      seededKey: typeof parsed.seededKey === "string" ? parsed.seededKey : null,
      files: map,
    };
  }

  private async markSandboxSeeded(sandboxName: string, workspaceKey: string): Promise<void> {
    await execWithStdin(
      openshellBin(),
      [
        "sandbox",
        "exec",
        "--no-tty",
        "--no-login-shell",
        "--name",
        sandboxName,
        "--",
        "node",
        "-e",
        buildSandboxMarkSeededScript(sandboxWorkspaceRoot()),
        workspaceKey,
      ],
      undefined,
      20_000
    );
    this.seededInMemory.add(sandboxName);
  }

  /**
   * Copy host files into the sandbox. Small files go in tar batches that stay
   * under the exec stdin limit. Large files go through `openshell sandbox upload`.
   */
  private async pushFilesToSandbox(sandboxName: string, hostRoot: string, relPaths: readonly string[]): Promise<void> {
    const safePaths = relPaths.filter((p) => !isExcludedRelativePath(p));
    if (safePaths.length === 0) return;

    const small: { rel: string; bytes: number }[] = [];
    const large: string[] = [];
    for (const rel of safePaths) {
      let st;
      try {
        st = await lstat(join(hostRoot, ...rel.split("/")));
      } catch {
        continue; // removed since the scan; tar would fail on a missing path
      }
      if (st.isDirectory()) continue;
      if (st.isFile() && st.size >= LARGE_FILE_BYTES) {
        large.push(rel);
      } else {
        small.push({ rel, bytes: tarEntryBytes(rel, st.isFile() ? st.size : 0) });
      }
    }

    const batches = packBatches(small, (f) => f.bytes, EXEC_STDIN_BUDGET_BYTES);
    for (const batch of batches) {
      await this.pushTarBatch(
        sandboxName,
        hostRoot,
        batch.map((f) => f.rel)
      );
    }
    for (const rel of large) {
      await this.uploadLargeFile(sandboxName, hostRoot, rel);
    }
    if (batches.length > 1 || large.length > 0) {
      this.logger?.info?.(
        "[dsh-openshell-agents] Pushed %d files to %s in %d tar batches and %d uploads",
        small.length + large.length,
        sandboxName,
        batches.length,
        large.length
      );
    }
  }

  private async uploadLargeFile(sandboxName: string, hostRoot: string, relPath: string): Promise<void> {
    await execWithStdin(
      openshellBin(),
      [
        "sandbox",
        "upload",
        "--no-git-ignore",
        sandboxName,
        join(hostRoot, ...relPath.split("/")),
        posix.join(sandboxWorkspaceRoot(), relPath),
      ],
      undefined,
      600_000
    );
  }

  private async pushTarBatch(sandboxName: string, hostRoot: string, safePaths: readonly string[]): Promise<void> {
    if (safePaths.length === 0) return;
    const nulList = Buffer.from(`${safePaths.join("\0")}\0`, "utf8");
    const sbRoot = sandboxWorkspaceRoot();
    await pipeProcesses(
      {
        cmd: "tar",
        args: ["-C", hostRoot, "--null", "-T", "-", "-cf", "-"],
        stdin: nulList,
      },
      {
        cmd: openshellBin(),
        args: [
          "sandbox",
          "exec",
          "--no-tty",
          "--no-login-shell",
          "--name",
          sandboxName,
          "--",
          "tar",
          "-C",
          sbRoot,
          "--no-same-owner",
          "--no-same-permissions",
          "-xf",
          "-",
        ],
      }
    );
  }

  private async pullFilesFromSandbox(sandboxName: string, hostRoot: string, relPaths: readonly string[]): Promise<void> {
    const safePaths: string[] = [];
    for (const p of relPaths) {
      if (isExcludedRelativePath(p)) continue;
      if (await verifyNoSymlinkAncestorOutsideRoot(hostRoot, p)) {
        safePaths.push(p);
      }
    }
    if (safePaths.length === 0) return;
    await mkdir(hostRoot, { recursive: true });
    // The path list goes to the sandbox on stdin, so it also stays under the exec stdin limit.
    for (const batch of packBatches(safePaths, nulListBytes, EXEC_STDIN_BUDGET_BYTES)) {
      await this.pullTarBatch(sandboxName, hostRoot, batch);
    }
  }

  private async pullTarBatch(sandboxName: string, hostRoot: string, safePaths: readonly string[]): Promise<void> {
    const nulList = Buffer.from(`${safePaths.join("\0")}\0`, "utf8");
    const sbRoot = sandboxWorkspaceRoot();
    await pipeProcesses(
      {
        cmd: openshellBin(),
        args: [
          "sandbox",
          "exec",
          "--no-tty",
          "--no-login-shell",
          "--name",
          sandboxName,
          "--",
          "tar",
          "-C",
          sbRoot,
          "--null",
          "-T",
          "-",
          "-cf",
          "-",
        ],
        stdin: nulList,
      },
      {
        cmd: "tar",
        args: [
          "-C",
          hostRoot,
          "--no-same-owner",
          "--no-same-permissions",
          "--no-overwrite-dir",
          "-xf",
          "-",
        ],
      }
    );
  }

  private async deleteFilesInSandbox(sandboxName: string, relPaths: readonly string[]): Promise<void> {
    const safePaths = relPaths.filter((p) => !isExcludedRelativePath(p));
    if (safePaths.length === 0) return;
    // JSON adds quotes, a comma, and escapes; the weight leaves room for them.
    const batches = packBatches(
      safePaths,
      (p) => Buffer.byteLength(JSON.stringify(p), "utf8") + 1,
      EXEC_STDIN_BUDGET_BYTES
    );
    for (const batch of batches) {
      await execWithStdin(
        openshellBin(),
        [
          "sandbox",
          "exec",
          "--no-tty",
          "--no-login-shell",
          "--name",
          sandboxName,
          "--",
          "node",
          "-e",
          buildSandboxDeleteScript(sandboxWorkspaceRoot()),
        ],
        JSON.stringify(batch),
        30_000
      );
    }
  }

  private async deleteFilesOnHost(hostRoot: string, relPaths: readonly string[]): Promise<void> {
    const resolvedRoot = resolve(hostRoot);
    for (const rel of relPaths) {
      if (isExcludedRelativePath(rel)) continue;
      if (!(await verifyNoSymlinkAncestorOutsideRoot(resolvedRoot, rel))) continue;
      const target = resolve(resolvedRoot, ...rel.split("/"));
      if (target === resolvedRoot || !target.startsWith(`${resolvedRoot}${sep}`)) continue;
      await rm(target, { force: true }).catch(() => {});

      // Prune empty parent directories up to hostRoot
      let parent = dirname(target);
      while (parent !== resolvedRoot && parent.startsWith(`${resolvedRoot}${sep}`)) {
        try {
          const items = await readdir(parent);
          if (items.length === 0) {
            await rmdir(parent);
            parent = dirname(parent);
          } else {
            break;
          }
        } catch {
          break;
        }
      }
    }
  }

  /**
   * Ensure `/workspace` inside the Workspace's OpenShell sandbox reflects the latest host edits
   * before an agent turn or tool connection runs. Fast-paths to ~2ms local stat check when already
   * seeded and no host files changed.
   */
  async syncBeforeTurn(ws: WorkspaceSandboxConfig): Promise<{ pushed: number; deleted: number; seeded: boolean }> {
    return this.serialize(ws.key, async () => {
      await mkdir(ws.workspacePath, { recursive: true });
      const [hostFiles, manifest] = await Promise.all([
        scanLocalDirectory(ws.workspacePath),
        this.readManifest(ws),
      ]);

      // Fast path: container already verified seeded in this process and 0 host changes!
      if (this.seededInMemory.has(ws.sandboxName) && manifest) {
        const quickDelta = computeHostToSandboxDelta(hostFiles, manifest.files);
        if (quickDelta.toTransfer.length === 0 && quickDelta.toDelete.length === 0) {
          this.statusByKey.set(ws.key, { status: "synced" });
          return { pushed: 0, deleted: 0, seeded: false };
        }
      }

      this.statusByKey.set(ws.key, { status: "syncing" });
      try {
        const sbScan = await this.scanSandbox(ws.sandboxName);
        const isSeeded = sbScan.seededKey === ws.key && Boolean(manifest);

        if (!isSeeded) {
          // Brand-new or reset container: seed all host files into /workspace (and pull any pre-baked container files not on host)
          const allHostPaths = [...hostFiles.keys()];
          if (allHostPaths.length > 0) {
            await this.pushFilesToSandbox(ws.sandboxName, ws.workspacePath, allHostPaths);
          }
          const containerOnly = [...sbScan.files.keys()].filter((p) => !hostFiles.has(p));
          if (containerOnly.length > 0) {
            await this.pullFilesFromSandbox(ws.sandboxName, ws.workspacePath, containerOnly);
          }
          await this.markSandboxSeeded(ws.sandboxName, ws.key);
          const [finalHost, finalSb] = await Promise.all([
            containerOnly.length > 0 ? scanLocalDirectory(ws.workspacePath) : Promise.resolve(hostFiles),
            allHostPaths.length > 0 ? this.scanSandbox(ws.sandboxName).then((r) => r.files) : Promise.resolve(sbScan.files),
          ]);
          await this.writeManifest(ws, finalHost, finalSb);
          this.statusByKey.set(ws.key, { status: "synced" });
          return { pushed: allHostPaths.length, deleted: 0, seeded: true };
        }

        this.seededInMemory.add(ws.sandboxName);
        const delta = computeHostToSandboxDelta(hostFiles, manifest!.files, sbScan.files);
        if (delta.toTransfer.length === 0 && delta.toDelete.length === 0) {
          this.statusByKey.set(ws.key, { status: "synced" });
          return { pushed: 0, deleted: 0, seeded: false };
        }

        if (delta.toDelete.length > 0) {
          await this.deleteFilesInSandbox(ws.sandboxName, delta.toDelete);
        }
        if (delta.toTransfer.length > 0) {
          await this.pushFilesToSandbox(ws.sandboxName, ws.workspacePath, delta.toTransfer);
        }

        const finalSb = await this.scanSandbox(ws.sandboxName);
        await this.writeManifest(ws, hostFiles, finalSb.files);
        this.statusByKey.set(ws.key, { status: "synced" });
        return {
          pushed: delta.toTransfer.length,
          deleted: delta.toDelete.length,
          seeded: false,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.statusByKey.set(ws.key, { status: "error", error: message });
        this.logger?.warn?.("[dsh-openshell-agents] Pre-turn sync failed for %s: %s", ws.sandboxName, message);
        throw err;
      }
    });
  }

  /**
   * Persist agent changes from `/workspace` back to the host `Workspace.path` after a turn finishes
   * or before putting the sandbox to sleep, while also incorporating any concurrent host edits safely.
   */
  async syncAfterTurn(ws: WorkspaceSandboxConfig): Promise<{ pulled: number; deleted: number; pushed: number }> {
    return this.serialize(ws.key, async () => {
      this.statusByKey.set(ws.key, { status: "syncing" });
      try {
        await mkdir(ws.workspacePath, { recursive: true });
        const [hostFiles, sbScan, manifest] = await Promise.all([
          scanLocalDirectory(ws.workspacePath),
          this.scanSandbox(ws.sandboxName),
          this.readManifest(ws),
        ]);

        if (sbScan.seededKey !== ws.key || !manifest) {
          // Fallback reconciliation if manifest was missing
          const sbOnlyOrNewer = [...sbScan.files.keys()];
          if (sbOnlyOrNewer.length > 0) {
            await this.pullFilesFromSandbox(ws.sandboxName, ws.workspacePath, sbOnlyOrNewer);
          }
          await this.markSandboxSeeded(ws.sandboxName, ws.key);
          const refreshedHost = await scanLocalDirectory(ws.workspacePath);
          await this.writeManifest(ws, refreshedHost, sbScan.files);
          this.statusByKey.set(ws.key, { status: "synced" });
          return { pulled: sbOnlyOrNewer.length, deleted: 0, pushed: 0 };
        }

        this.seededInMemory.add(ws.sandboxName);
        const sbToHost = computeSandboxToHostDelta(sbScan.files, manifest.files, hostFiles);
        // Also check if user added/edited files on host that the agent did NOT touch in sandbox
        const sbTouched = new Set([...sbToHost.toTransfer, ...sbToHost.toDelete]);
        const hostToSb = computeHostToSandboxDelta(hostFiles, manifest.files, sbScan.files);
        const safeHostPushes = hostToSb.toTransfer.filter((p) => !sbTouched.has(p));

        if (
          sbToHost.toTransfer.length === 0 &&
          sbToHost.toDelete.length === 0 &&
          safeHostPushes.length === 0
        ) {
          this.statusByKey.set(ws.key, { status: "synced" });
          return { pulled: 0, deleted: 0, pushed: 0 };
        }

        if (sbToHost.toDelete.length > 0) {
          await this.deleteFilesOnHost(ws.workspacePath, sbToHost.toDelete);
        }
        if (sbToHost.toTransfer.length > 0) {
          await this.pullFilesFromSandbox(ws.sandboxName, ws.workspacePath, sbToHost.toTransfer);
        }
        if (safeHostPushes.length > 0) {
          await this.pushFilesToSandbox(ws.sandboxName, ws.workspacePath, safeHostPushes);
        }

        const [finalHost, finalSb] = await Promise.all([
          scanLocalDirectory(ws.workspacePath),
          safeHostPushes.length > 0 ? this.scanSandbox(ws.sandboxName).then((r) => r.files) : Promise.resolve(sbScan.files),
        ]);
        await this.writeManifest(ws, finalHost, finalSb);
        this.statusByKey.set(ws.key, { status: "synced" });
        return {
          pulled: sbToHost.toTransfer.length,
          deleted: sbToHost.toDelete.length,
          pushed: safeHostPushes.length,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.statusByKey.set(ws.key, { status: "error", error: message });
        this.logger?.warn?.("[dsh-openshell-agents] Post-turn sync failed for %s: %s", ws.sandboxName, message);
        throw err;
      }
    });
  }

  /**
   * Full two-way manual reconciliation ("Sync now" button): applies any host user edits first,
   * then pulls any container edits back to host.
   */
  async syncBidirectionalNow(ws: WorkspaceSandboxConfig): Promise<{ pushed: number; pulled: number; deleted: number }> {
    const pre = await this.syncBeforeTurn(ws);
    const post = await this.syncAfterTurn(ws);
    return {
      pushed: pre.pushed + post.pushed,
      pulled: post.pulled,
      deleted: pre.deleted + post.deleted,
    };
  }
}
