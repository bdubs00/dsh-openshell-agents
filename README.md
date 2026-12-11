# dsh-openshell-agents

Isolated specialist **Agents** for [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness), implicitly backed by [NVIDIA OpenShell](https://github.com/NVIDIA/OpenShell) sandboxes and registered as native DSH **Agent Presets**, with Agent Teams integration and autonomous task scheduling.

## Features

- **Native DSH Agent Presets** — Every configured Agent registers directly into DSH's native `agentPresets` registry (`agent:<slug>`), keeping **Workspaces** purely for host directories while Agents appear right alongside `Standard mode` in the **New Session** mode picker, the native chat header label, and the right-sidebar **Environment** panel. Switching modes on a blank New Session dynamically binds or unbinds the OpenShell sandbox.
- **Native Agents View** — Appears directly above **Plugins** in the left sidebar and follows the same split master/detail layout and design primitives as DSH's native **Automation tasks** view (`+ New` split button, calm filter tabs, hairline search bar, flat list rows, and inline Overview / Configuration / Activity detail pane).
- **Implicit OpenShell Sandboxing** — DSH remains the harness on the host (API keys never enter the container); each Agent owns a dedicated persistent OpenShell sandbox (`ag-<slug>`) running DSH's remote `daemon.js` over `openshell sandbox exec`. Core file and shell tools (`read`, `write`, `edit`, `glob`, `grep`, `bash`) execute transparently inside `/workspace`, and the right-sidebar **Environment** card displays `ag-<slug> · /workspace`.
- **Tailored Network Policies** — Human-friendly presets (`Offline`, `Dev packages`, `Dev + Research`, `Custom allowlist` with `Full HTTPS` or `Read-only`) automatically validated via `openshell policy lint`.
- **Host-Brokered Per-Agent MCP Delegation** — Configure MCP servers once in DSH (**Plugins → Connectors**) on the host so OAuth tokens and secrets never enter any sandbox, then choose per-Agent MCP access (`None`, `Selected servers`, or `All servers`) and MCP approval policy (`Ask before each call` vs `Auto-approve`). Enforced at both tool-visibility (`tools.restrict`) and monotonic execution-guard (`tools.guard` + `tools/pre-execute`) layers, including DSH's `dsh-mcp-resources` tools.
- **Native DSH Agent Teams + Parallel Specialist Delegation**:
  - **Start team chat** (from the `+ New` menu or `•••` toolbar menu) launches a native DSH **Agent Teams** session (`Shared tasks` board + subagents) pre-briefed with your selected OpenShell specialist roster.
  - Subagents spawned inside an Agent's chat automatically inherit that Agent's OpenShell sandbox.
  - Registers `list_sandbox_agents` and concurrency-safe `invoke_sandbox_agent` (`environment: 'independent'`, `isConcurrencySafe: () => true`) so any chat, Team Lead, or Automation task can invoke multiple isolated Agents in parallel.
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
