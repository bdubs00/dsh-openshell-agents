# dsh-openshell-agents

Isolated specialist **Agents** for [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness), implicitly backed by [NVIDIA OpenShell](https://github.com/NVIDIA/OpenShell) sandboxes with native Workspace grouping, Agent Teams integration, and autonomous task scheduling.

## Features

- **Agents Sidebar Panel** — Appears directly above **Plugins** in the DSH Web UI for creating, editing, chatting with, running tasks on, scheduling, syncing, sleeping, waking, and resetting specialist Agents.
- **Implicit OpenShell Sandboxing** — DSH remains the harness on the host (API keys never enter the container); each Agent gets a dedicated persistent OpenShell sandbox (`ag-<slug>`) running DSH's remote `daemon.js` over `openshell sandbox exec`. All core tools (`read`, `write`, `edit`, `glob`, `grep`, `bash`) execute transparently inside `/workspace`.
- **Tailored Network Policies** — Human-friendly presets (`Offline`, `Dev Packages`, `Dev + Research`, `Custom Allowlist` with `Full HTTPS` or `Read-only REST`) automatically validated via `openshell policy lint`.
- **Native DSH Workspace Grouping & Identity Indicators** — Each Agent automatically owns a dedicated DSH Workspace so its chats group neatly in the left sidebar (never dumped in `Ungrouped`). Open Agent chats clearly denote the active Agent and sandbox name in:
  - The **Chat Header** badge (`Research Coder · ag-research-coder`)
  - The blank **New Session** hero bar
  - The right-sidebar **Environment** card (replaces `This computer` with `ag-<slug> · <Agent Name>`)
  - Left-sidebar session row indicators and hover cards
- **Native DSH Agent Teams + Parallel Specialist Delegation**:
  - One-click **Start Team Chat** enables DSH's native **Agent Teams** (`Shared tasks` board + subagents) pre-briefed with your selected OpenShell specialist roster.
  - Subagents spawned inside an Agent's chat automatically inherit that Agent's OpenShell sandbox.
  - Registers `list_sandbox_agents` and parallel-safe `invoke_sandbox_agent` (`environment: 'independent'`, `isConcurrencySafe: () => true`) so any chat, Team Lead, or Automation task can orchestrate multiple isolated Agents concurrently.
- **Autonomous Scheduling** — Schedule recurring or one-shot native DSH Automation tasks targeting an Agent's persistent session or fresh per-run sessions.

## Requirements

- DeepSeek Harness (`@deepseek-ai/dsh` `>=0.2.3-alpha.1`)
- NVIDIA OpenShell (`openshell` CLI + active `openshell-gateway.service`)
- A base sandbox Docker image (default: `dsh-openshell-base:latest`, overridable via `DSH_AGENTS_BASE_IMAGE`) containing Node.js 24, `ripgrep` (`/usr/bin/rg`), `/opt/dsh/daemon.js`, and `/workspace`.

## Build & Install

```bash
pnpm install
npm run typecheck
npm run build
npm pack
dsh plugin --profile web add ./dsh-openshell-agents-*.tgz
```
