# dsh-openshell-agents

This plugin runs every [`dsh`](https://github.com/deepseek-ai/deepseek-harness) workspace in an [NVIDIA OpenShell](https://github.com/NVIDIA/OpenShell) sandbox. It also adds personas. A persona is a saved role with its own instructions, model, and permissions.

## Sandboxes

- Each workspace gets one persistent sandbox, named `os-<slug>-<hash4>`. Standard, PTC, and Minimal sessions, personas, subagents, and team chats all run in it. API keys and OAuth secrets stay on the host.
- Files sync in both directions between the host workspace folder and `/workspace` in the sandbox. The sync skips caches such as `node_modules` and `.venv`, and it keeps `.git`.
- Files of 2 MiB or more go through `openshell sandbox upload`. Smaller files go in tar batches under 3 MiB, because `openshell sandbox exec` refuses more than 4 MiB of piped input.
- The plugin sizes sandbox CPU and memory from the host. To override this, set `DSH_OPENSHELL_CPU` and `DSH_OPENSHELL_MEMORY_MB`.
- A sandbox sleeps after 20 idle minutes and wakes on the next message. To change the time, set `DSH_OPENSHELL_IDLE_MINUTES`.

Sandbox status shows on the chip of a new session, in the Environment row of the right sidebar, and in the composer pill. If nothing needs attention, these show only the word "Sandbox" and the network preset. If something needs attention, they add a short status, for example "File sync failed". To change network access, edit approval, or MCP connectors, open "Sandbox settings…" from the workspace menu or the Environment row.

If another plugin owns the composer permission slot (for example `dsh-claude-style`), the composer pill does not appear. Use the Environment row instead.

## Personas, models, and schedules

Open Agents in the sidebar to create a persona. On the persona's "Configuration" tab, pick a model for the persona's chats, tasks, and schedules. "Default model" follows the last model that you picked in any chat.

- Start chat opens a new session in the persona's mode, on the persona's model.
- Run task starts a persona session with a one-time instruction.
- Schedule creates an automation task. "New session each run" starts each run in the persona's mode, on its model. "Same session each run" reuses one session and that session's model.
- Start team chat runs several personas at once in one workspace through `invoke_workspace_agent`. To give each persona its own git worktree, set `isolateWorktree: true`.

You can also pick a persona in the mode menu of a new session. The session then switches to the persona's model. If you switch back before the first message, the earlier model and effort come back. When a session loads, a model that you picked by hand in it wins over the persona's model.

Automation tasks that you make on the Automation tasks page have no model setting. A task that reuses a session uses that session's model. A task that starts new sessions uses the default model.

## Requirements

- `dsh` (`@deepseek-ai/dsh` `>=0.2.3-alpha.1`)
- NVIDIA OpenShell (`openshell` CLI and a running `openshell-gateway.service`)
- A base sandbox Docker image. The default is `dsh-openshell-base:latest`. To use another image, set `DSH_AGENTS_BASE_IMAGE`. The image must contain Node.js 24, `ripgrep` (`/usr/bin/rg`), `tar`, `git`, `/opt/dsh/daemon.js`, and `/workspace`.

## Build, test, and install

```bash
npm run typecheck
npm run build
npm test
npm pack
dsh plugin --profile web add ./dsh-openshell-agents-*.tgz
```
