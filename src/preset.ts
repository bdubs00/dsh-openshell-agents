import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { sandboxNameFor } from "./store.js";
import type { AgentDefinition } from "./types.js";

export const PRESET_PREFIX = "agent:";

export function presetIdForAgent(agentId: string): string {
  return `${PRESET_PREFIX}${agentId}`;
}

export function agentIdFromPreset(presetId: string | null | undefined): string | undefined {
  if (typeof presetId !== "string" || !presetId.startsWith(PRESET_PREFIX)) return undefined;
  const slug = presetId.slice(PRESET_PREFIX.length).trim();
  return slug || undefined;
}

/**
 * Resolve the base URL of `@deepseek-ai/dsh-web-app` so dynamically registered Agent Presets
 * resolve every core `@deepseek-ai/dsh-*` tool plugin identically to the built-in `standard` preset.
 */
export function resolveWebAppBaseUrl(): string {
  const req = createRequire(import.meta.url);
  const candidates = [
    "@deepseek-ai/dsh-web-app/package.json",
    "/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-app/package.json",
  ];
  for (const candidate of candidates) {
    try {
      const resolved = req.resolve(candidate);
      return pathToFileURL(resolved).href;
    } catch {
      /* try next */
    }
  }
  return import.meta.url;
}

function resolveAgentPresetSkillsDir(webAppBaseUrl: string): string | undefined {
  try {
    const req = createRequire(webAppBaseUrl);
    const pkg = req.resolve("@deepseek-ai/dsh-agent-preset/package.json");
    return join(dirname(pkg), "skills");
  } catch {
    return undefined;
  }
}

/**
 * Build a full `standard`-equivalent plugin composition for an OpenShell specialist Agent Preset.
 * Each Agent Preset carries the exact core DSH toolset (bash, fs, fs-search, jobs, schedule, skills,
 * goal, plan-mode, compaction, subagents, ask-user, todo, web, present, document) while our Host hook
 * binds its execution environment transparently to its isolated OpenShell sandbox (`/workspace`).
 */
export function buildPresetPluginsForAgent(
  agent: AgentDefinition,
  webAppBaseUrl: string
): readonly Record<string, unknown>[] {
  const skillsDir = resolveAgentPresetSkillsDir(webAppBaseUrl);
  const isWin = process.platform === "win32";
  const sbName = sandboxNameFor(agent.id);

  const personaPrefix = [
    `You are "${agent.name}" (agent id: ${agent.id}, sandbox: ${sbName}), a specialist coding and research agent powered by the {{model}} model.`,
    agent.description ? `Role: ${agent.description}` : "",
    "Your file and shell tools execute inside your isolated persistent Linux workspace at `/workspace` (Node 24, Python 3/uv, Go, git, gh, ripgrep, jq, sqlite3, build-essential).",
  ]
    .filter(Boolean)
    .join(" ");

  const plugins: Record<string, unknown>[] = [
    {
      id: "persona",
      name: "@deepseek-ai/dsh-persona",
      config: { prefix: personaPrefix },
    },
    {
      id: "agent-instructions",
      name: "@deepseek-ai/dsh-agent-instructions",
      config: { maxBytes: 65536 },
    },
    { id: "time-context", name: "@deepseek-ai/dsh-time-context" },
    {
      id: "tool-bash",
      name: "@deepseek-ai/dsh-tool-bash",
      disabled: isWin,
    },
    {
      id: "tool-pwsh",
      name: "@deepseek-ai/dsh-tool-pwsh",
      disabled: !isWin,
    },
    { id: "tool-fs", name: "@deepseek-ai/dsh-tool-fs" },
    {
      id: "tool-fs-search",
      name: "@deepseek-ai/dsh-tool-fs-search",
      config: { sampleOverCapGlobResults: false },
    },
    { id: "tool-jobs", name: "@deepseek-ai/dsh-tool-jobs" },
    { id: "tool-schedule", name: "@deepseek-ai/dsh-tool-schedule" },
    {
      id: "skill-filesystem",
      name: "@deepseek-ai/dsh-skill-filesystem",
      ...(skillsDir ? { config: { customSkillDirs: [skillsDir] } } : {}),
    },
    { id: "tool-skill", name: "@deepseek-ai/dsh-tool-skill" },
    { id: "command-goal", name: "@deepseek-ai/dsh-command-goal" },
    { id: "tool-goal", name: "@deepseek-ai/dsh-tool-goal" },
    {
      id: "planning",
      name: "cordis:group",
      group: true,
      isolate: { planMode: true },
      config: [
        {
          id: "plan-mode",
          name: "@deepseek-ai/dsh-plan-mode",
          config: {
            section:
              "You are in plan mode. Stay in plan mode until the user approves your plan through exit_plan_mode or switches the session mode. Explore first using non-mutating reads and searches; do not modify files or run mutating commands while in plan mode. When ready, call exit_plan_mode with the complete plan markdown.",
          },
        },
      ],
    },
    {
      id: "compaction",
      name: "cordis:group",
      group: true,
      isolate: { compaction: true, toolResultPruner: true },
      config: [
        { id: "compaction-basic", name: "@deepseek-ai/dsh-compaction-basic" },
        { id: "command-compact", name: "@deepseek-ai/dsh-command-compact" },
        {
          id: "tool-result-pruner",
          name: "@deepseek-ai/dsh-compaction-tool-result-pruner",
          config: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
        },
      ],
    },
    {
      id: "delegation",
      name: "cordis:group",
      group: true,
      isolate: { workflowEngine: true },
      config: [
        {
          id: "tool-subagent-control",
          name: "@deepseek-ai/dsh-tool-subagent-control",
          config: { interrupt: false },
        },
        {
          id: "tool-subagent",
          name: "@deepseek-ai/dsh-tool-subagent",
          config: {
            provider: "spawn",
            toolName: "subagent",
            modelSelection: true,
            modelDiscovery: true,
          },
        },
        {
          id: "tool-subagent-fork",
          name: "@deepseek-ai/dsh-tool-subagent",
          config: { provider: "fork", toolName: "subagent_fork" },
        },
        {
          id: "workflow-ptc",
          name: "@deepseek-ai/dsh-workflow-ptc",
          config: { provider: "spawn" },
        },
        { id: "tool-workflow", name: "@deepseek-ai/dsh-tool-workflow" },
      ],
    },
    { id: "tool-ask-user", name: "@deepseek-ai/dsh-tool-ask-user" },
    {
      id: "tool-todo",
      name: "@deepseek-ai/dsh-tool-todo",
      config: { allowParallelInProgress: true },
    },
    {
      id: "tool-web",
      name: "@deepseek-ai/dsh-tool-web",
      config: { fetch: true, searchTimeoutMs: 60000 },
    },
    { id: "present", name: "@deepseek-ai/dsh-tool-present" },
    { id: "tool-document", name: "@deepseek-ai/dsh-tool-document" },
  ];

  return plugins;
}
