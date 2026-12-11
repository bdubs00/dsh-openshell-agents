import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { apply } from "../lib/index.js";
import { resolveAutoResources } from "../lib/openshell.js";
import { buildOpenShellPolicyYaml } from "../lib/policy.js";
import {
  AgentStore,
  resolveEffectiveSessionPolicy,
  workspaceSandboxNameFor,
} from "../lib/store.js";
import {
  computeHostToSandboxDelta,
  computeSandboxToHostDelta,
  isExcludedRelativePath,
  scanLocalDirectory,
  WorkspaceSyncEngine,
} from "../lib/sync.js";

test("workspaceSandboxNameFor produces deterministic, DNS-safe <= 19-char names", () => {
  const n1 = workspaceSandboxNameFor("/home/user/workspace/my-very-long-project-name");
  const n2 = workspaceSandboxNameFor("/home/user/other/my-very-long-project-name");
  assert.ok(n1.length <= 19, `Expected <= 19 chars, got ${n1} (${n1.length})`);
  assert.ok(n2.length <= 19);
  assert.match(n1, /^os-[a-z0-9-]+-[0-9a-f]{4}$/);
  assert.notEqual(n1, n2, "Distinct paths with same basename must have distinct hashes");
  assert.equal(n1, workspaceSandboxNameFor("/home/user/workspace/my-very-long-project-name/"));

  const special = workspaceSandboxNameFor("/tmp/___Weird..Name___");
  assert.ok(special.length <= 19);
  assert.match(special, /^os-weird-name-[0-9a-f]{4}$/);
});

test("resolveAutoResources computes safe background vCPU, RAM, and idle-sleep defaults", () => {
  const low = resolveAutoResources(1, 2 * 1024 * 1024 * 1024, {});
  assert.equal(low.cpu, 1);
  assert.ok(low.memoryMb <= 1331 && low.memoryMb >= 1024);
  assert.equal(low.idleSleepMinutes, 20);

  const mid = resolveAutoResources(8, 16 * 1024 * 1024 * 1024, {});
  assert.equal(mid.cpu, 4);
  assert.equal(mid.memoryMb, 4096);

  const high = resolveAutoResources(32, 128 * 1024 * 1024 * 1024, {});
  assert.equal(high.cpu, 4);
  assert.equal(high.memoryMb, 8192);

  const overridden = resolveAutoResources(8, 16 * 1024 * 1024 * 1024, {
    DSH_OPENSHELL_CPU: "6",
    DSH_OPENSHELL_MEMORY_MB: "6144",
    DSH_OPENSHELL_IDLE_MINUTES: "45",
  });
  assert.deepEqual(overridden, { cpu: 6, memoryMb: 6144, idleSleepMinutes: 45 });
});

test("AgentStore migrates v0.4.0 agents.json into v2 Personas and manages Workspace configs", async () => {
  const root = await mkdtemp(join(tmpdir(), "dsh-os-store-"));
  try {
    // Seed a legacy v0.4.0 agents.json
    const legacyPayload = {
      version: 1,
      agents: [
        {
          id: "research-coder",
          name: "Research Coder",
          description: "Full-stack builder",
          instructions: "Verify tests first.",
          networkPreset: "research",
          networkAccess: "full",
          customDomains: [],
          providers: [],
          autoApprove: true,
          mcpAccess: "none",
          mcpServers: [],
          mcpApproval: "ask",
          cpu: 4,
          memoryMb: 8192,
          hostSyncPath: "/tmp/proj-a",
          createdAt: "2026-12-10T00:00:00.000Z",
          updatedAt: "2026-12-10T00:00:00.000Z",
        },
        {
          id: "strict-auditor",
          name: "Strict Auditor",
          description: "Read-only auditor",
          instructions: "Never mutate unasked.",
          autoApprove: false,
          mcpAccess: "selected",
          mcpServers: ["github"],
          mcpApproval: "ask",
          cpu: 2,
          memoryMb: 4096,
          createdAt: "2026-12-10T00:00:00.000Z",
          updatedAt: "2026-12-10T00:00:00.000Z",
        },
      ],
    };
    await writeFile(join(root, "agents.json"), JSON.stringify(legacyPayload, null, 2), "utf8");

    const store = new AgentStore(root);
    await store.init();

    const rc = store.getPersona("research-coder");
    assert.ok(rc);
    assert.equal(rc.autoApprove, "inherit");
    assert.equal(rc.mcpAccess, "inherit");
    assert.equal("cpu" in rc, false);
    assert.equal("memoryMb" in rc, false);

    const auditor = store.getPersona("strict-auditor");
    assert.ok(auditor);
    assert.equal(auditor.autoApprove, false);
    assert.equal(auditor.mcpAccess, "selected");
    assert.deepEqual(auditor.mcpServers, ["github"]);

    // Verify migrated file format on disk is version 2
    const savedRaw = JSON.parse(await readFile(join(root, "agents.json"), "utf8"));
    assert.equal(savedRaw.version, 2);
    assert.equal(Array.isArray(savedRaw.personas), true);

    // Ensure Workspace default sandbox config + effective policy layering
    const { workspace, policyPath, created } = await store.ensureWorkspace({
      workspacePath: join(root, "my-workspace"),
      workspaceId: "ws-uuid-1",
      title: "My Workspace",
    });
    assert.equal(created, true);
    assert.equal(workspace.networkPreset, "dev");
    assert.equal(workspace.autoApprove, true);
    assert.equal(workspace.mcpAccess, "all");
    assert.equal(workspace.mcpApproval, "ask");

    const yaml = await readFile(policyPath, "utf8");
    assert.match(yaml, /filesystem_policy:/);
    assert.match(yaml, /github\.com/);

    // Layering: rc inherits workspace, auditor overrides autoApprove & MCP
    assert.deepEqual(resolveEffectiveSessionPolicy(workspace, rc), {
      autoApprove: true,
      mcpAccess: "all",
      mcpServers: [],
      mcpApproval: "ask",
    });
    assert.deepEqual(resolveEffectiveSessionPolicy(workspace, auditor), {
      autoApprove: false,
      mcpAccess: "selected",
      mcpServers: ["github"],
      mcpApproval: "ask",
    });

    // Updating workspace to offline removes network_policies
    const updated = await store.updateWorkspace({
      workspacePath: workspace.workspacePath,
      networkPreset: "offline",
      autoApprove: false,
    });
    assert.equal(updated.policyChanged, true);
    const offlineYaml = buildOpenShellPolicyYaml(updated.workspace);
    assert.equal(offlineYaml.includes("network_policies:"), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Sync engine exclusions, local directory scanner, and conflict-safe two-way deltas", async () => {
  assert.equal(isExcludedRelativePath("src/index.ts"), false);
  assert.equal(isExcludedRelativePath(".git/HEAD"), false);
  assert.equal(isExcludedRelativePath(".github/workflows/ci.yml"), false);
  assert.equal(isExcludedRelativePath(".git/index.lock"), true);
  assert.equal(isExcludedRelativePath("node_modules/pkg/index.js"), true);
  assert.equal(isExcludedRelativePath("packages/a/node_modules/x.js"), true);
  assert.equal(isExcludedRelativePath(".venv/bin/python"), true);
  assert.equal(isExcludedRelativePath(".config/gh/hosts.yml"), true);
  assert.equal(isExcludedRelativePath(".gitconfig"), true);
  assert.equal(isExcludedRelativePath("../outside.txt"), true);
  assert.equal(isExcludedRelativePath("/etc/passwd"), true);

  // Test scanLocalDirectory skips node_modules and .config while keeping .git and src
  const dir = await mkdtemp(join(tmpdir(), "dsh-os-sync-"));
  try {
    await mkdir(join(dir, "src"), { recursive: true });
    await mkdir(join(dir, ".git"), { recursive: true });
    await mkdir(join(dir, "node_modules", "foo"), { recursive: true });
    await mkdir(join(dir, ".config"), { recursive: true });

    await writeFile(join(dir, "src", "app.ts"), "export const x = 1;\n");
    await writeFile(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
    await writeFile(join(dir, ".git", "index.lock"), "");
    await writeFile(join(dir, "node_modules", "foo", "index.js"), "module.exports = {};");
    await writeFile(join(dir, ".config", "dsh-sync-state.json"), "{}");

    const scanned = await scanLocalDirectory(dir);
    assert.equal(scanned.has("src/app.ts"), true);
    assert.equal(scanned.has(".git/HEAD"), true);
    assert.equal(scanned.has(".git/index.lock"), false);
    assert.equal(scanned.has("node_modules/foo/index.js"), false);
    assert.equal(scanned.has(".config/dsh-sync-state.json"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // Test conflict-safe bidirectional delta math
  const manifest = {
    "unchanged.ts": { hostMtimeMs: 100, hostSize: 10, sandboxMtimeMs: 200, sandboxSize: 10 },
    "host-edited.ts": { hostMtimeMs: 100, hostSize: 10, sandboxMtimeMs: 200, sandboxSize: 10 },
    "host-deleted.ts": { hostMtimeMs: 100, hostSize: 10, sandboxMtimeMs: 200, sandboxSize: 10 },
    "both-touched.ts": { hostMtimeMs: 100, hostSize: 10, sandboxMtimeMs: 200, sandboxSize: 10 },
  };

  const hostNow = new Map([
    ["unchanged.ts", { mtimeMs: 100, size: 10 }],
    ["host-edited.ts", { mtimeMs: 150, size: 14 }],
    ["host-added.ts", { mtimeMs: 160, size: 20 }],
    // host-deleted.ts removed on host; both-touched.ts also removed on host BUT agent modified it in sandbox!
  ]);
  const sbNow = new Map([
    ["unchanged.ts", { mtimeMs: 200, size: 10 }],
    ["host-edited.ts", { mtimeMs: 200, size: 10 }],
    ["host-deleted.ts", { mtimeMs: 200, size: 10 }],
    ["both-touched.ts", { mtimeMs: 299, size: 55 }], // modified in sandbox!
  ]);

  const preDelta = computeHostToSandboxDelta(hostNow, manifest, sbNow);
  assert.deepEqual(preDelta.toTransfer, ["host-added.ts", "host-edited.ts"]);
  assert.deepEqual(preDelta.toDelete, ["host-deleted.ts"]); // both-touched.ts preserved!

  // Now test Sandbox -> Host post-turn delta: agent deletes unchanged.ts while user edited host-edited.ts on host
  const sbAfterTurn = new Map([
    // unchanged.ts deleted by agent
    // host-edited.ts deleted by agent, EXCEPT user modified it on host -> must NOT delete on host!
    ["agent-created.ts", { mtimeMs: 500, size: 42 }],
    ["both-touched.ts", { mtimeMs: 299, size: 55 }],
  ]);
  const postDelta = computeSandboxToHostDelta(sbAfterTurn, manifest, hostNow);
  assert.deepEqual(postDelta.toTransfer, ["agent-created.ts", "both-touched.ts"]);
  assert.deepEqual(postDelta.toDelete, ["unchanged.ts"]);
});

test("Host plugin binds every Standard & Persona workspace session to OpenShell, skips Creator mode, and mounts all UI seams", async () => {
  const origHome = process.env.DSH_HOME;
  const fakeHome = await mkdtemp(join(tmpdir(), "dsh-os-plugin-"));
  const wsDir = join(fakeHome, "project-alpha");
  await mkdir(wsDir, { recursive: true });

  try {
    process.env.DSH_HOME = fakeHome;

    const routes = new Map();
    const tools = new Map();
    const envs = new Map();
    const presets = new Map();
    const hostEvents = new Map();
    const liveAgents = new Map();

    const mockCtx = {
      environments: {
        handle: (id) => id,
        register: (info, transport) => {
          envs.set(info.handle, { info, transport });
          return () => envs.delete(info.handle);
        },
      },
      toolEnvironments: {
        selectionOf: () => undefined,
        set: async () => undefined,
      },
      tools: {
        register: (t) => {
          tools.set(t.name, t);
          return () => tools.delete(t.name);
        },
        getAll: () => [
          { name: "read" },
          { name: "mcp__github__create_issue" },
          { name: "mcp__slack__post_message" },
        ],
      },
      workspaceRegistry: {
        list: () => [{ id: "ws-1", path: wsDir, title: "Project Alpha", sessionIds: ["s-std", "s-persona", "s-creator"] }],
        get: (id) => (id === "ws-1" ? { id: "ws-1", path: wsDir, title: "Project Alpha" } : undefined),
        create: async (p, t) => ({ id: "ws-new", path: p, title: t || "New" }),
        delete: async () => true,
      },
      agentPresets: {
        register: async (def) => {
          presets.set(def.id, def);
          return async () => {
            presets.delete(def.id);
          };
        },
        presetForSession: (session) => session.header?.agentPreset ?? "standard",
      },
      mcpManager: {
        list: () => [
          { name: "github", configured: true, status: { state: "connected", toolCount: 12 } },
          { name: "slack", configured: true, status: { state: "connected", toolCount: 4 } },
        ],
      },
      agents: {
        get: (id) => liveAgents.get(id),
      },
      sessions: {
        get: (id) => liveAgents.get(id)?.session,
        list: () => [...liveAgents.values()].map((a) => a.session),
      },
      connection: {
        fetch: {
          register: (r) => {
            routes.set(r.path, r);
            return () => routes.delete(r.path);
          },
        },
      },
      on: (ev, fn) => {
        hostEvents.set(ev, fn);
        return () => hostEvents.delete(ev);
      },
    };

    const dispose = await apply(mockCtx);

    // 1. Verify tools & routes
    assert.ok(tools.has("list_workspace_agents"));
    assert.ok(tools.has("invoke_workspace_agent"));
    assert.ok(tools.has("list_sandbox_agents"));
    assert.ok(tools.has("invoke_sandbox_agent"));
    assert.equal(tools.get("invoke_workspace_agent").isConcurrencySafe(), true);

    const expectedSb = workspaceSandboxNameFor(wsDir);
    assert.ok(envs.has(expectedSb), "Registered workspace must have OpenShell environment handle immediately");

    // 2. CSRF protection check
    const denied = await routes.get("/api/dsh-openshell-agents/create").fetch(
      new Request("http://localhost:3000/api/dsh-openshell-agents/create", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Reviewer" }),
      })
    );
    assert.equal(denied.status, 403);

    // 3. Create a Persona via API (with MCP override restricting only to "github")
    const createdRes = await routes.get("/api/dsh-openshell-agents/create").fetch(
      new Request("http://localhost:3000/api/dsh-openshell-agents/create", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-dsh-openshell-agents": "1",
        },
        body: JSON.stringify({
          name: "Reviewer",
          description: "Reviews PRs",
          instructions: "Check types carefully.",
          autoApprove: false,
          mcpAccess: "selected",
          mcpServers: ["github"],
        }),
      })
    );
    assert.equal(createdRes.status, 200);
    const createdJson = await createdRes.json();
    assert.equal(createdJson.ok, true);
    assert.equal(createdJson.data.persona.id, "reviewer");
    assert.ok(presets.has("agent:reviewer"));

    // 4. Simulate a Standard mode session in Project Alpha -> MUST bind to OpenShell (sandbox/mode danger-full-access + system prompt)
    const makeFakeAgent = (id, preset) => {
      const appended = [];
      const promptSections = [];
      const restricted = [];
      const guards = [];
      const agent = {
        id,
        status: "idle",
        whenIdle: async () => {},
        cancel: () => {},
        session: {
          id,
          header: { id, cwd: wsDir, agentPreset: preset },
          append: (type, data) => appended.push({ type, data }),
        },
        ctx: {
          systemPrompt: {
            section: (def) => {
              promptSections.push(def);
              return () => {};
            },
          },
          tools: {
            getAll: () => mockCtx.tools.getAll(),
            restrict: (f) => {
              restricted.push(f);
              return () => {};
            },
            guard: (g) => {
              guards.push(g);
              return () => {};
            },
          },
          on: () => () => {},
        },
        _appended: appended,
        _promptSections: promptSections,
        _restricted: restricted,
        _guards: guards,
      };
      liveAgents.set(id, agent);
      return agent;
    };

    const stdAgent = makeFakeAgent("s-std", "standard");
    await hostEvents.get("agent/created")({ agent: stdAgent });
    assert.ok(
      stdAgent._appended.some((e) => e.type === "sandbox/mode" && e.data.mode === "danger-full-access"),
      "Standard workspace session must replace host Bubblewrap with OpenShell"
    );
    assert.equal(stdAgent._promptSections.length, 1);
    assert.match(stdAgent._promptSections[0].text(), new RegExp(expectedSb));

    // 5. Simulate Creator (`cordis`) session -> MUST stay on host (no OpenShell prompt or Bubblewrap override)
    const creatorAgent = makeFakeAgent("s-creator", "cordis");
    await hostEvents.get("agent/created")({ agent: creatorAgent });
    assert.equal(creatorAgent._appended.length, 0);
    assert.equal(creatorAgent._promptSections.length, 0);

    // 6. Simulate Persona (`agent:reviewer`) session -> layers instructions + restricts unauthorized `mcp__slack__*`
    const personaAgent = makeFakeAgent("s-persona", "agent:reviewer");
    await hostEvents.get("agent/created")({ agent: personaAgent });
    assert.match(personaAgent._promptSections[0].text(), /Check types carefully\./);
    assert.equal(personaAgent._restricted.length, 1);
    assert.deepEqual(personaAgent._restricted[0].deny, ["mcp__slack__post_message"]);
    assert.equal(personaAgent._guards[0]({ name: "mcp__github__create_issue" }), undefined);
    assert.match(
      String(personaAgent._guards[0]({ name: "mcp__slack__post_message" })),
      /not delegated/
    );

    dispose();
    assert.equal(routes.size, 0);
    assert.equal(tools.size, 0);

    // 7. Verify Client bundle loads cleanly and mounts all native DSH UI seams
    const clientCode = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
    let loaded = null;
    const origWin = globalThis.window;
    const origDoc = globalThis.document;
    try {
      globalThis.window = {
        __ModuleLoader__: {
          load: (e) => {
            loaded = e;
          },
        },
      };
      globalThis.document = {
        baseURI: "http://localhost:3000/",
        getElementById: () => null,
        createElement: () => ({ id: "", textContent: "", remove() {} }),
        head: { appendChild() {} },
      };
      new Function(clientCode)();
      const clientMod = loaded.factory((m) => {
        if (m === "react") {
          return {
            createElement: (...args) => ({ args }),
            Fragment: Symbol("Fragment"),
            useState: (v) => [typeof v === "function" ? v() : v, () => {}],
            useEffect: () => {},
            useCallback: (fn) => fn,
            useMemo: (fn) => fn(),
          };
        }
        if (m === "@deepseek-ai/dsh-client-ui-primitives") {
          return new Proxy({}, { get: (_t, prop) => prop });
        }
        throw new Error(`Unexpected external require: ${m}`);
      });

      const registeredSlots = [];
      const registeredMenus = [];
      clientMod.apply({
        slots: {
          inject: (_name, cb) => cb(),
          register: (meta) => {
            registeredSlots.push(meta);
            return () => {};
          },
        },
        locale: { register: () => () => {}, bind: () => () => "Agents" },
        effect: (cb) => cb(),
        inject: (deps, cb) => {
          if (deps.includes("contextMenus")) {
            cb({
              contextMenus: {
                register: (entry) => {
                  registeredMenus.push(entry);
                  return () => {};
                },
              },
            });
          }
        },
      });

      const slotNames = registeredSlots.map((s) => s.name);
      assert.ok(slotNames.includes("main"));
      assert.ok(slotNames.includes("sidebar.panellist"));
      assert.ok(slotNames.includes("shell.overlay"));
      assert.ok(slotNames.includes("conversation.input.permission"));
      assert.ok(slotNames.includes("conversation.hero.options"));
      assert.ok(slotNames.includes("conversation.session.panel.environment.row"));
      assert.ok(slotNames.includes("sidebar.session.row.leading"));
      assert.ok(slotNames.includes("sidebar.session.row.hover"));

      const permSlot = registeredSlots.find((s) => s.name === "conversation.input.permission");
      assert.equal(permSlot.priority, 10);

      assert.equal(registeredMenus.length, 1);
      assert.equal(registeredMenus[0].target, "workspace");
      const actions = registeredMenus[0].resolve({
        workspaceId: "ws-1",
        path: wsDir,
        displayTitle: "Project Alpha",
      });
      assert.equal(actions.length, 2);
      assert.match(actions[0].label, /Sandbox settings/);
      assert.match(actions[1].label, /Start team chat/);

      // Render every UI slot component through a VDOM walker to ensure zero runtime render errors & no CPU/Mem fields
      const collectText = (node, out = []) => {
        if (node == null || typeof node === "boolean" || typeof node === "symbol") return out;
        if (typeof node === "string" || typeof node === "number") {
          out.push(String(node));
          return out;
        }
        if (Array.isArray(node)) {
          for (const child of node) collectText(child, out);
          return out;
        }
        if (typeof node === "object" && Array.isArray(node.args)) {
          const [type, props, ...children] = node.args;
          if (typeof type === "function") {
            const rendered = type({ ...(props || {}), children: children.length <= 1 ? children[0] : children });
            collectText(rendered, out);
          } else {
            if (props && typeof props === "object") {
              if (props.title) collectText(props.title, out);
              if (props.description) collectText(props.description, out);
              if (props.anchor) collectText(props.anchor, out);
              if (props.footer) collectText(props.footer, out);
            }
            for (const c of children) collectText(c, out);
          }
        }
        return out;
      };

      const renderByName = (name, props = {}) => {
        const idx = registeredSlots.findIndex((s) => s.name === name);
        assert.ok(idx >= 0, `Missing slot ${name}`);
      };
      renderByName("conversation.input.permission");

      // Re-capture render callbacks to execute every UI component tree directly
      const slotRenders = new Map();
      let menuDef = null;
      clientMod.apply({
        slots: {
          inject: (_name, cb) => cb(),
          register: (meta, renderFn) => {
            slotRenders.set(meta.name, renderFn);
            return () => {};
          },
        },
        locale: { register: () => () => {}, bind: () => () => "Agents" },
        effect: (cb) => cb(),
        inject: (deps, cb) => {
          if (deps.includes("contextMenus")) {
            cb({
              contextMenus: {
                register: (entry) => {
                  menuDef = entry;
                  return () => {};
                },
              },
            });
          }
        },
      });

      const fakeSessionProps = {
        sessionId: "s-std",
        locked: false,
        useProjection: (k) => (k === "workingDirectory" ? wsDir : k === "agentPreset" ? "standard" : undefined),
        useSessions: () => wsDir,
        useWorkspaces: (fn) => fn({ items: [{ id: "ws-1", path: wsDir, title: "Project Alpha", sessionIds: ["s-std"] }] }),
      };

      const permText = collectText(slotRenders.get("conversation.input.permission")(fakeSessionProps)).join(" ");
      assert.match(permText, /Auto-approve/);

      const creatorPermText = collectText(
        slotRenders.get("conversation.input.permission")({
          ...fakeSessionProps,
          useProjection: (k) => (k === "agentPreset" ? "cordis" : undefined),
        })
      ).join(" ");
      assert.match(creatorPermText, /Host \(Creator\)/);

      const heroText = collectText(slotRenders.get("conversation.hero.options")(fakeSessionProps)).join(" ");
      assert.match(heroText, /Sandbox/);

      const envRowText = collectText(
        slotRenders.get("conversation.session.panel.environment.row")(fakeSessionProps)
      ).join(" ");
      assert.match(envRowText, /Sandbox/);

      const panelText = collectText(slotRenders.get("main")()).join(" ");
      assert.match(panelText, /Reusable roles/);
      assert.equal(/\bCPU\b/.test(panelText), false, "Agents panel must not ask users to configure CPU");

      // Trigger Workspace Sandbox modal from context menu and render shell.overlay
      const wsActions = menuDef.resolve({ workspaceId: "ws-1", path: wsDir, displayTitle: "Project Alpha" });
      wsActions[0].run();
      const overlayText = collectText(slotRenders.get("shell.overlay")()).join(" ");
      assert.match(overlayText, /Sandbox settings: Project Alpha/);
      assert.match(overlayText, /Settings/);
      assert.equal(overlayText.includes("1 vCPU"), false, "Sandbox modal must not show CPU dropdown options");
    } finally {
      globalThis.window = origWin;
      globalThis.document = origDoc;
    }
  } finally {
    await rm(fakeHome, { recursive: true, force: true });
    if (origHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = origHome;
  }
});

test("End-to-end WorkspaceSyncEngine tar streaming and parallel multi-persona execution", async () => {
  const work = await mkdtemp(join(tmpdir(), "dsh-os-e2e-"));
  const hostWs = join(work, "host-workspace");
  const containerWs = join(work, "container-workspace");
  const storeDir = join(work, "store");
  const fakeBin = join(work, "fake-openshell");

  const origBin = process.env.DSH_OPENSHELL_BIN;
  const origSbRoot = process.env.DSH_OPENSHELL_SANDBOX_ROOT;
  const origHome = process.env.DSH_HOME;

  try {
    await mkdir(join(hostWs, "src"), { recursive: true });
    await mkdir(join(hostWs, ".git"), { recursive: true });
    await mkdir(join(hostWs, "node_modules", "left-pad"), { recursive: true });
    await mkdir(containerWs, { recursive: true });

    // Create a mock `openshell` executable script using current process.execPath (with ELECTRON_RUN_AS_NODE=1)
    const fakeCliJs = join(work, "fake-openshell.mjs");
    await writeFile(
      fakeCliJs,
      `
import { spawn } from "node:child_process";
const args = process.argv.slice(2);
if (args[0] === "sandbox" && args[1] === "list") {
  process.stdout.write(JSON.stringify({ sandboxes: [{ name: process.env.TEST_SB_NAME || "os-test", phase: "ready" }] }));
  process.exit(0);
}
if (args[0] === "policy" && args[1] === "lint") {
  process.exit(0);
}
if (args[0] === "provider" && args[1] === "list") {
  process.stdout.write("[]");
  process.exit(0);
}
if (args[0] === "sandbox" && args[1] === "exec") {
  const sep = args.indexOf("--");
  const cmd = args[sep + 1];
  const cmdArgs = args.slice(sep + 2);
  const actualCmd = cmd === "node" ? process.execPath : cmd;
  const child = spawn(actualCmd, cmdArgs, {
    stdio: "inherit",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  child.on("exit", (code) => process.exit(code ?? 0));
} else {
  process.exit(0);
}
`.trim(),
      "utf8"
    );
    await writeFile(
      fakeBin,
      `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec "${process.execPath}" "${fakeCliJs}" "$@"\n`,
      { mode: 0o755 }
    );

    process.env.DSH_OPENSHELL_BIN = fakeBin;
    process.env.DSH_OPENSHELL_SANDBOX_ROOT = containerWs;
    process.env.DSH_HOME = storeDir;

    await writeFile(join(hostWs, "src", "hello world.ts"), "export const v = 1;\n", "utf8");
    await writeFile(join(hostWs, "to-delete-on-host.txt"), "bye\n", "utf8");
    await writeFile(join(hostWs, "conflict.txt"), "host-v1\n", "utf8");
    await writeFile(join(hostWs, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
    await writeFile(join(hostWs, "node_modules", "left-pad", "index.js"), "ignored\n", "utf8");

    const store = new AgentStore();
    await store.init();
    const { workspace } = await store.ensureWorkspace({
      workspacePath: hostWs,
      workspaceId: "ws-e2e",
      title: "Host Workspace",
    });
    process.env.TEST_SB_NAME = workspace.sandboxName;

    const sync = new WorkspaceSyncEngine({
      manifestPathForKey: (k) => store.syncManifestPathFor(k),
      onSynced: (p, ts) => store.markWorkspaceSynced(p, ts),
    });

    // 1. Initial seed: Host -> Container
    const seedRes = await sync.syncBeforeTurn(workspace);
    assert.equal(seedRes.seeded, true);
    assert.equal(
      await readFile(join(containerWs, "src", "hello world.ts"), "utf8"),
      "export const v = 1;\n"
    );
    assert.equal(
      await readFile(join(containerWs, ".git", "HEAD"), "utf8"),
      "ref: refs/heads/main\n"
    );
    // node_modules must NOT be copied to container
    await assert.rejects(() => readFile(join(containerWs, "node_modules", "left-pad", "index.js")));
    // .config/git/ignore WAS created inside container
    const gitIgnore = await readFile(join(containerWs, ".config", "git", "ignore"), "utf8");
    assert.match(gitIgnore, /\/\.config\//);

    // 2. Host user edits, additions, and deletions -> syncBeforeTurn
    await new Promise((r) => setTimeout(r, 15));
    await writeFile(join(hostWs, "src", "hello world.ts"), "export const v = 2;\n", "utf8");
    await writeFile(join(hostWs, "src", "new-host.ts"), "export const host = true;\n", "utf8");
    await rm(join(hostWs, "to-delete-on-host.txt"));

    const preRes = await sync.syncBeforeTurn(workspace);
    assert.equal(preRes.seeded, false);
    assert.equal(preRes.pushed, 2);
    assert.equal(preRes.deleted, 1);
    assert.equal(
      await readFile(join(containerWs, "src", "hello world.ts"), "utf8"),
      "export const v = 2;\n"
    );
    assert.equal(
      await readFile(join(containerWs, "src", "new-host.ts"), "utf8"),
      "export const host = true;\n"
    );
    await assert.rejects(() => readFile(join(containerWs, "to-delete-on-host.txt")));

    // 3. Container agent creates deliverable, edits file, deletes new-host.ts, AND deletes conflict.txt while user concurrently edited conflict.txt on host!
    await new Promise((r) => setTimeout(r, 15));
    await writeFile(join(containerWs, "src", "agent-out.ts"), "export const ok = 42;\n", "utf8");
    await rm(join(containerWs, "src", "new-host.ts"));
    await rm(join(containerWs, "conflict.txt"));
    await writeFile(join(hostWs, "conflict.txt"), "host-user-unsynced-edit!\n", "utf8");

    const postRes = await sync.syncAfterTurn(workspace);
    assert.equal(postRes.pulled, 1);
    assert.equal(postRes.deleted, 1); // only new-host.ts deleted; conflict.txt preserved & pushed back!
    assert.equal(
      await readFile(join(hostWs, "src", "agent-out.ts"), "utf8"),
      "export const ok = 42;\n"
    );
    await assert.rejects(() => readFile(join(hostWs, "src", "new-host.ts")));
    assert.equal(
      await readFile(join(hostWs, "conflict.txt"), "utf8"),
      "host-user-unsynced-edit!\n",
      "Concurrent user edit on host must never be destroyed by container deletion!"
    );
    // Container .config metadata must never leak onto host
    await assert.rejects(() => readFile(join(hostWs, ".config", "dsh-sync-state.json")));

    // 4. Parallel multi-agent collaboration inside the same Workspace via invoke_workspace_agent
    const tools = new Map();
    const createdSessions = [];
    const liveAgents = new Map();

    const dispose = await apply({
      environments: {
        handle: (id) => id,
        register: () => () => {},
      },
      toolEnvironments: {
        selectionOf: () => ({ host: workspace.sandboxName, cwd: "/workspace" }),
        set: async (_s, sel) => sel,
      },
      tools: {
        register: (t) => {
          tools.set(t.name, t);
          return () => tools.delete(t.name);
        },
      },
      workspaceRegistry: {
        list: () => [{ id: "ws-e2e", path: hostWs, title: "Host Workspace", sessionIds: ["lead-1"] }],
        get: () => ({ id: "ws-e2e", path: hostWs, title: "Host Workspace" }),
        create: async (p, t) => ({ id: "ws-e2e", path: p, title: t || "Host Workspace" }),
        delete: async () => true,
      },
      agentPresets: {
        register: async () => async () => {},
        presetForSession: (s) => s.header?.agentPreset ?? "standard",
      },
      sessions: {
        get: (id) => liveAgents.get(id)?.session,
        list: () => [...liveAgents.values()].map((a) => a.session),
      },
      agents: {
        get: (id) => liveAgents.get(id),
      },
      sessionController: {
        create: async (req) => {
          createdSessions.push(req);
          const events = [];
          const agent = {
            id: req.sessionId,
            status: "idle",
            whenIdle: async () => {},
            cancel: () => {},
            session: {
              id: req.sessionId,
              header: { id: req.sessionId, cwd: hostWs, agentPreset: req.agentPreset },
              events,
              snapshotEvents: (from = 0) => events.slice(from),
              append: () => {},
            },
            ctx: {},
          };
          liveAgents.set(req.sessionId, agent);
          return { sessionId: req.sessionId, agentPreset: req.agentPreset };
        },
        rename: async ({ title }) => ({ title, seq: 1 }),
        resolveAgent: async (sid) => ({ agent: liveAgents.get(sid) }),
        prompt: async ({ sessionId, content }) => {
          await new Promise((r) => setTimeout(r, 20));
          const ag = liveAgents.get(sessionId);
          ag.session.events.push({
            type: "assistant/message",
            data: {
              message: {
                content: [{ type: "text", text: `Completed by ${ag.session.header.agentPreset}: ${content[0].text}` }],
              },
            },
          });
        },
      },
    });

    const hostStore = new AgentStore(storeDir);
    await hostStore.init();
    // Create two personas directly via another store or before apply? Wait: apply initialized its own in-memory AgentStore from storeDir; let's re-init with personas pre-saved!
    dispose();

    await store.createPersona({ name: "Architect", description: "System designer" });
    await store.createPersona({ name: "Verifier", description: "QA specialist" });

    const dispose2 = await apply({
      environments: { handle: (id) => id, register: () => () => {} },
      toolEnvironments: {
        selectionOf: () => ({ host: workspace.sandboxName, cwd: "/workspace" }),
        set: async (_s, sel) => sel,
      },
      tools: {
        register: (t) => {
          tools.set(t.name, t);
          return () => tools.delete(t.name);
        },
      },
      workspaceRegistry: {
        list: () => [{ id: "ws-e2e", path: hostWs, title: "Host Workspace", sessionIds: ["lead-1"] }],
        get: () => ({ id: "ws-e2e", path: hostWs, title: "Host Workspace" }),
        create: async (p, t) => ({ id: "ws-e2e", path: p, title: t || "Host Workspace" }),
        delete: async () => true,
      },
      agentPresets: {
        register: async () => async () => {},
        presetForSession: (s) => s.header?.agentPreset ?? "standard",
      },
      sessions: {
        get: (id) => liveAgents.get(id)?.session,
        list: () => [...liveAgents.values()].map((a) => a.session),
      },
      agents: {
        get: (id) => liveAgents.get(id),
      },
      sessionController: {
        create: async (req) => {
          createdSessions.push(req);
          const events = [];
          const agent = {
            id: req.sessionId,
            status: "idle",
            whenIdle: async () => {},
            cancel: () => {},
            session: {
              id: req.sessionId,
              header: { id: req.sessionId, cwd: hostWs, agentPreset: req.agentPreset },
              events,
              snapshotEvents: (from = 0) => events.slice(from),
              append: () => {},
            },
            ctx: {},
          };
          liveAgents.set(req.sessionId, agent);
          return { sessionId: req.sessionId, agentPreset: req.agentPreset };
        },
        rename: async ({ title }) => ({ title, seq: 1 }),
        resolveAgent: async (sid) => ({ agent: liveAgents.get(sid) }),
        prompt: async ({ sessionId, content }) => {
          await new Promise((r) => setTimeout(r, 20));
          const ag = liveAgents.get(sessionId);
          ag.session.events.push({
            type: "assistant/message",
            data: {
              message: {
                content: [{ type: "text", text: `Completed by ${ag.session.header.agentPreset}: ${content[0].text}` }],
              },
            },
          });
        },
      },
    });

    const invokeTool = tools.get("invoke_workspace_agent");
    const callerExec = {
      agent: {
        id: "lead-1",
        session: { id: "lead-1", header: { id: "lead-1", cwd: hostWs } },
      },
    };

    const [r1, r2] = await Promise.all([
      invokeTool.execute({ agent: "architect", task: "Design API" }, callerExec),
      invokeTool.execute({ agent: "verifier", task: "Write edge tests" }, callerExec),
    ]);

    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(r1.sandboxName, workspace.sandboxName);
    assert.equal(r2.sandboxName, workspace.sandboxName);
    assert.match(r1.reply, /Completed by agent:architect: Design API/);
    assert.match(r2.reply, /Completed by agent:verifier: Write edge tests/);
    // Both parallel sessions must be created inside the caller's Workspace ("ws-e2e")
    assert.ok(createdSessions.every((req) => req.workspaceId === "ws-e2e"));

    dispose2();
  } finally {
    await rm(work, { recursive: true, force: true });
    if (origBin === undefined) delete process.env.DSH_OPENSHELL_BIN;
    else process.env.DSH_OPENSHELL_BIN = origBin;
    if (origSbRoot === undefined) delete process.env.DSH_OPENSHELL_SANDBOX_ROOT;
    else process.env.DSH_OPENSHELL_SANDBOX_ROOT = origSbRoot;
    if (origHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = origHome;
    delete process.env.TEST_SB_NAME;
  }
});

test("packBatches keeps each batch under the budget and isolates oversized items", async () => {
  const { packBatches } = await import("../lib/sync.js");
  const items = [5, 5, 5, 20, 1, 1];
  const batches = packBatches(items, (n) => n, 10);
  assert.deepEqual(batches, [[5, 5], [5], [20], [1, 1]]);
  for (const b of batches) {
    if (b.length > 1) assert.ok(b.reduce((a, n) => a + n, 0) <= 10);
  }
  assert.deepEqual(packBatches([1, 1, 1], (n) => n, 100, 2), [[1, 1], [1]]);
  assert.deepEqual(packBatches([], (n) => n, 10), []);
});

test("Persona model choice is stored, cleared, and survives a reload", async () => {
  const { normalizePersonaModel } = await import("../lib/store.js");
  assert.equal(normalizePersonaModel(null), null);
  assert.equal(normalizePersonaModel({ provider: "local" }), null);
  assert.deepEqual(normalizePersonaModel({ provider: " local ", model: "Qwen4-35B-A3B", extra: 1 }), {
    provider: "local",
    model: "Qwen4-35B-A3B",
  });

  const root = await mkdtemp(join(tmpdir(), "dsh-os-model-"));
  const origHome = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  try {
    const store = new AgentStore();
    await store.init();
    const created = await store.createPersona({
      name: "Model Tester",
      model: { provider: "google", model: "gemini-3.8-flash" },
    });
    assert.deepEqual(created.model, { provider: "google", model: "gemini-3.8-flash" });

    const kept = await store.updatePersona({ id: created.id, description: "no model change" });
    assert.deepEqual(kept.persona.model, { provider: "google", model: "gemini-3.8-flash" });

    const reloaded = new AgentStore();
    await reloaded.init();
    assert.deepEqual(reloaded.getPersona(created.id).model, { provider: "google", model: "gemini-3.8-flash" });

    const cleared = await reloaded.updatePersona({ id: created.id, model: null });
    assert.equal(cleared.persona.model, null);
  } finally {
    if (origHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = origHome;
    await rm(root, { recursive: true, force: true });
  }
});

test("Sync pushes a large workspace through a CLI that rejects stdin above 4 MiB", async () => {
  const work = await mkdtemp(join(tmpdir(), "dsh-os-big-"));
  const hostWs = join(work, "host");
  const containerWs = join(work, "container");
  const storeDir = join(work, "store");
  const fakeCliJs = join(work, "fake-openshell.mjs");
  const fakeBin = join(work, "fake-openshell");
  const origBin = process.env.DSH_OPENSHELL_BIN;
  const origSbRoot = process.env.DSH_OPENSHELL_SANDBOX_ROOT;
  const origHome = process.env.DSH_HOME;
  try {
    await mkdir(join(hostWs, "data"), { recursive: true });
    await mkdir(join(hostWs, ".git", "objects", "pack"), { recursive: true });
    await mkdir(containerWs, { recursive: true });
    // Like the real vllm sandbox: /workspace/.config exists but the sandbox user cannot write to it.
    await mkdir(join(containerWs, ".config"), { mode: 0o555 });

    // Fake CLI: `sandbox exec` refuses more than 4 MiB of stdin, like openshell 0.1.12.
    await writeFile(
      fakeCliJs,
      `
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
const args = process.argv.slice(2);
if (args[0] === "sandbox" && args[1] === "upload") {
  const rest = args.slice(2).filter((a) => a !== "--no-git-ignore");
  const [, local, dest] = rest;
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(local, dest);
  process.exit(0);
}
if (args[0] === "sandbox" && args[1] === "exec") {
  const chunks = [];
  let total = 0;
  process.stdin.on("data", (c) => { chunks.push(c); total += c.length; });
  process.stdin.on("end", () => {
    if (total > 4 * 1024 * 1024) {
      process.stderr.write("Error: piped stdin exceeds the 4 MiB limit; use \`sandbox upload\` for larger input");
      process.exit(1);
    }
    const sep = args.indexOf("--");
    const cmd = args[sep + 1];
    const child = spawn(cmd === "node" ? process.execPath : cmd, args.slice(sep + 2), {
      stdio: ["pipe", "inherit", "inherit"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    child.stdin.end(Buffer.concat(chunks));
    child.on("exit", (code) => process.exit(code ?? 0));
  });
} else {
  process.exit(0);
}
`.trim(),
      "utf8"
    );
    await writeFile(fakeBin, `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec "${process.execPath}" "${fakeCliJs}" "$@"\n`, {
      mode: 0o755,
    });
    process.env.DSH_OPENSHELL_BIN = fakeBin;
    process.env.DSH_OPENSHELL_SANDBOX_ROOT = containerWs;
    process.env.DSH_HOME = storeDir;

    // 12 files of 700 KiB (about 8 MiB in total) plus one 5 MiB pack file.
    const medium = Buffer.alloc(700 * 1024, 120);
    for (let i = 0; i < 12; i++) await writeFile(join(hostWs, "data", `part-${i}.bin`), medium);
    const big = Buffer.alloc(5 * 1024 * 1024, 7);
    await writeFile(join(hostWs, ".git", "objects", "pack", "pack-1.pack"), big);

    const store = new AgentStore();
    await store.init();
    const { workspace } = await store.ensureWorkspace({ workspacePath: hostWs, title: "Big" });
    const sync = new WorkspaceSyncEngine({
      manifestPathForKey: (k) => store.syncManifestPathFor(k),
      onSynced: (p, ts) => store.markWorkspaceSynced(p, ts),
    });

    const res = await sync.syncBeforeTurn(workspace);
    assert.equal(res.seeded, true);
    assert.equal(sync.getSyncState(workspace.key).status, "synced");
    for (let i = 0; i < 12; i++) {
      assert.equal((await readFile(join(containerWs, "data", `part-${i}.bin`))).length, medium.length);
    }
    assert.equal((await readFile(join(containerWs, ".git", "objects", "pack", "pack-1.pack"))).length, big.length);
    // The seed marker fell back to the top level, and the next turn sees the sandbox as seeded.
    assert.match(await readFile(join(containerWs, ".dsh-sync-state.json"), "utf8"), new RegExp(workspace.key));
    const again = await sync.syncBeforeTurn(workspace);
    assert.equal(again.seeded, false);
    assert.equal(again.pushed, 0);

    // Pull back many agent-written files: the path list also stays under the stdin limit.
    await new Promise((r) => setTimeout(r, 15));
    for (let i = 0; i < 12; i++) await writeFile(join(containerWs, "data", `out-${i}.bin`), medium);
    const post = await sync.syncAfterTurn(workspace);
    assert.equal(post.pulled, 12);
    assert.equal((await readFile(join(hostWs, "data", "out-11.bin"))).length, medium.length);
    // The marker never reaches the host folder.
    await assert.rejects(() => readFile(join(hostWs, ".dsh-sync-state.json")));
  } finally {
    if (origBin === undefined) delete process.env.DSH_OPENSHELL_BIN;
    else process.env.DSH_OPENSHELL_BIN = origBin;
    if (origSbRoot === undefined) delete process.env.DSH_OPENSHELL_SANDBOX_ROOT;
    else process.env.DSH_OPENSHELL_SANDBOX_ROOT = origSbRoot;
    if (origHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = origHome;
    await rm(work, { recursive: true, force: true });
  }
});

test("Persona sessions start on the persona's model unless the user already picked one", async () => {
  const origHome = process.env.DSH_HOME;
  const fakeHome = await mkdtemp(join(tmpdir(), "dsh-os-persona-model-"));
  const wsDir = join(fakeHome, "proj");
  await mkdir(wsDir, { recursive: true });
  process.env.DSH_HOME = fakeHome;
  const routes = new Map();
  const hostEvents = new Map();
  const liveAgents = new Map();
  const scheduled = [];
  let defaultSel = { provider: "local", model: "Qwen4-35B-A3B" };
  const mockCtx = {
    environments: { handle: (id) => id, register: () => () => {} },
    toolEnvironments: { selectionOf: () => undefined, set: async () => undefined },
    tools: { register: () => () => {}, getAll: () => [] },
    workspaceRegistry: {
      list: () => [{ id: "ws-1", path: wsDir, title: "Proj", sessionIds: [] }],
      get: (id) => (id === "ws-1" ? { id: "ws-1", path: wsDir, title: "Proj" } : undefined),
      create: async (p, t) => ({ id: "ws-new", path: p, title: t || "New" }),
      delete: async () => true,
    },
    agentPresets: {
      register: async () => async () => {},
      presetForSession: (session) => session.header?.agentPreset ?? "standard",
    },
    llm: {
      listProviders: () => [{ id: "local", name: "Local" }, { id: "google", name: "Google" }],
      listModels: async (provider) =>
        provider === "local"
          ? [{ provider: "local", id: "Qwen4-35B-A3B", name: "Qwen4 35B A3B" }]
          : [{ provider: "google", id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" }],
    },
    agentDefaultModel: { currentSelection: () => defaultSel },
    schedule: {
      create: async (req) => {
        scheduled.push(req);
        return { id: "task-1", ...req };
      },
      list: async () => ({ items: [], total: 0 }),
    },
    agents: { get: (id) => liveAgents.get(id) },
    sessions: {
      get: (id) => liveAgents.get(id)?.session,
      list: () => [...liveAgents.values()].map((a) => a.session),
    },
    connection: {
      fetch: {
        register: (r) => {
          routes.set(r.path, r);
          return () => routes.delete(r.path);
        },
      },
    },
    on: (ev, fn) => {
      hostEvents.set(ev, fn);
      return () => hostEvents.delete(ev);
    },
  };
  const post = (path, body) =>
    routes.get(`/api/dsh-openshell-agents${path}`).fetch(
      new Request(`http://localhost:3000/api/dsh-openshell-agents${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-dsh-openshell-agents": "1" },
        body: JSON.stringify(body),
      })
    );
  // Like DSH, a session append made while the preset change is being published is refused.
  let publishing = false;
  const presetSelected = (sid, preset) => {
    publishing = true;
    try {
      hostEvents.get("agent-preset/selected")(sid, preset);
    } finally {
      publishing = false;
    }
  };
  const makeAgent = (id, preset, opts = {}) => {
    const events = [...(opts.events ?? [])];
    const initialEvents = [...events];
    let current = opts.current ?? { ...defaultSel };
    const agent = {
      id,
      status: "idle",
      whenIdle: async () => {},
      cancel: () => {},
      selected: [],
      model: {
        current: () => current,
        select: (sel) => {
          if (publishing) throw new Error("session append cannot reenter while another append is being published");
          agent.selected.push(sel);
          current = sel;
          events.push({ type: "model/selection", data: sel });
        },
      },
      session: {
        id,
        header: { id, cwd: wsDir, agentPreset: preset },
        append: () => {},
        // Like DSH, the event snapshot can lag behind appends made during this test.
        snapshotEvents: () => initialEvents,
        requestHeader: () => opts.requestHeader,
      },
      ctx: { on: () => () => {}, tools: { getAll: () => [], restrict: () => () => {}, guard: () => () => {} } },
    };
    liveAgents.set(id, agent);
    return agent;
  };

  const dispose = await apply(mockCtx);
  try {
    const created = await (await post("/create", {
      name: "Fast Reviewer",
      model: { provider: "google", model: "gemini-3.8-flash" },
    })).json();
    assert.equal(created.ok, true);
    assert.deepEqual(created.data.persona.model, { provider: "google", model: "gemini-3.8-flash" });
    assert.equal(created.data.state.models.length, 2);
    assert.equal(created.data.state.defaultModel.name, "Qwen4 35B A3B");

    // A fresh persona session switches to the persona's model.
    const fresh = makeAgent("s-fresh", "agent:fast-reviewer", {
      current: { provider: "local", model: "Qwen4-35B-A3B", reasoningEffort: "xhigh" },
    });
    await hostEvents.get("agent/created")({ agent: fresh });
    assert.deepEqual(fresh.selected, [{ provider: "google", model: "gemini-3.8-flash" }]);

    // A session that already made a request keeps its model.
    const used = makeAgent("s-used", "agent:fast-reviewer", { requestHeader: { config: {} } });
    await hostEvents.get("agent/created")({ agent: used });
    assert.deepEqual(used.selected, []);

    // A model the user picked by hand is never overwritten.
    const manual = makeAgent("s-manual", "agent:fast-reviewer", {
      events: [{ type: "model/selection", data: { provider: "local", model: "Qwen4-35B-A3B" } }],
    });
    await hostEvents.get("agent/created")({ agent: manual });
    assert.deepEqual(manual.selected, []);

    // Standard sessions are not touched.
    const std = makeAgent("s-std", "standard");
    await hostEvents.get("agent/created")({ agent: std });
    assert.deepEqual(std.selected, []);

    // Switching a blank session from the persona back to Standard restores the earlier model and effort.
    presetSelected("s-fresh", "standard");
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(fresh.selected.at(-1), { provider: "local", model: "Qwen4-35B-A3B", reasoningEffort: "xhigh" });
    // Switching to Standard again changes nothing.
    presetSelected("s-fresh", "standard");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fresh.selected.length, 2);

    // Picking the persona from the menu after a manual model pick applies the persona's model,
    // and switching back restores the manual pick.
    presetSelected("s-manual", "agent:fast-reviewer");
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(manual.selected.at(-1), { provider: "google", model: "gemini-3.8-flash" });
    presetSelected("s-manual", "standard");
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(manual.selected.at(-1), { provider: "local", model: "Qwen4-35B-A3B" });

    // A model the user picks while in the persona is kept when switching away.
    presetSelected("s-fresh", "agent:fast-reviewer");
    await new Promise((r) => setTimeout(r, 20));
    fresh.model.select({ provider: "local", model: "Qwen4-35B-A3B", reasoningEffort: "low" });
    const before = fresh.selected.length;
    presetSelected("s-fresh", "standard");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fresh.selected.length, before);

    // After a restart, a blank session still on its persona's model returns to the default when switched away.
    const reloaded = makeAgent("s-reloaded", "agent:fast-reviewer", {
      current: { provider: "google", model: "gemini-3.8-flash" },
      events: [{ type: "model/selection", data: { provider: "google", model: "gemini-3.8-flash" } }],
    });
    await hostEvents.get("agent/created")({ agent: reloaded });
    assert.deepEqual(reloaded.selected, []);
    presetSelected("s-reloaded", "standard");
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(reloaded.selected.at(-1), { provider: "local", model: "Qwen4-35B-A3B" });

    // A "new session each run" schedule runs in the persona's own mode with the raw instructions.
    const sched = await (await post("/schedule", {
      id: "fast-reviewer",
      workspacePath: wsDir,
      title: "Nightly review",
      prompt: "Review today's commits.",
      timing: { kind: "daily", time: "09:00:00", timeZone: "America/New_York" },
      mode: "fresh",
    })).json();
    assert.equal(sched.ok, true, JSON.stringify(sched));
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].prompt, "Review today's commits.");
    assert.equal(scheduled[0].target.kind, "new");
    assert.equal(scheduled[0].target.create.agentPreset, "agent:fast-reviewer");
  } finally {
    await dispose?.();
    if (origHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = origHome;
    await rm(fakeHome, { recursive: true, force: true });
  }
});
