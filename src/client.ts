import * as React from "react";
import {
  Button,
  IconAgentPresetOutlineRegular,
  IconChevronDownOutlineRegular,
  IconClockOutlineRegular,
  IconCloseOutlineRegular,
  IconEllipsisOutlineRegular,
  IconNewChatOutlineRegular,
  IconPauseOutlineRegular,
  IconPlayOutlineRegular,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular,
  IconSparkleRegular,
  IconTrashOutlineRegular,
  IconUsersOutlineRegular,
  Input,
  Menu,
  MenuItemButton,
  Modal,
  Switch,
  Tooltip,
} from "@deepseek-ai/dsh-client-ui-primitives";
import type {
  AgentPersona,
  AgentPersonaView,
  AgentsStateSnapshot,
  CreatePersonaInput,
  CreateTeamChatInput,
  McpAccessMode,
  McpApprovalMode,
  McpServerSummary,
  ModelOption,
  NetworkAccessMode,
  NetworkPreset,
  PersonaAutoApproveMode,
  PersonaMcpAccessMode,
  PersonaMcpApprovalMode,
  SandboxRuntimeStatus,
  ScheduleTimingInput,
  SessionRuntimeIdentity,
  UpdateWorkspaceSandboxInput,
  WorkspaceLifecycleAction,
  WorkspaceSandboxView,
} from "./types.js";

const h = React.createElement;

const PANEL_ID = "agents";
const PANEL_ORDER = -10;
const NS = "dsh-openshell-agents";
const STYLE_ID = "dsh-os-agents-ui-style-v50";
const API_PREFIX = "/api/dsh-openshell-agents";
const PRESET_PREFIX = "agent:";
const MUTATION_HEADERS: Record<string, string> = {
  "content-type": "application/json",
  "x-dsh-openshell-agents": "1",
};

interface ClientContext {
  slots?: {
    register(
      meta: Record<string, unknown>,
      render: (...args: any[]) => React.ReactNode
    ): (() => void) | void;
    inject?(slotName: string, callback: () => (() => void) | void): (() => void) | void;
  };
  locale?: {
    register?(ns: string, dict: Record<string, Record<string, string>>): (() => void) | void;
    bind?(ns: string): (key: string) => string;
  };
  effect?(callback: () => void | (() => void), label?: string): (() => void) | void;
  inject?(
    deps: readonly string[],
    callback: (scope: any) => void | (() => void)
  ): (() => void) | void;
  get?<T = any>(key: string): T | undefined;
}

interface UiWorkspaceServiceLike {
  openSession?(sessionId: string): void;
  startSession?(
    workspaceId?: string,
    options?: { clearPreviousDraft?: boolean; agentPreset?: string }
  ): void;
}

interface LayoutServiceLike {
  selectPanel?(id: string | null): void;
}

interface WorkspaceContextMenuTarget {
  readonly workspaceId: string;
  readonly path: string;
  readonly displayTitle: string;
}

function resolveApiUrl(path: string): string {
  if (typeof path !== "string" || path.charAt(0) !== "/" || path.charAt(1) === "/") return path;
  if (typeof document === "undefined" || !document.baseURI) return path;
  try {
    const url = new URL(document.baseURI);
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return new URL(path.slice(1), url.href).href;
  } catch {
    return path;
  }
}

async function callApi<T = any>(subpath: string, init?: RequestInit): Promise<T> {
  const url = resolveApiUrl(`${API_PREFIX}${subpath}`);
  const res = await fetch(url, {
    credentials: "same-origin",
    ...init,
  });
  const text = await res.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Unexpected response (HTTP ${res.status})`);
  }
  if (!res.ok || !parsed?.ok) {
    throw new Error(parsed?.error || `Request failed (HTTP ${res.status})`);
  }
  return parsed.data as T;
}

const CSS = `
.dsh-ag-page{display:flex;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font-size:14px;line-height:1.6}
.dsh-ag-list-pane{display:flex;flex:1;flex-direction:column;min-width:0;min-height:0}
.dsh-ag-scroll{flex:1;min-height:0;overflow:auto;scrollbar-gutter:stable;--dsh-scrollbar-width:9px;--dsh-scrollbar-thumb-border:2px}
.dsh-ag-content{max-width:calc(960px + 2 * clamp(24px,4vw,48px));margin:0 auto;padding:0 clamp(24px,4vw,48px) 48px;display:flex;flex-direction:column;box-sizing:border-box;min-height:100%}
@media (max-width:767px){.dsh-ag-content{padding-inline:20px}}

.dsh-ag-heading{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:16px;padding-top:28px;margin-bottom:20px}
[data-platform="darwin"] .dsh-ag-heading{padding-top:calc(28px + var(--dsh-frame-top-clearance,0px))}
.dsh-ag-heading-titles{display:flex;flex-direction:column;gap:2px;min-width:0}
.dsh-ag-heading h1{margin:0;font-size:20px;line-height:28px;font-weight:500}
.dsh-ag-heading-sub{margin:0;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px}
.dsh-ag-creation-actions{display:flex;flex:none;align-items:center;gap:12px;white-space:nowrap}
.dsh-ag-page button.dsh-ag-header-action{height:32px;font-size:13px;line-height:20px;padding:0 12px;border-radius:var(--dsw-radius-md)}
.dsh-ag-create-group{display:inline-flex;align-items:stretch}
.dsh-ag-page button.dsh-ag-create-primary{border-top-right-radius:0;border-bottom-right-radius:0}
.dsh-ag-page button.dsh-ag-create-more{height:32px;width:32px;min-width:32px;padding:0;border-radius:0 var(--dsw-radius-md) var(--dsw-radius-md) 0;border-left:0.5px solid color-mix(in srgb,var(--dsw-alias-label-primary-foreground) 30%,transparent)}
.dsh-ag-create-menu [role="menuitem"]{gap:10px;padding:6px 12px}

.dsh-ag-filters{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin-bottom:14px}
.dsh-ag-filter-tabs{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
.dsh-ag-filter-tab{display:inline-flex;flex:none;align-items:center;height:28px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:14px;line-height:22px;white-space:nowrap;cursor:pointer}
@media (hover:hover){.dsh-ag-filter-tab:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-ag-filter-tab-active{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}

.dsh-ag-search-tools{--ag-search-h:36px;display:flex;align-items:center;gap:8px;margin-bottom:16px}
.dsh-ag-search-field{box-sizing:border-box;display:flex;flex:1;min-width:0;align-items:center;height:var(--ag-search-h);margin:0;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);color:var(--dsw-alias-label-tertiary);transition:border-color 0.15s}
@media (hover:hover){.dsh-ag-search-field:hover{border-color:var(--dsw-alias-border-l2)}}
.dsh-ag-search-field:focus-within{border-color:var(--dsw-alias-state-business-primary)}
.dsh-ag-search-field > :first-child{flex:1;min-width:0;height:100%;padding:0;border:0;border-radius:0;background:transparent}
.dsh-ag-search-field > :first-child:focus-within{border-color:transparent}
.dsh-ag-search-field > :first-child svg{width:14px;height:14px}
.dsh-ag-search-field input::placeholder{color:var(--dsw-alias-label-tertiary)}
.dsh-ag-search-field input:focus-visible{outline:none}
.dsh-ag-search-field input::-webkit-search-cancel-button{display:none}
.dsh-ag-page button.dsh-ag-search-clear{flex:none;width:28px;min-width:28px;height:28px;margin-right:-6px;padding:0;color:var(--dsw-alias-label-tertiary)}
.dsh-ag-page button.dsh-ag-search-clear svg{width:14px;height:14px}
.dsh-ag-page button.dsh-ag-catalog-more{flex:none;width:var(--ag-search-h);min-width:var(--ag-search-h);height:var(--ag-search-h);padding:0}
.dsh-ag-page button.dsh-ag-catalog-more[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover)}

.dsh-ag-notice{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:9px;margin:0 0 16px;padding:10px 14px;border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-sidebar-fill);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:20px}
.dsh-ag-notice-err{color:var(--dsw-alias-state-error-primary)}
.dsh-ag-notice p{flex:1;min-width:0;margin:0}

.dsh-ag-list{display:flex;flex-direction:column;flex:1 0 auto}
.dsh-ag-list-rows{display:flex;flex-direction:column;gap:2px;margin:0;padding:0;list-style:none}
.dsh-ag-row-item{position:relative;display:flex;align-items:stretch}
.dsh-ag-page button.dsh-ag-row{display:flex;align-items:flex-start;justify-content:flex-start;gap:12px;width:100%;height:auto;min-height:0;padding:10px 44px 10px 10px;border-radius:var(--dsw-radius-lg);text-align:left;white-space:normal;background:transparent}
@media (hover:hover){.dsh-ag-page .dsh-ag-row-item:hover button.dsh-ag-row,.dsh-ag-page button.dsh-ag-row:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-ag-page button.dsh-ag-row.dsh-ag-row-selected{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-ag-row-glyph{flex:none;width:16px;height:20px;margin-top:2px;color:var(--dsw-alias-label-tertiary)}
.dsh-ag-row-content{display:flex;flex:1;flex-direction:column;min-width:0}
.dsh-ag-row-title{overflow:hidden;font-size:14px;font-weight:500;line-height:23px;text-overflow:ellipsis;white-space:nowrap}
.dsh-ag-row-summary{display:block;margin-top:2px;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:21px;overflow-wrap:anywhere}
.dsh-ag-meta{color:inherit;font-size:13px;line-height:21px}
.dsh-ag-meta + .dsh-ag-meta::before{content:" · ";padding:0 2px}
.dsh-ag-page button.dsh-ag-row-quick{position:absolute;right:8px;top:50%;transform:translateY(-50%);width:28px;min-width:28px;height:28px;padding:0;color:var(--dsw-alias-label-tertiary);opacity:0;transition:opacity 0.12s}
.dsh-ag-row-item:hover button.dsh-ag-row-quick,.dsh-ag-row-item:focus-within button.dsh-ag-row-quick{opacity:1}
@media (hover:none){.dsh-ag-page button.dsh-ag-row-quick{opacity:1}}

.dsh-ag-empty{display:flex;align-items:center;flex-direction:column;padding:48px 20px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:14px}
.dsh-ag-empty-glyph{margin-bottom:12px;color:var(--dsw-alias-label-caption)}
.dsh-ag-empty h2{margin:0 0 8px;color:var(--dsw-alias-label-tertiary);font-size:14px;line-height:1.6;font-weight:400}
.dsh-ag-empty-action{margin-top:14px}

.dsh-ag-recs{container-type:inline-size;margin-top:8px}
.dsh-ag-recs-heading{margin:0 0 6px;padding:0 12px;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;font-weight:500}
.dsh-ag-rec-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 16px;margin:0;padding:0;list-style:none}
@container (max-width:600px){.dsh-ag-rec-grid{grid-template-columns:minmax(0,1fr)}}
.dsh-ag-page button.dsh-ag-rec{display:flex;align-items:flex-start;justify-content:flex-start;gap:14px;width:100%;height:auto;padding:12px;border-radius:var(--dsw-radius-lg);text-align:left;white-space:normal}
.dsh-ag-rec-tile{display:flex;flex:none;align-items:center;justify-content:center;width:40px;height:40px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-illustration-background,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-state-business-primary)}
.dsh-ag-rec-body{display:flex;flex-direction:column;flex:1;min-width:0}
.dsh-ag-rec-title{font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary)}
.dsh-ag-rec-desc{margin-top:2px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.dsh-ag-rec-meta{margin-top:6px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}

.dsh-ag-detail{--detail-gutter:24px;position:relative;display:flex;flex:0 0 47%;flex-direction:column;min-width:0;min-height:0;border-left:0.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-base)}
.dsh-ag-detail:focus-visible{outline:none}
.dsh-ag-detail-bar{display:flex;flex-shrink:0;align-items:center;justify-content:space-between;gap:20px;height:44px;min-height:44px;padding:0 var(--detail-gutter);border-bottom:0.5px solid var(--dsw-alias-border-l3)}
.dsh-ag-create-title{margin:0;font:inherit;font-weight:500}
.dsh-ag-detail-tabs{display:flex;flex:1 1 auto;align-self:flex-end;gap:28px;min-width:0;padding-bottom:1px;margin-bottom:-1px;overflow-x:auto;scrollbar-width:none}
.dsh-ag-detail-tabs::-webkit-scrollbar{display:none}
.dsh-ag-detail-tab{flex:none;position:relative;padding:0 0 13px;border:none;background:transparent;font-size:13px;line-height:16px;font-weight:500;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.dsh-ag-detail-tab::after{content:"";position:absolute;right:0;bottom:-1px;left:0;height:2px;border-radius:2px;background:transparent}
.dsh-ag-detail-tab[aria-selected="true"]{color:var(--dsw-alias-state-business-primary)}
.dsh-ag-detail-tab[aria-selected="true"]::after{background:var(--dsw-alias-state-business-primary)}
.dsh-ag-detail-actions{display:flex;flex:none;align-items:center;gap:4px;margin-right:-8px}
.dsh-ag-page button.dsh-ag-detail-icon-btn{flex:none;width:28px;min-width:28px;height:28px;padding:0;color:var(--dsw-alias-label-tertiary)}
.dsh-ag-detail-scroll{flex:1;min-height:0;overflow:auto;padding:24px var(--detail-gutter) 28px;scrollbar-gutter:stable;--dsh-scrollbar-width:9px;--dsh-scrollbar-thumb-border:2px}
.dsh-ag-detail-name{margin:0 0 4px;font-size:20px;line-height:28px;font-weight:500;overflow-wrap:anywhere}
.dsh-ag-detail-sub{margin:0 0 16px;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px}
.dsh-ag-detail-desc{margin:0 0 18px;color:var(--dsw-alias-label-secondary);font-size:13.5px;line-height:21px}
.dsh-ag-detail-cta{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:22px}

.dsh-ag-section{margin-top:22px}
.dsh-ag-section-title{margin:0 0 8px;font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-tertiary)}
.dsh-ag-rule-rows{display:flex;flex-direction:column;min-width:0;padding:0 12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg)}
.dsh-ag-rule-row,.dsh-ag-rule-menu{display:flex;width:100%;border-bottom:0.5px solid var(--dsw-alias-border-l3)}
.dsh-ag-rule-row{align-items:center;justify-content:space-between;gap:12px;min-height:46px}
.dsh-ag-rule-rows > :last-child{border-bottom:0}
.dsh-ag-rule-label{flex:none;color:var(--dsw-alias-label-primary);font-size:13.5px;line-height:1.5}
.dsh-ag-rule-label-sub{display:block;color:var(--dsw-alias-label-tertiary);font-size:11.5px;line-height:16px}
.dsh-ag-rule-val{flex:0 1 auto;min-width:0;text-align:right;color:var(--dsw-alias-label-secondary);font-size:13.5px;line-height:1.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ag-rule-value{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:46px;padding:0;margin:0;border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13.5px;line-height:1.5;text-align:left;cursor:pointer}
.dsh-ag-rule-value:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}
.dsh-ag-rule-face{display:inline-flex;flex:0 1 auto;align-items:center;gap:6px;min-width:0;min-height:30px;padding:0 8px;margin-right:-4px;border-radius:var(--dsw-radius-md);transition:background 0.15s}
@media (hover:hover){.dsh-ag-rule-value:not(:disabled):hover .dsh-ag-rule-face{background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-ag-rule-value[aria-expanded="true"] .dsh-ag-rule-face{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-ag-rule-face > svg{flex:none;color:var(--dsw-alias-label-tertiary)}
.dsh-ag-rule-current{flex:0 1 auto;min-width:0;overflow:hidden;text-align:right;text-overflow:ellipsis;white-space:nowrap}
.dsh-ag-rule-input{box-sizing:border-box;flex:0 1 200px;min-width:0;height:30px;padding:0 8px;margin-right:-4px;border:0.5px solid transparent;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13.5px;text-align:right;outline:none;transition:background 0.15s,border-color 0.15s}
@media (hover:hover){.dsh-ag-rule-input:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-ag-rule-input:focus{background:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-state-business-primary)}
.dsh-ag-select-list{min-width:220px;max-width:min(360px,calc(100vw - 32px))}
.dsh-ag-select-list [role="menuitem"]{padding:6px 10px;gap:8px}
.dsh-ag-opt-item{display:flex;flex-direction:column;gap:1px;min-width:0;white-space:normal}
.dsh-ag-opt-title{font-size:13.5px;line-height:20px;color:var(--dsw-alias-label-primary)}
.dsh-ag-opt-desc{font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary)}
.dsh-ag-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}

.dsh-ag-sub-rows{display:flex;flex-direction:column;gap:2px;margin:0 -8px}
.dsh-ag-page button.dsh-ag-sub-row{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;height:auto;padding:7px 8px;border-radius:var(--dsw-radius-md);text-align:left;font-size:13px;line-height:20px}
.dsh-ag-sub-row-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}
.dsh-ag-sub-row-meta{flex:none;color:var(--dsw-alias-label-tertiary);font-size:12px}

.dsh-ag-editor{display:grid;gap:18px;min-width:0}
.dsh-ag-field{display:grid;gap:6px;font-size:13.5px;min-width:0}
.dsh-ag-field > label{margin:0;font-weight:500;font-size:13px;color:var(--dsw-alias-label-secondary)}
.dsh-ag-field-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.dsh-ag-field-row{display:grid;grid-template-columns:1fr 1fr;gap:12px;align-items:end}
@media (max-width:520px){.dsh-ag-field-row{grid-template-columns:1fr}}
.dsh-ag-instruction{box-sizing:border-box;display:block;width:100%;min-height:96px;margin:0;padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);outline:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13.5px;line-height:21px;resize:vertical;transition:border-color 0.15s}
@media (hover:hover){.dsh-ag-instruction:hover{border-color:var(--dsw-alias-border-l2)}}
.dsh-ag-instruction:focus{border-color:var(--dsw-alias-state-business-primary)}
.dsh-ag-instruction::placeholder{color:var(--dsw-alias-label-tertiary)}
.dsh-ag-instruction-preview{margin:0;padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-sidebar-fill);color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;white-space:pre-wrap;max-height:180px;overflow:auto}
.dsh-ag-save-footer{display:flex;flex-wrap:wrap;flex-shrink:0;align-items:center;justify-content:flex-end;gap:8px;padding:16px var(--detail-gutter);border-top:0.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-base)}
.dsh-ag-save-footer > button{height:32px;font-size:13px}
.dsh-ag-save-err{flex:1;min-width:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}

.dsh-ag-log-toolbar{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}
.dsh-ag-logbox{margin:0;padding:12px 14px;border-radius:var(--dsw-radius-lg);border:0.5px solid var(--dsw-alias-border-l3);background:var(--dsw-specific-sidebar-fill);color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:18px;max-height:52vh;overflow:auto;white-space:pre-wrap;word-break:break-word}

[role="dialog"].dsh-ag-modal-dialog{width:min(540px,100%);max-height:100%}
.dsh-ag-modal-content{min-height:0;overflow-y:auto;overscroll-behavior:contain;--dsh-scrollbar-width:9px;--dsh-scrollbar-thumb-border:2px}
.dsh-ag-modal-form{display:grid;gap:16px}
.dsh-ag-modal-actions{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px;width:100%}
.dsh-ag-modal-actions-between{justify-content:space-between}
.dsh-ag-modal-actions button.dsh-ag-delete-btn{color:var(--dsw-alias-state-error-primary);--dsh-button-outline-color:var(--dsw-alias-state-error-primary)}
.dsh-ag-check-row{display:flex;align-items:flex-start;gap:10px;cursor:pointer;font-size:13.5px;line-height:20px}
.dsh-ag-check-row input{margin-top:3px}
.dsh-ag-roster-box{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:var(--dsw-radius-lg);border:0.5px solid var(--dsw-alias-border-l3)}
.dsh-ag-day-pills{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px;padding:4px 0}
.dsh-ag-day-pills button{min-width:38px;padding:0 8px}

/* Modal Segmented Tabs & Status Banner */
.dsh-os-modal-tabs{display:flex;align-items:center;gap:18px;border-bottom:0.5px solid var(--dsw-alias-border-l3);margin-bottom:4px}
.dsh-os-modal-tab{position:relative;padding:0 0 10px;border:none;background:transparent;font:inherit;font-size:13px;font-weight:500;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.dsh-os-modal-tab[aria-selected="true"]{color:var(--dsw-alias-state-business-primary)}
.dsh-os-modal-tab[aria-selected="true"]::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;border-radius:2px;background:var(--dsw-alias-state-business-primary)}
.dsh-os-status-card{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding:10px 12px;border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-sidebar-fill);border:0.5px solid var(--dsw-alias-border-l3)}
.dsh-os-status-main{display:flex;align-items:center;gap:8px;min-width:0}
.dsh-os-status-actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.dsh-os-warn{color:var(--dsw-alias-state-error-primary)}

/* Native Composer Permission Pill (matches PermissionSelect.module.css) */
.dsh-os-perm-btn{display:inline-flex;align-items:center;gap:5px;min-width:0;max-width:230px;height:28px;padding:0 5px 0 10px;border:none;border-radius:var(--dsw-radius-sm);outline:none;background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:13px;line-height:20px;font-weight:500;cursor:pointer}
@media (hover:hover){.dsh-os-perm-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-os-perm-btn:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
.dsh-os-perm-btn:disabled{color:var(--dsw-alias-label-dimmed,var(--dsw-alias-label-tertiary));cursor:default}
.dsh-os-perm-icon{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto}
.dsh-os-perm-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-os-perm-chev{display:inline-flex;flex:0 0 auto;color:var(--dsw-alias-label-caption);transition:transform 120ms ease}
.dsh-os-perm-chev-open{transform:rotate(180deg)}
@container (max-width:460px){.dsh-os-perm-icon ~ .dsh-os-perm-label{display:none}}

/* Native New Session Hero Chip (matches EnvironmentOption.module.css) */
.dsh-os-hero-chip{display:inline-flex;align-items:center;gap:5px;max-width:240px;height:28px;padding:0 5px 0 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:13px;font-weight:500;line-height:20px;white-space:nowrap;cursor:pointer}
@media (hover:hover){.dsh-os-hero-chip:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-os-hero-chip:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dsh-os-hero-text{min-width:0;overflow:hidden;text-overflow:ellipsis}
.dsh-os-hero-sub{color:var(--dsw-alias-label-tertiary);font-weight:400}

/* Session Panel Environment Row */
.dsh-ag-env-row{cursor:pointer}
.dsh-ag-env-place{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;white-space:nowrap}
.dsh-ag-env-name{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:500}
.dsh-ag-env-detail{flex:1 1 0;min-width:3em;overflow:hidden;color:var(--dsw-alias-label-tertiary);text-overflow:ellipsis;font-size:12px}
.dsh-ag-row-lead{display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary)}
.dsh-ag-row-hover{font-size:12px;color:var(--dsw-alias-label-tertiary);display:flex;align-items:center;gap:6px;padding:2px 0}

.dsh-ag-mcp-empty{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 12px;border-radius:var(--dsw-radius-lg);border:0.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary);font-size:12.5px;line-height:19px}
.dsh-ag-mcp-empty span{flex:1;min-width:180px}
.dsh-ag-mcp-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dsh-ag-mcp-srv{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%}
.dsh-ag-mcp-meta{color:var(--dsw-alias-label-tertiary);font-size:12px;white-space:nowrap}

/* Keep Automation tasks directly beneath Agents in the left sidebar panel list */
nav:has(button[aria-label="Agents"]) > *:has(button[aria-label="Agents"]){order:-20}
nav:has(button[aria-label="Agents"]) > *:has(button[aria-label="Automation tasks"]),
nav:has(button[aria-label="Agents"]) > *:has(button[aria-label="定时任务"]){order:-19}
nav:has(button[aria-label="Agents"]) > *:has(button[aria-haspopup="menu"]){order:100}

@media (max-width:1100px){.dsh-ag-detail{--detail-gutter:20px}}
@media (max-width:760px){.dsh-ag-has-details .dsh-ag-list-pane{display:none}.dsh-ag-detail{flex-basis:100%;border-left:0}.dsh-ag-detail-scroll{padding-top:20px}}
`;

function ensureStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = STYLE_ID;
  el.textContent = CSS;
  (document.head ?? document.documentElement).appendChild(el);
}

function SandboxCubeIcon(props: { size?: number; className?: string }) {
  const size = typeof props?.size === "number" ? props.size : 16;
  return h(
    "svg",
    {
      viewBox: "0 0 16 16",
      width: size,
      height: size,
      className: props.className,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.35,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
      focusable: "false",
    } as React.SVGProps<SVGSVGElement>,
    h("path", { d: "M8 1.8 13.4 4.9v6.2L8 14.2 2.6 11.1V4.9L8 1.8Z" }),
    h("path", { d: "M8 8 13.4 4.9" }),
    h("path", { d: "M8 8 2.6 4.9" }),
    h("path", { d: "M8 8v6.2" })
  );
}

// --- Shared Reactive State Cache & Global Overlay Bus ---

let cachedSnapshot: AgentsStateSnapshot | null = null;
let cacheFetchedAt = 0;
let cacheInFlight: Promise<void> | null = null;
const cacheListeners = new Set<() => void>();

type GlobalOverlayState =
  | null
  | {
      type: "workspace-sandbox";
      workspacePath?: string;
      workspaceId?: string;
      title?: string;
      initialTab?: "settings" | "logs";
    }
  | {
      type: "team";
      workspacePath?: string;
      workspaceId?: string;
      workspaceTitle?: string;
    };

let activeGlobalOverlay: GlobalOverlayState = null;

function notifyCache(): void {
  for (const fn of cacheListeners) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
}

function updateCacheFromSnapshot(snap: AgentsStateSnapshot | undefined | null): void {
  if (!snap) return;
  cachedSnapshot = snap;
  cacheFetchedAt = Date.now();
  notifyCache();
}

function ensureCacheFresh(force = false): void {
  if (cacheInFlight) return;
  if (!force && cacheFetchedAt > 0 && Date.now() - cacheFetchedAt < 10_000) return;
  cacheInFlight = callApi<AgentsStateSnapshot>("/state")
    .then((snap) => updateCacheFromSnapshot(snap))
    .catch(() => {})
    .finally(() => {
      cacheInFlight = null;
    });
}

function openGlobalOverlay(next: GlobalOverlayState): void {
  activeGlobalOverlay = next;
  if (next) ensureCacheFresh(true);
  notifyCache();
}

function useOpenShellState(active = true): {
  snapshot: AgentsStateSnapshot | null;
  overlay: GlobalOverlayState;
} {
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    if (!active) return;
    const onUpdate = () => setTick((n) => n + 1);
    cacheListeners.add(onUpdate);
    ensureCacheFresh();
    return () => {
      cacheListeners.delete(onUpdate);
    };
  }, [active]);
  return { snapshot: cachedSnapshot, overlay: activeGlobalOverlay };
}

function agentIdFromPreset(presetId: unknown): string | undefined {
  if (typeof presetId !== "string" || !presetId.startsWith(PRESET_PREFIX)) return undefined;
  const slug = presetId.slice(PRESET_PREFIX.length).trim();
  return slug || undefined;
}

/** Short status for places that show it only when it is not the normal running state. */
function statusNote(status: SandboxRuntimeStatus | undefined): string {
  switch (status) {
    case "ready":
    case "not-created":
    case undefined:
      return "";
    case "sleeping":
      return "Sleeping";
    case "stopped":
      return "Stopped";
    case "creating":
      return "Starting";
    default:
      return "Needs attention";
  }
}

/** Sync state in plain words; empty when files are in step. */
function syncNote(ws: Pick<WorkspaceSandboxView, "syncStatus">): string {
  if (ws.syncStatus === "syncing") return "Syncing files";
  if (ws.syncStatus === "error") return "File sync failed";
  return "";
}

/** Label for a model choice; `null` means the DSH default model. */
function modelLabel(
  choice: { provider: string; model: string } | null | undefined,
  models: readonly ModelOption[] | undefined,
  defaultModel: ModelOption | undefined
): string {
  if (!choice) return defaultModel ? `Default (${defaultModel.name})` : "Default model";
  const hit = models?.find((m) => m.provider === choice.provider && m.model === choice.model);
  return hit ? hit.name : `${choice.model} (not available)`;
}

/** Model name for use inside a sentence, such as "on the default model (Qwen4 35B A3B)". */
function modelPhrase(
  choice: { provider: string; model: string } | null | undefined,
  models: readonly ModelOption[] | undefined,
  defaultModel: ModelOption | undefined
): string {
  if (!choice) return defaultModel ? `the default model (${defaultModel.name})` : "the default model";
  return modelLabel(choice, models, defaultModel);
}

function statusText(status: SandboxRuntimeStatus | undefined): string {
  switch (status) {
    case "ready":
      return "Running";
    case "sleeping":
      return "Sleeping";
    case "stopped":
      return "Stopped";
    case "creating":
      return "Starting…";
    case "not-created":
    case undefined:
      return "Starts with the first message";
    default:
      return "Needs attention";
  }
}

function networkShortLabel(
  ws: Pick<WorkspaceSandboxView, "networkPreset" | "networkAccess" | "customDomains">
): string {
  if (ws.networkPreset === "offline") return "Offline";
  const suffix = ws.networkAccess === "read-only" ? " · Read-only" : "";
  if (ws.networkPreset === "dev") return `Dev packages${suffix}`;
  if (ws.networkPreset === "research") return `Dev + Research${suffix}`;
  return `Custom (${ws.customDomains.length})${suffix}`;
}

function formatShortDate(iso: string | undefined): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

function formatShortTime(iso: string | undefined): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

function basenameOfPath(p: string): string {
  const trimmed = p.replace(/[/\\]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return idx >= 0 ? trimmed.slice(idx + 1) || trimmed : trimmed;
}

/**
 * Resolve the active Workspace Sandbox view for any DSH session-scoped slot
 * using DSH's standard hooks (`useProjection`, `useSessions`, `useWorkspaces`) + our host snapshot.
 */
function useSessionWorkspaceContext(slotProps: {
  sessionId?: string;
  useProjection?: (key: string) => any;
  useSessions?: (sel: (s: any) => any) => any;
  useWorkspaces?: (sel: (s: any) => any) => any;
}): {
  presetId: string | undefined;
  isCreatorMode: boolean;
  workspace: WorkspaceSandboxView | undefined;
  persona: AgentPersonaView | undefined;
  effectiveAutoApprove: boolean;
  snapshot: AgentsStateSnapshot | null;
} {
  const { snapshot } = useOpenShellState(true);

  const workingDir =
    typeof slotProps.useProjection === "function"
      ? slotProps.useProjection("workingDirectory")
      : undefined;
  const envProj =
    typeof slotProps.useProjection === "function"
      ? slotProps.useProjection("workingDirectoryEnvironment")
      : undefined;
  const presetId =
    typeof slotProps.useProjection === "function"
      ? slotProps.useProjection("agentPreset")
      : undefined;

  const sessionCwd =
    typeof slotProps.useSessions === "function" && slotProps.sessionId
      ? slotProps.useSessions((s: any) => s?.byId?.[slotProps.sessionId!]?.cwd)
      : undefined;
  const wsFromUi =
    typeof slotProps.useWorkspaces === "function" && slotProps.sessionId
      ? slotProps.useWorkspaces((s: any) =>
          Array.isArray(s?.items)
            ? s.items.find(
                (item: any) =>
                  Array.isArray(item?.sessionIds) && item.sessionIds.includes(slotProps.sessionId)
              )
            : undefined
        )
      : undefined;

  const mapped: SessionRuntimeIdentity | undefined =
    slotProps.sessionId && snapshot?.sessionMap ? snapshot.sessionMap[slotProps.sessionId] : undefined;

  const envHost = typeof envProj?.id === "string" && envProj.id ? envProj.id : undefined;
  const targetPath: string | undefined =
    (typeof workingDir === "string" && workingDir) ||
    (typeof wsFromUi?.path === "string" && wsFromUi.path) ||
    (typeof sessionCwd === "string" && sessionCwd) ||
    mapped?.workspacePath ||
    snapshot?.defaultWorkspace;
  const targetWsId: string | undefined = wsFromUi?.id || mapped?.workspaceId;

  const workspaces = snapshot?.workspaces ?? [];
  let matchedWs =
    (envHost ? workspaces.find((w) => w.sandboxName === envHost) : undefined) ??
    (targetWsId ? workspaces.find((w) => w.workspaceId === targetWsId) : undefined) ??
    (targetPath ? workspaces.find((w) => w.workspacePath === targetPath) : undefined);

  if (!matchedWs && targetPath) {
    const title = wsFromUi?.title || mapped?.workspaceTitle || basenameOfPath(targetPath);
    const slug =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 11) || "ws";
    matchedWs = {
      key: "pending",
      workspacePath: targetPath,
      workspaceId: targetWsId,
      title,
      sandboxName: envHost || mapped?.sandboxName || `os-${slug}`,
      networkPreset: mapped?.networkPreset || "dev",
      networkAccess: mapped?.networkAccess || "full",
      customDomains: [],
      providers: [],
      autoApprove: mapped?.autoApprove ?? true,
      mcpAccess: "all",
      mcpServers: [],
      mcpApproval: "ask",
      createdAt: "",
      updatedAt: "",
      status: envHost ? "ready" : "not-created",
      syncStatus: "idle",
      activeSessions: 1,
    };
  }

  const personaSlug = agentIdFromPreset(presetId) || mapped?.agentId;
  const persona = personaSlug
    ? (snapshot?.personas ?? []).find((p) => p.id === personaSlug)
    : undefined;

  const effectiveAutoApprove =
    persona && persona.autoApprove !== "inherit"
      ? Boolean(persona.autoApprove)
      : matchedWs?.autoApprove ?? true;

  return {
    presetId: typeof presetId === "string" ? presetId : undefined,
    isCreatorMode: presetId === "cordis",
    workspace: matchedWs,
    persona,
    effectiveAutoApprove,
    snapshot,
  };
}

// --- Select Menu Helpers ---

interface SelectOption {
  value: string;
  label: string;
  description?: string;
}

function renderSelectMenuItems(options: readonly SelectOption[]) {
  return options.map((opt) => ({
    id: opt.value,
    label: opt.description
      ? h(
          "span",
          { className: "dsh-ag-opt-item" },
          h("span", { className: "dsh-ag-opt-title" }, opt.label),
          h("span", { className: "dsh-ag-opt-desc" }, opt.description)
        )
      : opt.label,
  }));
}

function RuleSelectRow(props: {
  label: string;
  sublabel?: string;
  value: string;
  options: readonly SelectOption[];
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const current = props.options.find((o) => o.value === props.value)?.label ?? props.value;
  const items = React.useMemo(() => renderSelectMenuItems(props.options), [props.options]);

  return h(Menu, {
    className: "dsh-ag-rule-menu",
    listClassName: "dsh-ag-select-list",
    open: open && !props.disabled,
    onClose: () => setOpen(false),
    align: "end",
    portal: true,
    autoFocus: true,
    selectedId: props.value,
    items,
    onSelect: (id: string) => {
      setOpen(false);
      props.onChange(id);
    },
    anchor: h(
      "button",
      {
        type: "button",
        className: "dsh-ag-rule-value",
        disabled: props.disabled,
        "aria-haspopup": "menu",
        "aria-expanded": open && !props.disabled,
        onClick: () => setOpen((v) => !v),
      },
      h(
        "span",
        { className: "dsh-ag-rule-label" },
        props.label,
        props.sublabel ? h("span", { className: "dsh-ag-rule-label-sub" }, props.sublabel) : null
      ),
      h(
        "span",
        { className: "dsh-ag-rule-face" },
        h("span", { className: "dsh-ag-rule-current" }, current),
        h(IconChevronDownOutlineRegular, { size: 14 })
      )
    ),
  });
}

const NETWORK_PRESET_OPTIONS: readonly SelectOption[] = [
  {
    value: "offline",
    label: "Offline",
    description: "Blocks all outbound network connections from /workspace",
  },
  {
    value: "dev",
    label: "Dev packages",
    description: "GitHub, npm, PyPI, and Go proxy",
  },
  {
    value: "research",
    label: "Dev + Research",
    description: "Dev packages plus arXiv, Wikipedia, Hugging Face, and docs",
  },
  {
    value: "custom",
    label: "Custom allowlist",
    description: "Restrict outbound traffic to your listed domains",
  },
];

const NETWORK_ACCESS_OPTIONS: readonly SelectOption[] = [
  { value: "full", label: "Full HTTPS", description: "All HTTP methods to allowed domains" },
  {
    value: "read-only",
    label: "Read-only (GET/HEAD)",
    description: "Blocks POST, PUT, PATCH, and DELETE requests",
  },
];

const WS_MCP_ACCESS_OPTIONS: readonly SelectOption[] = [
  {
    value: "all",
    label: "All enabled servers",
    description: "Delegate all host MCP servers configured in Plugins → Connectors",
  },
  {
    value: "selected",
    label: "Selected servers",
    description: "Only the host MCP servers checked below",
  },
  { value: "none", label: "None", description: "Disable external host MCP tools in this workspace" },
];

const WS_MCP_APPROVAL_OPTIONS: readonly SelectOption[] = [
  {
    value: "ask",
    label: "Ask before each call",
    description: "Confirm external MCP calls even when workspace edits auto-approve",
  },
  {
    value: "auto",
    label: "Auto-approve",
    description: "Run delegated host MCP calls without prompting",
  },
];

const PERSONA_AUTO_APPROVE_OPTIONS: readonly SelectOption[] = [
  {
    value: "inherit",
    label: "Inherit from workspace",
    description: "Use the workspace setting",
  },
  {
    value: "true",
    label: "Auto-approve edits",
    description: "Run workspace tools without confirmation prompts",
  },
  {
    value: "false",
    label: "Ask before edits",
    description: "Always confirm bash, write, and edit actions for this persona",
  },
];

const PERSONA_MCP_ACCESS_OPTIONS: readonly SelectOption[] = [
  {
    value: "inherit",
    label: "Inherit from workspace",
    description: "Use the workspace setting",
  },
  { value: "all", label: "All enabled servers", description: "Every enabled host MCP server" },
  { value: "selected", label: "Selected servers", description: "Restrict this persona to checked servers" },
  { value: "none", label: "None", description: "Block all external MCP tools for this persona" },
];

const PERSONA_MCP_APPROVAL_OPTIONS: readonly SelectOption[] = [
  { value: "inherit", label: "Inherit from workspace" },
  { value: "ask", label: "Ask before each call" },
  { value: "auto", label: "Auto-approve" },
];

const CADENCE_OPTIONS: readonly SelectOption[] = [
  { value: "every", label: "Every N minutes" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "cron", label: "Cron expression" },
];

const SCHEDULE_MODE_OPTIONS: readonly SelectOption[] = [
  {
    value: "persistent",
    label: "Same session each run",
    description: "Keeps one session, so each run remembers earlier runs",
  },
  {
    value: "fresh",
    label: "New session each run",
    description: "Starts each run with an empty context",
  },
];

const STARTER_PERSONAS: readonly {
  key: string;
  title: string;
  description: string;
  meta: string;
  draft: Partial<CreatePersonaInput>;
}[] = [
  {
    key: "research-coder",
    title: "Research Coder",
    description:
      "Methodical full-stack builder that investigates docs, writes reproducible tests, and verifies builds before reporting back.",
    meta: "Uses the workspace settings",
    draft: {
      name: "Research Coder",
      description:
        "Full-stack engineering and technical research persona focused on reproducible builds and verified changes.",
      instructions:
        "Work methodically inside the active workspace. Inspect existing patterns first, write clean modular code, run tests and typechecks to verify every change, and summarize key findings concisely.",
      autoApprove: "inherit",
      mcpAccess: "inherit",
    },
  },
  {
    key: "security-reviewer",
    title: "Code & Security Reviewer",
    description:
      "Read-focused auditor that reviews diffs, threat boundaries, edge cases, and concurrency hazards without making unrequested edits.",
    meta: "Asks before edits",
    draft: {
      name: "Code & Security Reviewer",
      description:
        "Independent code and security reviewer for parallel verification and architecture audits.",
      instructions:
        "Review code and diffs critically for correctness, security boundaries, race conditions, and missing edge-case tests. Do not modify files unless explicitly asked; cite exact file paths and line numbers.",
      autoApprove: false,
      mcpAccess: "inherit",
    },
  },
];

function personaMcpSummary(p: Pick<AgentPersona, "mcpAccess" | "mcpServers" | "mcpApproval">): string {
  if (p.mcpAccess === "inherit") return "Inherit from workspace";
  if (p.mcpAccess === "none") return "None";
  const appr =
    p.mcpApproval === "inherit"
      ? "Workspace approval"
      : p.mcpApproval === "auto"
        ? "Auto-approve"
        : "Ask";
  if (p.mcpAccess === "all") return `All servers · ${appr}`;
  if (p.mcpServers.length === 0) return "None selected";
  const names =
    p.mcpServers.length <= 2 ? p.mcpServers.join(", ") : `${p.mcpServers.length} servers`;
  return `${names} · ${appr}`;
}

function personaApprovalSummary(val: PersonaAutoApproveMode): string {
  if (val === "inherit") return "Inherit from workspace";
  return val ? "Auto-approve edits" : "Ask before edits";
}

// --- 1. Native Composer Permission Control (`conversation.input.permission`) ---

function OpenShellComposerPermission(props: {
  sessionId?: string;
  locked?: boolean;
  useProjection?: (key: string) => any;
  useSessions?: (sel: (s: any) => any) => any;
  useWorkspaces?: (sel: (s: any) => any) => any;
}) {
  ensureStyles();
  const ctx = useSessionWorkspaceContext(props);
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  if (ctx.isCreatorMode) {
    return h(
      Tooltip,
      {
        label: "Creator mode runs on the host to author DSH plugins.",
        side: "top",
        portal: true,
      },
      h(
        "button",
        {
          type: "button",
          className: "dsh-os-perm-btn",
          disabled: true,
        },
        h("span", { className: "dsh-os-perm-icon" }, h(IconSparkleRegular, { size: 15 })),
        h("span", { className: "dsh-os-perm-label" }, "Host (Creator)")
      )
    );
  }

  const ws = ctx.workspace;
  if (!ws) return null;

  const updateWorkspaceQuick = async (patch: Partial<UpdateWorkspaceSandboxInput>) => {
    setOpen(false);
    setBusy(true);
    try {
      const res = await callApi<{ state: AgentsStateSnapshot }>("/workspace/update", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({
          workspacePath: ws.workspacePath,
          workspaceId: ws.workspaceId,
          title: ws.title,
          ...patch,
        }),
      });
      updateCacheFromSnapshot(res.state);
    } catch {
      /* errors surface in modal if needed */
    } finally {
      setBusy(false);
    }
  };

  const triggerSyncNow = async () => {
    setOpen(false);
    setBusy(true);
    try {
      const res = await callApi<{ state: AgentsStateSnapshot }>("/workspace/lifecycle", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({
          workspacePath: ws.workspacePath,
          workspaceId: ws.workspaceId,
          action: "sync",
        }),
      });
      updateCacheFromSnapshot(res.state);
    } catch {
      /* ignore */
    } finally {
      setBusy(false);
    }
  };

  const personaOverridesApproval = ctx.persona && ctx.persona.autoApprove !== "inherit";
  const label = `${ctx.effectiveAutoApprove ? "Auto-approve" : "Ask before edits"} · ${
    ws.networkPreset === "offline"
      ? "Offline"
      : ws.networkPreset === "research"
        ? "Research"
        : ws.networkPreset === "custom"
          ? "Custom net"
          : "Dev"
  }`;

  const tip = [
    `Sandbox ${ws.sandboxName}: ${statusText(ws.status)}`,
    `Network: ${networkShortLabel(ws)}`,
    `Edits: ${ctx.effectiveAutoApprove ? "Auto-approve" : "Ask before edits"}${
      personaOverridesApproval ? ` (set by ${ctx.persona!.name})` : ""
    }`,
    ws.syncStatus === "error" && ws.syncError ? `File sync failed: ${ws.syncError}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return h(
    Menu,
    {
      open: open && !props.locked,
      onClose: () => setOpen(false),
      side: "top",
      align: "start",
      portal: true,
      anchor: h(
        "button",
        {
          type: "button",
          className: "dsh-os-perm-btn",
          title: tip,
          "aria-label": `Sandbox: ${label}`,
          "aria-haspopup": "menu",
          "aria-expanded": open && !props.locked,
          disabled: props.locked || busy,
          onClick: () => setOpen((v) => !v),
        },
        h(
          "span",
          { className: "dsh-os-perm-icon", "aria-hidden": "true" },
          h(SandboxCubeIcon, { size: 15 })
        ),
        h("span", { className: "dsh-os-perm-label" }, busy ? "Updating…" : label),
        h(
          "span",
          { className: `dsh-os-perm-chev${open ? " dsh-os-perm-chev-open" : ""}`, "aria-hidden": "true" },
          h(IconChevronDownOutlineRegular, { size: 13 })
        )
      ),
    },
    h(
      MenuItemButton,
      {
        current: ws.autoApprove && !personaOverridesApproval,
        disabled: Boolean(personaOverridesApproval),
        disabledReason: personaOverridesApproval
          ? `Overridden by persona "${ctx.persona!.name}"`
          : undefined,
        onSelect: () => void updateWorkspaceQuick({ autoApprove: true }),
      },
      "Auto-approve workspace edits"
    ),
    h(
      MenuItemButton,
      {
        current: !ws.autoApprove && !personaOverridesApproval,
        disabled: Boolean(personaOverridesApproval),
        disabledReason: personaOverridesApproval
          ? `Overridden by persona "${ctx.persona!.name}"`
          : undefined,
        onSelect: () => void updateWorkspaceQuick({ autoApprove: false }),
      },
      "Ask before workspace edits"
    ),
    h(
      MenuItemButton,
      {
        separatorBefore: true,
        current: ws.networkPreset === "offline",
        onSelect: () => void updateWorkspaceQuick({ networkPreset: "offline" }),
      },
      "Network: Offline"
    ),
    h(
      MenuItemButton,
      {
        current: ws.networkPreset === "dev",
        onSelect: () => void updateWorkspaceQuick({ networkPreset: "dev" }),
      },
      "Network: Dev packages"
    ),
    h(
      MenuItemButton,
      {
        current: ws.networkPreset === "research",
        onSelect: () => void updateWorkspaceQuick({ networkPreset: "research" }),
      },
      "Network: Dev + Research"
    ),
    h(
      MenuItemButton,
      {
        separatorBefore: true,
        icon: h(IconRefreshOutlineRegular, { size: 14 }),
        onSelect: () => void triggerSyncNow(),
      },
      "Sync workspace files now"
    ),
    h(
      MenuItemButton,
      {
        icon: h(SandboxCubeIcon, { size: 14 }),
        onSelect: () => {
          setOpen(false);
          openGlobalOverlay({
            type: "workspace-sandbox",
            workspacePath: ws.workspacePath,
            workspaceId: ws.workspaceId,
            title: ws.title,
          });
        },
      },
      "Sandbox settings…"
    )
  );
}

// --- 2. New Session Hero Option (`conversation.hero.options`) ---

function OpenShellHeroChip(props: {
  sessionId?: string;
  useProjection?: (key: string) => any;
  useSessions?: (sel: (s: any) => any) => any;
  useWorkspaces?: (sel: (s: any) => any) => any;
}) {
  ensureStyles();
  const ctx = useSessionWorkspaceContext(props);
  if (ctx.isCreatorMode || !ctx.workspace) return null;
  const ws = ctx.workspace;

  const tip = [
    `Sandbox ${ws.sandboxName}: ${statusText(ws.status)}`,
    `Network: ${networkShortLabel(ws)}`,
    "Click to change sandbox settings.",
  ].join("\n");
  const note = syncNote(ws) || statusNote(ws.status);

  return h(
    Tooltip,
    { label: tip, side: "bottom", portal: true },
    h(
      "button",
      {
        type: "button",
        className: "dsh-os-hero-chip",
        "aria-label": tip,
        onClick: () =>
          openGlobalOverlay({
            type: "workspace-sandbox",
            workspacePath: ws.workspacePath,
            workspaceId: ws.workspaceId,
            title: ws.title,
          }),
      },
      h(SandboxCubeIcon, { size: 14 }),
      h(
        "span",
        { className: "dsh-os-hero-text" },
        "Sandbox",
        h("span", { className: "dsh-os-hero-sub" }, ` · ${networkShortLabel(ws)}`),
        note
          ? h(
              "span",
              { className: `dsh-os-hero-sub${ws.syncStatus === "error" ? " dsh-os-warn" : ""}` },
              ` · ${note}`
            )
          : null
      )
    )
  );
}

// --- 3. Right-Sidebar Session Panel Environment Row (`conversation.session.panel.environment.row`) ---

function SandboxEnvironmentRow(props: {
  sessionId?: string;
  useProjection?: (key: string) => any;
  useSessions?: (sel: (s: any) => any) => any;
  useWorkspaces?: (sel: (s: any) => any) => any;
}) {
  ensureStyles();
  const ctx = useSessionWorkspaceContext(props);
  if (ctx.isCreatorMode || !ctx.workspace) return null;
  const ws = ctx.workspace;

  const statusWord = statusNote(ws.status);
  const syncWord = syncNote(ws);

  const tipLines = [
    `Sandbox ${ws.sandboxName}: ${statusText(ws.status)}`,
    `Network: ${networkShortLabel(ws)}`,
    ws.syncStatus === "error" && ws.syncError
      ? `File sync failed: ${ws.syncError}`
      : ws.lastSyncedAt
        ? `Files last synced ${formatShortTime(ws.lastSyncedAt)}`
        : "",
    "Click to change sandbox settings.",
  ].filter(Boolean);

  return h(
    "div",
    {
      "data-session-panel-row": "",
      "data-session-panel-environment": "",
      className: "dsh-ag-env-row",
      role: "button",
      tabIndex: 0,
      title: tipLines.join("\n"),
      onClick: () =>
        openGlobalOverlay({
          type: "workspace-sandbox",
          workspacePath: ws.workspacePath,
          workspaceId: ws.workspaceId,
          title: ws.title,
        }),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openGlobalOverlay({
            type: "workspace-sandbox",
            workspacePath: ws.workspacePath,
            workspaceId: ws.workspaceId,
            title: ws.title,
          });
        }
      },
    } as any,
    h(
      "span",
      { "data-row-part": "body" },
      h("span", { "data-row-part": "icon", "aria-hidden": "true" }, h(SandboxCubeIcon, { size: 16 })),
      h(
        "span",
        { "data-row-part": "lines" },
        h(
          "span",
          { "data-row-part": "content" },
          h(
            "span",
            { className: "dsh-ag-env-place" },
            h("span", { className: "dsh-ag-env-name" }, statusWord ? `Sandbox · ${statusWord}` : "Sandbox")
          )
        ),
        h(
          "span",
          { "data-row-part": "detail" },
          networkShortLabel(ws),
          syncWord
            ? h("span", { className: ws.syncStatus === "error" ? "dsh-os-warn" : undefined }, ` · ${syncWord}`)
            : null
        )
      )
    )
  );
}

// --- 4. Left-Sidebar Session Row Badges ---

function SidebarSessionLeadingIcon(props: { sessionId?: string }) {
  ensureStyles();
  const { snapshot } = useOpenShellState(true);
  const info = props.sessionId ? snapshot?.sessionMap?.[props.sessionId] : undefined;
  if (!info || !info.agentName) return null;
  return h(
    "span",
    {
      className: "dsh-ag-row-lead",
      title: `Persona: ${info.agentName} · ${info.sandboxName}`,
      "aria-label": `Persona: ${info.agentName}`,
    },
    h(IconAgentPresetOutlineRegular, { size: 13 })
  );
}

function SidebarSessionHoverInfo(props: { sessionId?: string }) {
  ensureStyles();
  const { snapshot } = useOpenShellState(true);
  const info = props.sessionId ? snapshot?.sessionMap?.[props.sessionId] : undefined;
  if (!info || !info.agentName) return null;
  return h(
    "div",
    { className: "dsh-ag-row-hover" },
    h(IconAgentPresetOutlineRegular, { size: 12 }),
    h("span", null, info.agentName)
  );
}

// --- 5. Workspace Sandbox Settings Modal (Rendered in `shell.overlay`) ---

function WorkspaceSandboxModal(props: {
  workspacePath?: string;
  workspaceId?: string;
  title?: string;
  initialTab?: "settings" | "logs";
  snapshot: AgentsStateSnapshot | null;
  openPluginsPanel: () => void;
  onClose: () => void;
}) {
  const workspaces = props.snapshot?.workspaces ?? [];
  const matched =
    (props.workspaceId ? workspaces.find((w) => w.workspaceId === props.workspaceId) : undefined) ??
    (props.workspacePath
      ? workspaces.find((w) => w.workspacePath === props.workspacePath)
      : undefined) ??
    workspaces[0];

  const wsPath = matched?.workspacePath || props.workspacePath || props.snapshot?.defaultWorkspace || "";
  const wsId = matched?.workspaceId || props.workspaceId;
  const wsTitle = matched?.title || props.title || basenameOfPath(wsPath) || "Workspace";
  const sbName = matched?.sandboxName || "os-workspace";
  const status = matched?.status ?? "not-created";

  const [tab, setTab] = React.useState<"settings" | "logs">(props.initialTab ?? "settings");
  const [networkPreset, setNetworkPreset] = React.useState<NetworkPreset>(
    matched?.networkPreset ?? "dev"
  );
  const [networkAccess, setNetworkAccess] = React.useState<NetworkAccessMode>(
    matched?.networkAccess ?? "full"
  );
  const [domainsText, setDomainsText] = React.useState(
    (matched?.customDomains ?? []).join("\n")
  );
  const [autoApprove, setAutoApprove] = React.useState(matched?.autoApprove !== false);
  const [mcpAccess, setMcpAccess] = React.useState<McpAccessMode>(matched?.mcpAccess ?? "all");
  const [selectedMcpServers, setSelectedMcpServers] = React.useState<string[]>(
    matched?.mcpServers ?? []
  );
  const [mcpApproval, setMcpApproval] = React.useState<McpApprovalMode>(
    matched?.mcpApproval ?? "ask"
  );
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [logs, setLogs] = React.useState("Loading sandbox logs…");
  const [logsLoading, setLogsLoading] = React.useState(false);

  const resetKey = `${matched?.key ?? wsPath}:${matched?.updatedAt ?? ""}`;
  React.useEffect(() => {
    setNetworkPreset(matched?.networkPreset ?? "dev");
    setNetworkAccess(matched?.networkAccess ?? "full");
    setDomainsText((matched?.customDomains ?? []).join("\n"));
    setAutoApprove(matched?.autoApprove !== false);
    setMcpAccess(matched?.mcpAccess ?? "all");
    setSelectedMcpServers(matched?.mcpServers ?? []);
    setMcpApproval(matched?.mcpApproval ?? "ask");
  }, [resetKey]);

  const loadLogs = React.useCallback(async () => {
    if (!wsPath && !wsId) return;
    setLogsLoading(true);
    try {
      const q = new URLSearchParams();
      if (wsPath) q.set("workspacePath", wsPath);
      if (wsId) q.set("workspaceId", wsId);
      q.set("tail", "120");
      const res = await callApi<{ logs: string }>(`/workspace/logs?${q.toString()}`);
      setLogs(res.logs || "(No recent sandbox logs.)");
    } catch (err) {
      setLogs(`Unable to read logs: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLogsLoading(false);
    }
  }, [wsId, wsPath]);

  React.useEffect(() => {
    if (tab === "logs") {
      void loadLogs();
    }
  }, [tab, loadLogs]);

  const mcpRoster = React.useMemo(() => {
    const byName = new Map<string, McpServerSummary>();
    for (const srv of props.snapshot?.mcpServers ?? []) byName.set(srv.name, srv);
    for (const saved of selectedMcpServers) {
      if (!byName.has(saved)) {
        byName.set(saved, {
          name: saved,
          state: "not-configured",
          toolCount: 0,
          configured: false,
        });
      }
    }
    return [...byName.values()];
  }, [props.snapshot?.mcpServers, selectedMcpServers]);

  const toggleMcp = (srv: string) => {
    setSelectedMcpServers((prev) =>
      prev.includes(srv) ? prev.filter((s) => s !== srv) : [...prev, srv]
    );
  };

  const handleLifecycle = async (action: WorkspaceLifecycleAction) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await callApi<{
        syncSummary?: { pushed?: number; pulled?: number; deleted?: number };
        state: AgentsStateSnapshot;
      }>("/workspace/lifecycle", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({ workspacePath: wsPath, workspaceId: wsId, action }),
      });
      updateCacheFromSnapshot(res.state);
      const labelMap: Record<WorkspaceLifecycleAction, string> = {
        wake: "Sandbox is awake and synced with host files.",
        sleep: "Synced files to host and suspended sandbox.",
        stop: "Synced files to host and stopped sandbox.",
        reset: "Recreated a clean /workspace and re-seeded from host folder.",
        sync: `Files synced (${res.syncSummary?.pushed ?? 0} uploaded, ${res.syncSummary?.pulled ?? 0} saved to host).`,
      };
      setNotice({ kind: "ok", text: labelMap[action] });
      if (tab === "logs") void loadLogs();
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    setBusy(true);
    setNotice(null);
    const customDomains = domainsText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const res = await callApi<{ state: AgentsStateSnapshot }>("/workspace/update", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({
          workspacePath: wsPath,
          workspaceId: wsId,
          title: wsTitle,
          networkPreset,
          networkAccess,
          customDomains,
          autoApprove,
          mcpAccess,
          mcpServers: mcpAccess === "selected" ? selectedMcpServers : [],
          mcpApproval,
        }),
      });
      updateCacheFromSnapshot(res.state);
      props.onClose();
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const autoRes = props.snapshot?.autoResources;
  const autoDesc = autoRes
    ? `${autoRes.cpu} vCPU · ${Math.round(autoRes.memoryMb / 1024)} GB · sleeps after ${
        autoRes.idleSleepMinutes
      } min idle`
    : "CPU, memory, and idle sleep are set automatically.";

  return h(
    Modal,
    {
      open: true,
      className: "dsh-ag-modal-dialog",
      contentClassName: "dsh-ag-modal-content",
      onClose: () => {
        if (!busy) props.onClose();
      },
      title: `Sandbox settings: ${wsTitle}`,
      closeLabel: "Close",
      description: `Sessions in this workspace run in the OpenShell sandbox ${sbName}. File changes copy back to ${wsPath}.`,
      footer:
        tab === "settings"
          ? h(
              "div",
              { className: "dsh-ag-modal-actions" },
              h(
                Button,
                { variant: "outline", disabled: busy, onClick: props.onClose },
                "Cancel"
              ),
              h(
                Button,
                { variant: "primary", disabled: busy, onClick: () => void handleSave() },
                busy ? "Saving…" : "Save"
              )
            )
          : h(
              "div",
              { className: "dsh-ag-modal-actions" },
              h(Button, { variant: "outline", onClick: props.onClose }, "Close")
            ),
    },
    h(
      "div",
      { className: "dsh-ag-modal-form" },
      h(
        "div",
        { className: "dsh-os-modal-tabs", role: "tablist" },
        h(
          "button",
          {
            type: "button",
            role: "tab",
            className: "dsh-os-modal-tab",
            "aria-selected": tab === "settings",
            onClick: () => setTab("settings"),
          },
          "Settings"
        ),
        h(
          "button",
          {
            type: "button",
            role: "tab",
            className: "dsh-os-modal-tab",
            "aria-selected": tab === "logs",
            onClick: () => setTab("logs"),
          },
          "Logs"
        )
      ),

      notice
        ? h(
            "div",
            {
              className: `dsh-ag-notice${notice.kind === "err" ? " dsh-ag-notice-err" : ""}`,
              style: { margin: 0 },
            },
            h("p", null, notice.text)
          )
        : null,

      // Runtime Status & One-Click Lifecycle Card
      h(
        "div",
        { className: "dsh-os-status-card" },
        h(
          "div",
          { className: "dsh-os-status-main" },
          h(
            "div",
            null,
            h(
              "div",
              { style: { fontSize: "13px", fontWeight: 500 } },
              `${statusText(status)} · `,
              h("span", { className: "dsh-ag-mono" }, sbName)
            ),
            h(
              "div",
              { style: { fontSize: "11.5px", color: "var(--dsw-alias-label-tertiary)" } },
              matched?.lastSyncedAt
                ? `Last synced ${formatShortTime(matched.lastSyncedAt)} · ${autoDesc}`
                : autoDesc
            ),
            matched?.syncStatus === "error" && matched.syncError
              ? h(
                  "div",
                  { className: "dsh-os-warn", style: { fontSize: "11.5px", marginTop: 4 } },
                  `File sync failed: ${matched.syncError}`
                )
              : null
          )
        ),
        h(
          "div",
          { className: "dsh-os-status-actions" },
          h(
            Button,
            {
              variant: "outline",
              size: "sm",
              icon: h(IconRefreshOutlineRegular, { size: 13 }),
              disabled: busy,
              onClick: () => void handleLifecycle("sync"),
            },
            "Sync now"
          ),
          status === "ready"
            ? h(
                Button,
                {
                  variant: "outline",
                  size: "sm",
                  icon: h(IconPauseOutlineRegular, { size: 13 }),
                  disabled: busy,
                  onClick: () => void handleLifecycle("sleep"),
                },
                "Sleep"
              )
            : h(
                Button,
                {
                  variant: "outline",
                  size: "sm",
                  icon: h(IconPlayOutlineRegular, { size: 13 }),
                  disabled: busy,
                  onClick: () => void handleLifecycle("wake"),
                },
                "Wake"
              ),
          h(
            Button,
            {
              variant: "outline",
              size: "sm",
              disabled: busy,
              title: "Destroy container and re-seed a clean /workspace from your host workspace folder",
              onClick: () => void handleLifecycle("reset"),
            },
            "Reset"
          )
        )
      ),

      tab === "settings"
        ? h(
            React.Fragment,
            null,
            h(
              "div",
              { className: "dsh-ag-rule-rows" },
              h(RuleSelectRow, {
                label: "Outbound network",
                sublabel: "Applies to every session in this workspace",
                value: networkPreset,
                options: NETWORK_PRESET_OPTIONS,
                disabled: busy,
                onChange: (v) => setNetworkPreset(v as NetworkPreset),
              }),
              networkPreset !== "offline"
                ? h(RuleSelectRow, {
                    label: "HTTP traffic mode",
                    value: networkAccess,
                    options: NETWORK_ACCESS_OPTIONS,
                    disabled: busy,
                    onChange: (v) => setNetworkAccess(v as NetworkAccessMode),
                  })
                : null,
              h(
                "div",
                { className: "dsh-ag-rule-row" },
                h(
                  "span",
                  { className: "dsh-ag-rule-label" },
                  "Auto-approve workspace edits",
                  h(
                    "span",
                    { className: "dsh-ag-rule-label-sub" },
                    "Turn off to confirm each bash, write, and edit"
                  )
                ),
                h(Switch, {
                  checked: autoApprove,
                  disabled: busy,
                  onChange: setAutoApprove,
                  label: "Auto-approve workspace edits",
                })
              ),
              h(RuleSelectRow, {
                label: "Host MCP connectors",
                sublabel: "Credentials stay on the host",
                value: mcpAccess,
                options: WS_MCP_ACCESS_OPTIONS,
                disabled: busy,
                onChange: (v) => setMcpAccess(v as McpAccessMode),
              }),
              mcpAccess !== "none"
                ? h(RuleSelectRow, {
                    label: "MCP call approval",
                    value: mcpApproval,
                    options: WS_MCP_APPROVAL_OPTIONS,
                    disabled: busy,
                    onChange: (v) => setMcpApproval(v as McpApprovalMode),
                  })
                : null
            ),

            mcpAccess === "selected"
              ? h(
                  "div",
                  { className: "dsh-ag-field" },
                  h(
                    "div",
                    { className: "dsh-ag-mcp-head" },
                    h("label", null, "Delegated host MCP servers"),
                    h(
                      Button,
                      {
                        variant: "ghost",
                        size: "sm",
                        onClick: () => {
                          props.onClose();
                          props.openPluginsPanel();
                        },
                      },
                      "Manage in Plugins → Connectors"
                    )
                  ),
                  mcpRoster.length === 0
                    ? h(
                        "div",
                        { className: "dsh-ag-mcp-empty" },
                        h(
                          "span",
                          null,
                          "No host MCP servers configured yet. Add connectors in Plugins → Connectors."
                        )
                      )
                    : h(
                        "div",
                        { className: "dsh-ag-roster-box" },
                        mcpRoster.map((srv) =>
                          h(
                            "label",
                            { key: srv.name, className: "dsh-ag-check-row" },
                            h("input", {
                              type: "checkbox",
                              checked: selectedMcpServers.includes(srv.name),
                              onChange: () => toggleMcp(srv.name),
                            }),
                            h(
                              "span",
                              { className: "dsh-ag-mcp-srv" },
                              h("span", { className: "dsh-ag-mono" }, srv.name),
                              h(
                                "span",
                                { className: "dsh-ag-mcp-meta" },
                                srv.state === "connected"
                                  ? `${srv.toolCount} tool${srv.toolCount === 1 ? "" : "s"}`
                                  : srv.state
                              )
                            )
                          )
                        )
                      )
                )
              : null,

            networkPreset !== "offline"
              ? h(
                  "div",
                  { className: "dsh-ag-field" },
                  h(
                    "label",
                    null,
                    networkPreset === "custom"
                      ? "Allowed outbound domains"
                      : "Extra allowed domains (optional)"
                  ),
                  h("textarea", {
                    className: "dsh-ag-instruction",
                    style: { minHeight: 64 },
                    placeholder: "One per line or comma-separated, e.g. api.example.com, *.example.com",
                    value: domainsText,
                    onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
                      setDomainsText(e.target.value),
                  })
                )
              : null
          )
        : h(
            "div",
            null,
            h(
              "div",
              { className: "dsh-ag-log-toolbar" },
              h(
                "span",
                { className: "dsh-ag-section-title", style: { margin: 0 } },
                `Container logs · ${sbName}`
              ),
              h(
                Button,
                {
                  variant: "outline",
                  size: "sm",
                  icon: h(IconRefreshOutlineRegular, { size: 13 }),
                  disabled: logsLoading,
                  onClick: () => void loadLogs(),
                },
                logsLoading ? "Refreshing…" : "Refresh"
              )
            ),
            h("pre", { className: "dsh-ag-logbox" }, logs)
          )
    )
  );
}

// --- 6. Team Chat Modal (Workspace-Aware Parallel Multi-Agent Team Launcher) ---

function TeamChatModal(props: {
  personas: AgentPersonaView[];
  workspaces: WorkspaceSandboxView[];
  initialWorkspaceId?: string;
  initialWorkspacePath?: string;
  busy: boolean;
  onClose: () => void;
  onStart: (payload: CreateTeamChatInput) => Promise<void>;
}) {
  const defaultWsPath =
    (props.initialWorkspaceId
      ? props.workspaces.find((w) => w.workspaceId === props.initialWorkspaceId)?.workspacePath
      : undefined) ||
    props.initialWorkspacePath ||
    props.workspaces[0]?.workspacePath ||
    "";

  const [workspacePath, setWorkspacePath] = React.useState(defaultWsPath);
  const [title, setTitle] = React.useState("Agent Team");
  const [leadAgentId, setLeadAgentId] = React.useState<string>("");
  const [selectedMembers, setSelectedMembers] = React.useState<string[]>(() =>
    props.personas.map((a) => a.id)
  );
  const [goal, setGoal] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);

  const toggleMember = (id: string) => {
    setSelectedMembers((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const workspaceOptions = React.useMemo<SelectOption[]>(
    () =>
      props.workspaces.map((w) => ({
        value: w.workspacePath,
        label: w.title,
        description: networkShortLabel(w),
      })),
    [props.workspaces]
  );

  const leadOptions = React.useMemo<SelectOption[]>(
    () => [
      {
        value: "",
        label: "Standard team lead",
        description: "Splits the work and coordinates the teammates",
      },
      ...props.personas.map((a) => ({
        value: a.id,
        label: a.name,
        description: a.description || `@${a.id}`,
      })),
    ],
    [props.personas]
  );

  const submit = async () => {
    setError(null);
    const chosenWs = props.workspaces.find((w) => w.workspacePath === workspacePath);
    try {
      await props.onStart({
        title: title.trim() || "Agent Team",
        workspaceId: chosenWs?.workspaceId,
        workspacePath: chosenWs?.workspacePath || workspacePath || undefined,
        leadAgentId: leadAgentId || undefined,
        memberAgentIds: selectedMembers,
        goal: goal.trim() || undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return h(
    Modal,
    {
      open: true,
      className: "dsh-ag-modal-dialog",
      contentClassName: "dsh-ag-modal-content",
      onClose: () => {
        if (!props.busy) props.onClose();
      },
      title: "Start team chat",
      closeLabel: "Close",
      description:
        "Starts a session where a lead agent hands parts of the work to the personas you pick. They work at the same time in one workspace.",
      footer: h(
        "div",
        { className: "dsh-ag-modal-actions" },
        h(Button, { variant: "outline", disabled: props.busy, onClick: props.onClose }, "Cancel"),
        h(
          Button,
          { variant: "primary", disabled: props.busy, onClick: () => void submit() },
          props.busy ? "Launching…" : "Launch team chat"
        )
      ),
    },
    h(
      "div",
      { className: "dsh-ag-modal-form" },
      error
        ? h("div", { className: "dsh-ag-notice dsh-ag-notice-err", style: { margin: 0 } }, error)
        : null,
      h(
        "div",
        { className: "dsh-ag-rule-rows" },
        workspaceOptions.length > 0
          ? h(RuleSelectRow, {
              label: "Workspace",
              value: workspacePath,
              options: workspaceOptions,
              onChange: setWorkspacePath,
            })
          : null,
        h(RuleSelectRow, {
          label: "Team lead",
          value: leadAgentId,
          options: leadOptions,
          onChange: setLeadAgentId,
        })
      ),
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Session title"),
        h(Input, {
          maxLength: 100,
          value: title,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setTitle(e.target.value),
        })
      ),
      props.personas.length > 0
        ? h(
            "div",
            { className: "dsh-ag-field" },
            h("label", null, "Specialist personas on roster"),
            h(
              "div",
              { className: "dsh-ag-roster-box" },
              props.personas.map((p) =>
                h(
                  "label",
                  { key: p.id, className: "dsh-ag-check-row" },
                  h("input", {
                    type: "checkbox",
                    checked: selectedMembers.includes(p.id),
                    onChange: () => toggleMember(p.id),
                  }),
                  h(
                    "span",
                    null,
                    h("strong", { style: { fontWeight: 500 } }, p.name),
                    p.description
                      ? h(
                          "span",
                          { style: { color: "var(--dsw-alias-label-tertiary)" } },
                          ` — ${p.description}`
                        )
                      : null
                  )
                )
              )
            )
          )
        : null,
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Initial team goal (optional)"),
        h("textarea", {
          className: "dsh-ag-instruction",
          style: { minHeight: 80 },
          placeholder:
            "Optional kickoff instructions for the Team Lead to decompose and delegate in parallel…",
          value: goal,
          onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setGoal(e.target.value),
        })
      )
    )
  );
}

// --- Global Overlay Host (`shell.overlay`) ---

function GlobalOverlayHost(props: {
  openSession: (sessionId: string) => void;
  openPluginsPanel: () => void;
}) {
  ensureStyles();
  const { snapshot, overlay } = useOpenShellState(true);
  const [teamBusy, setTeamBusy] = React.useState(false);

  if (!overlay) return null;

  if (overlay.type === "workspace-sandbox") {
    return h(WorkspaceSandboxModal, {
      workspacePath: overlay.workspacePath,
      workspaceId: overlay.workspaceId,
      title: overlay.title,
      initialTab: overlay.initialTab,
      snapshot,
      openPluginsPanel: props.openPluginsPanel,
      onClose: () => openGlobalOverlay(null),
    });
  }

  if (overlay.type === "team") {
    return h(TeamChatModal, {
      personas: snapshot?.personas ?? [],
      workspaces: snapshot?.workspaces ?? [],
      initialWorkspaceId: overlay.workspaceId,
      initialWorkspacePath: overlay.workspacePath,
      busy: teamBusy,
      onClose: () => openGlobalOverlay(null),
      onStart: async (payload) => {
        setTeamBusy(true);
        try {
          const res = await callApi<{ sessionId: string; state?: AgentsStateSnapshot }>(
            "/team-chat",
            {
              method: "POST",
              headers: MUTATION_HEADERS,
              body: JSON.stringify(payload),
            }
          );
          if (res.state) updateCacheFromSnapshot(res.state);
          openGlobalOverlay(null);
          props.openSession(res.sessionId);
        } finally {
          setTeamBusy(false);
        }
      },
    });
  }

  return null;
}

// --- 7. Slimmed-Down Persona-Only `Agents` Sidebar View ---

const DEFAULT_MODEL_KEY = "default";

function modelKeyOf(choice: { provider: string; model: string } | null | undefined): string {
  return choice ? `${choice.provider}\u0000${choice.model}` : DEFAULT_MODEL_KEY;
}

function modelSelectOptions(
  models: readonly ModelOption[],
  defaultModel: ModelOption | undefined,
  current: { provider: string; model: string } | null | undefined
): SelectOption[] {
  const out: SelectOption[] = [
    {
      value: DEFAULT_MODEL_KEY,
      label: "Default model",
      description: defaultModel
        ? `Currently ${defaultModel.name}. This follows the last model you picked in any chat.`
        : "The model that new sessions use",
    },
    ...models.map((m) => ({
      value: modelKeyOf({ provider: m.provider, model: m.model }),
      label: m.name,
      description: m.providerName,
    })),
  ];
  if (current && !models.some((m) => m.provider === current.provider && m.model === current.model)) {
    out.push({
      value: modelKeyOf(current),
      label: `${current.model} (not available)`,
      description: "DSH no longer lists this model. Sessions use the default model.",
    });
  }
  return out;
}

function PersonaConfigForm(props: {
  mode: "create" | "edit";
  initial?: Partial<CreatePersonaInput> | AgentPersonaView;
  models: ModelOption[];
  defaultModel?: ModelOption;
  mcpServers: McpServerSummary[];
  busy: boolean;
  openPluginsPanel: () => void;
  onCancel: () => void;
  onSubmit: (payload: CreatePersonaInput & { id?: string }) => Promise<void>;
}) {
  const init = props.initial as Partial<AgentPersonaView> | undefined;
  const resetKey =
    props.mode === "edit"
      ? `${init?.id ?? ""}:${init?.updatedAt ?? ""}`
      : JSON.stringify(init ?? {});

  const [name, setName] = React.useState(init?.name ?? "");
  const [id, setId] = React.useState(init?.id ?? "");
  const [description, setDescription] = React.useState(init?.description ?? "");
  const [instructions, setInstructions] = React.useState(init?.instructions ?? "");
  const [autoApprove, setAutoApprove] = React.useState<PersonaAutoApproveMode>(
    init?.autoApprove ?? "inherit"
  );
  const [mcpAccess, setMcpAccess] = React.useState<PersonaMcpAccessMode>(
    init?.mcpAccess ?? "inherit"
  );
  const [selectedMcpServers, setSelectedMcpServers] = React.useState<string[]>(
    init?.mcpServers ?? []
  );
  const [mcpApproval, setMcpApproval] = React.useState<PersonaMcpApprovalMode>(
    init?.mcpApproval ?? "inherit"
  );
  const [modelKey, setModelKey] = React.useState(modelKeyOf(init?.model));
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setName(init?.name ?? "");
    setId(init?.id ?? "");
    setDescription(init?.description ?? "");
    setInstructions(init?.instructions ?? "");
    setAutoApprove(init?.autoApprove ?? "inherit");
    setMcpAccess(init?.mcpAccess ?? "inherit");
    setSelectedMcpServers(init?.mcpServers ?? []);
    setMcpApproval(init?.mcpApproval ?? "inherit");
    setModelKey(modelKeyOf(init?.model));
    setError(null);
  }, [resetKey, props.mode]);

  const modelOptions = React.useMemo(
    () => modelSelectOptions(props.models, props.defaultModel, init?.model),
    [props.models, props.defaultModel, init?.model]
  );

  const toggleMcpServer = (serverName: string) => {
    setSelectedMcpServers((prev) =>
      prev.includes(serverName)
        ? prev.filter((s) => s !== serverName)
        : [...prev, serverName]
    );
  };

  const mcpRoster = React.useMemo(() => {
    const byName = new Map<string, McpServerSummary>();
    for (const srv of props.mcpServers) byName.set(srv.name, srv);
    for (const saved of selectedMcpServers) {
      if (!byName.has(saved)) {
        byName.set(saved, {
          name: saved,
          state: "not-configured",
          toolCount: 0,
          configured: false,
        });
      }
    }
    return [...byName.values()];
  }, [props.mcpServers, selectedMcpServers]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("Name is required.");
      return;
    }
    setError(null);
    try {
      await props.onSubmit({
        id: props.mode === "edit" ? init?.id : id.trim() || undefined,
        name: name.trim(),
        description: description.trim(),
        instructions: instructions.trim(),
        autoApprove,
        mcpAccess,
        mcpServers: mcpAccess === "selected" ? selectedMcpServers : [],
        mcpApproval,
        model:
          modelKey === DEFAULT_MODEL_KEY
            ? null
            : {
                provider: modelKey.split("\u0000")[0] ?? "",
                model: modelKey.split("\u0000").slice(1).join("\u0000"),
              },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const autoApproveSelectVal =
    autoApprove === "inherit" ? "inherit" : autoApprove ? "true" : "false";

  return h(
    "form",
    {
      onSubmit: handleSubmit,
      style: { display: "flex", flexDirection: "column", flex: 1, minHeight: 0 },
    },
    h(
      "div",
      { className: "dsh-ag-detail-scroll" },
      h(
        "div",
        { className: "dsh-ag-editor" },
        h(
          "div",
          { className: "dsh-ag-field-row" },
          h(
            "div",
            { className: "dsh-ag-field" },
            h("label", null, "Name"),
            h(Input, {
              required: true,
              maxLength: 64,
              placeholder: "e.g. Research Coder",
              value: name,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value),
            })
          ),
          h(
            "div",
            { className: "dsh-ag-field" },
            h("label", null, props.mode === "create" ? "ID slug (optional)" : "ID slug"),
            h(Input, {
              disabled: props.mode === "edit",
              placeholder: "auto from name",
              value: id,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) => setId(e.target.value),
            })
          )
        ),

        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", null, "Description"),
          h(Input, {
            maxLength: 280,
            placeholder: "One line, shown in the mode menu and team lists",
            value: description,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDescription(e.target.value),
          })
        ),

        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", null, "Instructions"),
          h("textarea", {
            className: "dsh-ag-instruction",
            style: { minHeight: 132 },
            placeholder: "What this persona does, how it works, and what it reports back",
            value: instructions,
            onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setInstructions(e.target.value),
          }),
          h(
            "span",
            { className: "dsh-ag-field-hint" },
            "Network access and files come from the workspace that the persona runs in."
          )
        ),

        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", null, "Model and permissions"),
          h(
            "div",
            { className: "dsh-ag-rule-rows" },
            h(RuleSelectRow, {
              label: "Model",
              sublabel: "Used for chats, tasks, and schedules of this persona",
              value: modelKey,
              options: modelOptions,
              onChange: setModelKey,
            }),
            h(RuleSelectRow, {
              label: "Edit approval",
              value: autoApproveSelectVal,
              options: PERSONA_AUTO_APPROVE_OPTIONS,
              onChange: (v) =>
                setAutoApprove(v === "inherit" ? "inherit" : v === "true"),
            }),
            h(RuleSelectRow, {
              label: "MCP connector access",
              value: mcpAccess,
              options: PERSONA_MCP_ACCESS_OPTIONS,
              onChange: (v) => setMcpAccess(v as PersonaMcpAccessMode),
            }),
            mcpAccess !== "none" && mcpAccess !== "inherit"
              ? h(RuleSelectRow, {
                  label: "MCP call approval",
                  value: mcpApproval,
                  options: PERSONA_MCP_APPROVAL_OPTIONS,
                  onChange: (v) => setMcpApproval(v as PersonaMcpApprovalMode),
                })
              : null
          )
        ),

        mcpAccess === "selected"
          ? h(
              "div",
              { className: "dsh-ag-field" },
              h(
                "div",
                { className: "dsh-ag-mcp-head" },
                h("label", null, "Delegated MCP servers"),
                h(
                  Button,
                  { variant: "ghost", size: "sm", onClick: props.openPluginsPanel },
                  "Manage in Plugins → Connectors"
                )
              ),
              mcpRoster.length === 0
                ? h(
                    "div",
                    { className: "dsh-ag-mcp-empty" },
                    h(
                      "span",
                      null,
                      "No host MCP servers configured yet. Add connectors in Plugins → Connectors."
                    ),
                    h(
                      Button,
                      { variant: "outline", size: "sm", onClick: props.openPluginsPanel },
                      "Open Connectors"
                    )
                  )
                : h(
                    "div",
                    { className: "dsh-ag-roster-box" },
                    mcpRoster.map((srv) =>
                      h(
                        "label",
                        { key: srv.name, className: "dsh-ag-check-row" },
                        h("input", {
                          type: "checkbox",
                          checked: selectedMcpServers.includes(srv.name),
                          onChange: () => toggleMcpServer(srv.name),
                        }),
                        h(
                          "span",
                          { className: "dsh-ag-mcp-srv" },
                          h("span", { className: "dsh-ag-mono" }, srv.name),
                          h(
                            "span",
                            { className: "dsh-ag-mcp-meta" },
                            srv.state === "connected"
                              ? `${srv.toolCount} tool${srv.toolCount === 1 ? "" : "s"}`
                              : srv.state
                          )
                        )
                      )
                    )
                  )
            )
          : null
      )
    ),
    h(
      "div",
      { className: "dsh-ag-save-footer" },
      error ? h("span", { className: "dsh-ag-save-err" }, error) : null,
      h(
        Button,
        { variant: "outline", size: "sm", disabled: props.busy, onClick: props.onCancel },
        "Cancel"
      ),
      h(
        Button,
        { type: "submit", variant: "primary", size: "sm", disabled: props.busy },
        props.busy ? "Saving…" : props.mode === "create" ? "Create persona" : "Save changes"
      )
    )
  );
}

function RunPersonaTaskModal(props: {
  persona: AgentPersonaView;
  modelName: string;
  workspaces: WorkspaceSandboxView[];
  defaultWorkspacePath: string;
  busy: boolean;
  onClose: () => void;
  onRun: (opts: {
    workspacePath: string;
    workspaceId?: string;
    task: string;
    isolateWorktree: boolean;
  }) => Promise<void>;
}) {
  const [workspacePath, setWorkspacePath] = React.useState(
    props.defaultWorkspacePath || props.workspaces[0]?.workspacePath || ""
  );
  const [task, setTask] = React.useState("");
  const [isolateWorktree, setIsolateWorktree] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const wsOptions = React.useMemo<SelectOption[]>(
    () =>
      props.workspaces.map((w) => ({
        value: w.workspacePath,
        label: w.title,
        description: networkShortLabel(w),
      })),
    [props.workspaces]
  );

  const submit = async () => {
    if (!task.trim()) {
      setError("Describe the task to run.");
      return;
    }
    setError(null);
    const chosen = props.workspaces.find((w) => w.workspacePath === workspacePath);
    try {
      await props.onRun({
        workspacePath: chosen?.workspacePath || workspacePath,
        workspaceId: chosen?.workspaceId,
        task: task.trim(),
        isolateWorktree,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return h(
    Modal,
    {
      open: true,
      className: "dsh-ag-modal-dialog",
      contentClassName: "dsh-ag-modal-content",
      onClose: () => {
        if (!props.busy) props.onClose();
      },
      title: `Run task: ${props.persona.name}`,
      closeLabel: "Close",
      description: `Starts a new session as ${props.persona.name} on ${props.modelName} and sends it this task.`,
      footer: h(
        "div",
        { className: "dsh-ag-modal-actions" },
        h(Button, { variant: "outline", disabled: props.busy, onClick: props.onClose }, "Cancel"),
        h(
          Button,
          { variant: "primary", disabled: props.busy, onClick: () => void submit() },
          props.busy ? "Starting…" : "Run & open session"
        )
      ),
    },
    h(
      "div",
      { className: "dsh-ag-modal-form" },
      error
        ? h("div", { className: "dsh-ag-notice dsh-ag-notice-err", style: { margin: 0 } }, error)
        : null,
      wsOptions.length > 0
        ? h(
            "div",
            { className: "dsh-ag-rule-rows" },
            h(RuleSelectRow, {
              label: "Workspace",
              value: workspacePath,
              options: wsOptions,
              onChange: setWorkspacePath,
            }),
            h(
              "div",
              { className: "dsh-ag-rule-row" },
              h(
                "span",
                { className: "dsh-ag-rule-label" },
                "Isolate in git worktree",
                h(
                  "span",
                  { className: "dsh-ag-rule-label-sub" },
                  "Lets it edit beside other running agents without conflicts"
                )
              ),
              h(Switch, {
                checked: isolateWorktree,
                onChange: setIsolateWorktree,
                label: "Isolate in git worktree",
              })
            )
          )
        : null,
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Task instructions"),
        h("textarea", {
          className: "dsh-ag-instruction",
          style: { minHeight: 112 },
          placeholder: "What should it build, check, or report?",
          value: task,
          onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setTask(e.target.value),
        })
      )
    )
  );
}

function SchedulePersonaModal(props: {
  persona: AgentPersonaView;
  modelName: string;
  workspaces: WorkspaceSandboxView[];
  defaultWorkspacePath: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    workspacePath?: string;
    workspaceId?: string;
    title: string;
    prompt: string;
    timing: ScheduleTimingInput;
    mode: "persistent" | "fresh";
  }) => Promise<void>;
}) {
  const localTz = React.useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  }, []);

  const [workspacePath, setWorkspacePath] = React.useState(
    props.persona.defaultWorkspacePath ||
      props.defaultWorkspacePath ||
      props.workspaces[0]?.workspacePath ||
      ""
  );
  const [title, setTitle] = React.useState("");
  const [prompt, setPrompt] = React.useState("");
  const [kind, setKind] = React.useState<"every" | "daily" | "weekly" | "cron">("daily");
  const [everyMinutes, setEveryMinutes] = React.useState("60");
  const [dailyTime, setDailyTime] = React.useState("09:00");
  const [cronExpr, setCronExpr] = React.useState("0 9 * * 1-5");
  const [weekdays, setWeekdays] = React.useState<number[]>([1, 3, 5]);
  const [mode, setMode] = React.useState<"persistent" | "fresh">("persistent");
  const [error, setError] = React.useState<string | null>(null);

  const wsOptions = React.useMemo<SelectOption[]>(
    () =>
      props.workspaces.map((w) => ({
        value: w.workspacePath,
        label: w.title,
        description: networkShortLabel(w),
      })),
    [props.workspaces]
  );

  const toggleDay = (d: number) => {
    setWeekdays((prev) =>
      prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b)
    );
  };

  const submit = async () => {
    setError(null);
    if (!prompt.trim()) {
      setError("Write the instructions for each run.");
      return;
    }
    const firstLine = prompt.trim().split("\n")[0].slice(0, 60);
    const finalTitle = title.trim() || `${props.persona.name}: ${firstLine}`;
    let timing: ScheduleTimingInput;
    if (kind === "every") {
      const mins = Number(everyMinutes);
      if (!Number.isFinite(mins) || mins < 1) {
        setError("Interval must be at least 1 minute.");
        return;
      }
      timing = { kind: "every", everySeconds: Math.round(mins * 60) };
    } else if (kind === "daily") {
      const hhmm = dailyTime.length === 5 ? `${dailyTime}:00` : dailyTime;
      timing = { kind: "daily", time: hhmm, timeZone: localTz };
    } else if (kind === "weekly") {
      if (weekdays.length === 0) {
        setError("Select at least one weekday.");
        return;
      }
      const hhmm = dailyTime.length === 5 ? `${dailyTime}:00` : dailyTime;
      timing = { kind: "weekly", time: hhmm, timeZone: localTz, weekdays };
    } else {
      timing = { kind: "cron", expression: cronExpr.trim(), timeZone: localTz };
    }

    const chosen = props.workspaces.find((w) => w.workspacePath === workspacePath);
    try {
      await props.onSubmit({
        workspacePath: chosen?.workspacePath || workspacePath || undefined,
        workspaceId: chosen?.workspaceId,
        title: finalTitle,
        prompt: prompt.trim(),
        timing,
        mode,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const dayNames = [
    [1, "Mon"],
    [2, "Tue"],
    [3, "Wed"],
    [4, "Thu"],
    [5, "Fri"],
    [6, "Sat"],
    [7, "Sun"],
  ] as const;

  return h(
    Modal,
    {
      open: true,
      className: "dsh-ag-modal-dialog",
      contentClassName: "dsh-ag-modal-content",
      onClose: () => {
        if (!props.busy) props.onClose();
      },
      title: `Schedule ${props.persona.name}`,
      closeLabel: "Close",
      description: `Each run uses ${props.persona.name}'s instructions and permissions on ${props.modelName}. Manage the schedule later in Automation tasks.`,
      footer: h(
        "div",
        { className: "dsh-ag-modal-actions" },
        h(Button, { variant: "outline", disabled: props.busy, onClick: props.onClose }, "Cancel"),
        h(
          Button,
          { variant: "primary", disabled: props.busy, onClick: () => void submit() },
          props.busy ? "Creating…" : "Create schedule"
        )
      ),
    },
    h(
      "div",
      { className: "dsh-ag-modal-form" },
      error
        ? h("div", { className: "dsh-ag-notice dsh-ag-notice-err", style: { margin: 0 } }, error)
        : null,
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Title"),
        h(Input, {
          maxLength: 120,
          placeholder: `Optional. Default: ${props.persona.name}: first line of the instructions`,
          value: title,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setTitle(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Instructions for each run"),
        h("textarea", {
          className: "dsh-ag-instruction",
          placeholder: "What should it check, build, or report each time?",
          value: prompt,
          onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setPrompt(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Where and when"),
        h(
          "div",
          { className: "dsh-ag-rule-rows" },
          wsOptions.length > 0
            ? h(RuleSelectRow, {
                label: "Workspace",
                value: workspacePath,
                options: wsOptions,
                onChange: setWorkspacePath,
              })
            : null,
          h(RuleSelectRow, {
            label: "Cadence",
            value: kind,
            options: CADENCE_OPTIONS,
            onChange: (v) => setKind(v as "every" | "daily" | "weekly" | "cron"),
          }),
          kind === "every"
            ? h(
                "div",
                { className: "dsh-ag-rule-row" },
                h("span", { className: "dsh-ag-rule-label" }, "Interval (minutes)"),
                h("input", {
                  type: "number",
                  min: 1,
                  className: "dsh-ag-rule-input",
                  "aria-label": "Interval in minutes",
                  value: everyMinutes,
                  onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                    setEveryMinutes(e.target.value),
                })
              )
            : kind === "cron"
              ? h(
                  "div",
                  { className: "dsh-ag-rule-row" },
                  h(
                    "span",
                    { className: "dsh-ag-rule-label" },
                    "Cron expression",
                    h("span", { className: "dsh-ag-rule-label-sub" }, localTz)
                  ),
                  h("input", {
                    type: "text",
                    className: "dsh-ag-rule-input dsh-ag-mono",
                    placeholder: "0 9 * * 1-5",
                    "aria-label": "Cron expression",
                    value: cronExpr,
                    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                      setCronExpr(e.target.value),
                  })
                )
              : h(
                  "div",
                  { className: "dsh-ag-rule-row" },
                  h(
                    "span",
                    { className: "dsh-ag-rule-label" },
                    "Time",
                    h("span", { className: "dsh-ag-rule-label-sub" }, localTz)
                  ),
                  h("input", {
                    type: "time",
                    className: "dsh-ag-rule-input",
                    "aria-label": `Time (${localTz})`,
                    value: dailyTime,
                    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
                      setDailyTime(e.target.value),
                  })
                ),
          kind === "weekly"
            ? h(
                "div",
                { className: "dsh-ag-rule-row" },
                h("span", { className: "dsh-ag-rule-label" }, "Weekdays"),
                h(
                  "div",
                  { className: "dsh-ag-day-pills" },
                  dayNames.map(([num, label]) =>
                    h(
                      Button,
                      {
                        key: num,
                        size: "sm",
                        variant: weekdays.includes(num) ? "primary" : "outline",
                        onClick: () => toggleDay(num),
                      },
                      label
                    )
                  )
                )
              )
            : null,
          h(RuleSelectRow, {
            label: "Session",
            value: mode,
            options: SCHEDULE_MODE_OPTIONS,
            onChange: (v) => setMode(v as "persistent" | "fresh"),
          })
        )
      )
    )
  );
}

type PersonaFilter = "all" | "scheduled";
type PersonaDetailTab = "overview" | "config";
type PanelModal =
  | null
  | { type: "run"; persona: AgentPersonaView }
  | { type: "schedule"; persona: AgentPersonaView }
  | { type: "delete"; persona: AgentPersonaView };

function AgentsPanel(props: {
  openSession: (sessionId: string) => void;
  startPersonaDraft: (presetId: string, workspaceId?: string) => boolean;
  openPluginsPanel: () => void;
}) {
  const [snapshot, setSnapshot] = React.useState<AgentsStateSnapshot | null>(cachedSnapshot);
  const [loading, setLoading] = React.useState(!cachedSnapshot);
  const [notice, setNotice] = React.useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [filter, setFilter] = React.useState<PersonaFilter>("all");
  const [search, setSearch] = React.useState("");
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [detailTab, setDetailTab] = React.useState<PersonaDetailTab>("overview");
  const [createDraft, setCreateDraft] = React.useState<Partial<CreatePersonaInput> | null>(null);
  const [targetWorkspacePath, setTargetWorkspacePath] = React.useState<string>("");
  const [actionBusy, setActionBusy] = React.useState(false);
  const [chatBusyId, setChatBusyId] = React.useState<string | null>(null);
  const [createMenuOpen, setCreateMenuOpen] = React.useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = React.useState(false);
  const [detailMenuOpen, setDetailMenuOpen] = React.useState(false);
  const [modal, setModal] = React.useState<PanelModal>(null);

  const applySnapshot = React.useCallback((snap: AgentsStateSnapshot) => {
    setSnapshot(snap);
    updateCacheFromSnapshot(snap);
  }, []);

  const refresh = React.useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await callApi<AgentsStateSnapshot>("/state");
        applySnapshot(data);
      } catch (err) {
        setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [applySnapshot]
  );

  React.useEffect(() => {
    void refresh(Boolean(cachedSnapshot));
  }, [refresh]);

  const personas = snapshot?.personas ?? [];
  const workspaces = snapshot?.workspaces ?? [];

  React.useEffect(() => {
    if (!targetWorkspacePath && workspaces.length > 0) {
      setTargetWorkspacePath(
        workspaces.find((w) => w.workspacePath === snapshot?.defaultWorkspace)?.workspacePath ||
          workspaces[0].workspacePath
      );
    }
  }, [workspaces, snapshot?.defaultWorkspace, targetWorkspacePath]);

  const selectedPersona = React.useMemo(
    () => (selectedId ? personas.find((p) => p.id === selectedId) : undefined),
    [personas, selectedId]
  );

  React.useEffect(() => {
    if (selectedId && snapshot && !personas.some((p) => p.id === selectedId)) {
      setSelectedId(null);
    }
  }, [personas, selectedId, snapshot]);

  const filteredPersonas = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return personas.filter((p) => {
      if (filter === "scheduled" && p.schedules.length === 0) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
      );
    });
  }, [personas, filter, search]);

  const detailOpen = createDraft !== null || selectedPersona !== undefined;

  const closeDetail = () => {
    setCreateDraft(null);
    setSelectedId(null);
    setDetailMenuOpen(false);
  };

  const openCreate = (preset?: Partial<CreatePersonaInput>) => {
    setCreateMenuOpen(false);
    setSelectedId(null);
    setCreateDraft(preset ?? {});
  };

  const chosenWorkspace = React.useMemo(
    () =>
      workspaces.find((w) => w.workspacePath === targetWorkspacePath) || workspaces[0],
    [workspaces, targetWorkspacePath]
  );

  const workspaceSelectOptions = React.useMemo<SelectOption[]>(
    () =>
      workspaces.map((w) => ({
        value: w.workspacePath,
        label: w.title,
        description: networkShortLabel(w),
      })),
    [workspaces]
  );

  const handleStartChat = async (persona: AgentPersonaView, ws?: WorkspaceSandboxView) => {
    setNotice(null);
    const targetWs = ws ?? chosenWorkspace;
    if (props.startPersonaDraft(persona.presetId, targetWs?.workspaceId)) {
      return;
    }
    setChatBusyId(persona.id);
    try {
      const data = await callApi<{ sessionId: string; state?: AgentsStateSnapshot }>("/chat", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({
          id: persona.id,
          workspaceId: targetWs?.workspaceId,
          workspacePath: targetWs?.workspacePath,
        }),
      });
      if (data.state) applySnapshot(data.state);
      props.openSession(data.sessionId);
    } catch (err) {
      setNotice({
        kind: "err",
        text: `Could not open chat: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setChatBusyId(null);
    }
  };

  const handleCreate = async (payload: CreatePersonaInput & { id?: string }) => {
    setActionBusy(true);
    try {
      const res = await callApi<{ persona: AgentPersona; state: AgentsStateSnapshot }>("/create", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify(payload),
      });
      applySnapshot(res.state);
      setCreateDraft(null);
      setSelectedId(res.persona.id);
      setDetailTab("overview");
      setNotice({
        kind: "ok",
        text: `Created ${res.persona.name}. Pick it from the mode menu when you start a session.`,
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleUpdate = async (payload: CreatePersonaInput & { id?: string }) => {
    setActionBusy(true);
    try {
      const res = await callApi<{ persona: AgentPersona; state: AgentsStateSnapshot }>("/update", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify(payload),
      });
      applySnapshot(res.state);
      setDetailTab("overview");
      setNotice({ kind: "ok", text: `Saved changes to ${res.persona.name}.` });
    } finally {
      setActionBusy(false);
    }
  };

  const handleDelete = async (persona: AgentPersonaView) => {
    setActionBusy(true);
    try {
      const res = await callApi<{ state: AgentsStateSnapshot }>("/delete", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({ id: persona.id }),
      });
      applySnapshot(res.state);
      setModal(null);
      if (selectedId === persona.id) setSelectedId(null);
      setNotice({ kind: "ok", text: `Removed persona ${persona.name}.` });
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setActionBusy(false);
    }
  };

  const showStarters = !loading && personas.length === 0 && search.trim() === "";

  return h(
    "section",
    {
      className: `dsh-ag-page${detailOpen ? " dsh-ag-has-details" : ""}`,
      "aria-label": "Agents",
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "Escape" && !e.defaultPrevented && modal === null && detailOpen) {
          e.preventDefault();
          e.stopPropagation();
          closeDetail();
        }
      },
    },

    // Master list pane (Automation tasks layout)
    h(
      "div",
      { className: "dsh-ag-list-pane" },
      h(
        "div",
        { className: "dsh-ag-scroll" },
        h(
          "div",
          { className: "dsh-ag-content" },
          h(
            "div",
            { className: "dsh-ag-heading" },
            h(
              "div",
              { className: "dsh-ag-heading-titles" },
              h("h1", null, "Agents"),
              h(
                "p",
                { className: "dsh-ag-heading-sub" },
                "Reusable roles with their own instructions, model, and permissions."
              )
            ),
            h(
              "div",
              { className: "dsh-ag-creation-actions" },
              h(
                "span",
                { className: "dsh-ag-create-group", role: "group", "aria-label": "Create persona" },
                h(
                  Button,
                  {
                    variant: "primary",
                    size: "sm",
                    className: "dsh-ag-header-action dsh-ag-create-primary",
                    icon: h(IconPlusOutlineRegular, { size: 13 }),
                    onClick: () => openCreate(),
                  },
                  "New"
                ),
                h(
                  Menu,
                  {
                    open: createMenuOpen,
                    onClose: () => setCreateMenuOpen(false),
                    align: "end",
                    portal: true,
                    autoFocus: true,
                    listClassName: "dsh-ag-create-menu",
                    anchor: h(
                      Button,
                      {
                        variant: "primary",
                        size: "sm",
                        className: "dsh-ag-create-more",
                        "aria-label": "More creation options",
                        "aria-haspopup": "menu",
                        "aria-expanded": createMenuOpen,
                        onClick: () => setCreateMenuOpen((v) => !v),
                      },
                      h(IconChevronDownOutlineRegular, { size: 12 })
                    ),
                  },
                  h(
                    MenuItemButton,
                    {
                      icon: h(IconPlusOutlineRegular, { size: 14 }),
                      onSelect: () => openCreate(),
                    },
                    "New persona"
                  ),
                  h(
                    MenuItemButton,
                    {
                      icon: h(IconUsersOutlineRegular, { size: 14 }),
                      onSelect: () => {
                        setCreateMenuOpen(false);
                        openGlobalOverlay({
                          type: "team",
                          workspaceId: chosenWorkspace?.workspaceId,
                          workspacePath: chosenWorkspace?.workspacePath,
                          workspaceTitle: chosenWorkspace?.title,
                        });
                      },
                    },
                    "Start team chat"
                  ),
                  STARTER_PERSONAS.map((tpl, idx) =>
                    h(
                      MenuItemButton,
                      {
                        key: tpl.key,
                        separatorBefore: idx === 0,
                        icon: h(IconSparkleRegular, { size: 14 }),
                        onSelect: () => openCreate(tpl.draft),
                      },
                      `Starter: ${tpl.title}`
                    )
                  )
                )
              )
            )
          ),

          h(
            "div",
            { className: "dsh-ag-filters" },
            h(
              "div",
              { className: "dsh-ag-filter-tabs", role: "group", "aria-label": "Filter personas" },
              (
                [
                  ["all", "All"],
                  ["scheduled", "Scheduled"],
                ] as const
              ).map(([value, label]) =>
                h(
                  "button",
                  {
                    key: value,
                    type: "button",
                    className: `dsh-ag-filter-tab${
                      filter === value ? " dsh-ag-filter-tab-active" : ""
                    }`,
                    "aria-pressed": filter === value,
                    onClick: () => setFilter(value),
                  },
                  label
                )
              )
            )
          ),

          h(
            "div",
            { className: "dsh-ag-search-tools" },
            h(
              "div",
              { className: "dsh-ag-search-field" },
              h(Input, {
                type: "search",
                icon: h(IconSearchOutlineRegular, { size: 14 }),
                "aria-label": "Search personas",
                placeholder: "Search personas",
                value: search,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) => setSearch(e.target.value),
              }),
              search !== ""
                ? h(
                    Button,
                    {
                      size: "sm",
                      className: "dsh-ag-search-clear",
                      "aria-label": "Clear search",
                      onClick: () => setSearch(""),
                    },
                    h(IconCloseOutlineRegular, { size: 14 })
                  )
                : null
            ),
            h(
              Menu,
              {
                open: moreMenuOpen,
                onClose: () => setMoreMenuOpen(false),
                align: "end",
                portal: true,
                anchor: h(
                  Tooltip,
                  { label: "More actions", side: "bottom", portal: true, disabled: moreMenuOpen },
                  h(
                    Button,
                    {
                      variant: "outline",
                      className: "dsh-ag-catalog-more",
                      "aria-label": "More actions",
                      "aria-haspopup": "menu",
                      "aria-expanded": moreMenuOpen,
                      onClick: () => setMoreMenuOpen((v) => !v),
                    },
                    h(IconEllipsisOutlineRegular, { size: 16 })
                  )
                ),
              },
              h(
                MenuItemButton,
                {
                  icon: h(IconRefreshOutlineRegular, { size: 14 }),
                  disabled: loading,
                  onSelect: () => {
                    setMoreMenuOpen(false);
                    void refresh();
                  },
                },
                loading ? "Refreshing…" : "Refresh"
              ),
              chosenWorkspace
                ? h(
                    MenuItemButton,
                    {
                      separatorBefore: true,
                      icon: h(SandboxCubeIcon, { size: 14 }),
                      onSelect: () => {
                        setMoreMenuOpen(false);
                        openGlobalOverlay({
                          type: "workspace-sandbox",
                          workspaceId: chosenWorkspace.workspaceId,
                          workspacePath: chosenWorkspace.workspacePath,
                          title: chosenWorkspace.title,
                        });
                      },
                    },
                    `Sandbox settings (${chosenWorkspace.title})…`
                  )
                : null
            )
          ),

          snapshot && !snapshot.openshellHealthy
            ? h(
                "div",
                { className: "dsh-ag-notice dsh-ag-notice-err" },
                h(
                  "p",
                  null,
                  `The OpenShell sandbox service is not responding: ${
                    snapshot.openshellError || "gateway service unreachable"
                  }`
                )
              )
            : null,

          notice
            ? h(
                "div",
                {
                  className: `dsh-ag-notice${notice.kind === "err" ? " dsh-ag-notice-err" : ""}`,
                },
                h("p", null, notice.text),
                h(
                  Button,
                  {
                    variant: "ghost",
                    size: "sm",
                    className: "dsh-ag-detail-icon-btn",
                    "aria-label": "Dismiss notice",
                    onClick: () => setNotice(null),
                  },
                  h(IconCloseOutlineRegular, { size: 13 })
                )
              )
            : null,

          h(
            "div",
            { className: "dsh-ag-list" },
            loading && !snapshot
              ? h("div", { className: "dsh-ag-empty", role: "status" }, h("h2", null, "Loading personas…"))
              : filteredPersonas.length === 0
                ? h(
                    React.Fragment,
                    null,
                    h(
                      "div",
                      { className: "dsh-ag-empty", role: "status" },
                      h(IconAgentPresetOutlineRegular, {
                        size: 24,
                        className: "dsh-ag-empty-glyph",
                      }),
                      h(
                        "h2",
                        null,
                        search.trim()
                          ? "No matching personas"
                          : filter === "scheduled"
                            ? "No scheduled personas yet"
                            : "No personas yet"
                      ),
                      personas.length === 0
                        ? h(
                            Button,
                            {
                              variant: "outline",
                              className: "dsh-ag-empty-action",
                              onClick: () => openCreate(),
                            },
                            "Create persona"
                          )
                        : null
                    ),
                    showStarters
                      ? h(
                          "div",
                          { className: "dsh-ag-recs" },
                          h("h3", { className: "dsh-ag-recs-heading" }, "Starter personas"),
                          h(
                            "ul",
                            { className: "dsh-ag-rec-grid" },
                            STARTER_PERSONAS.map((tpl) =>
                              h(
                                "li",
                                { key: tpl.key },
                                h(
                                  Button,
                                  { className: "dsh-ag-rec", onClick: () => openCreate(tpl.draft) },
                                  h(
                                    "span",
                                    { className: "dsh-ag-rec-tile" },
                                    h(IconAgentPresetOutlineRegular, { size: 20 })
                                  ),
                                  h(
                                    "span",
                                    { className: "dsh-ag-rec-body" },
                                    h("span", { className: "dsh-ag-rec-title" }, tpl.title),
                                    h("span", { className: "dsh-ag-rec-desc" }, tpl.description),
                                    h("span", { className: "dsh-ag-rec-meta" }, tpl.meta)
                                  )
                                )
                              )
                            )
                          )
                        )
                      : null
                  )
                : h(
                    "ul",
                    { className: "dsh-ag-list-rows", "aria-label": "Personas" },
                    filteredPersonas.map((persona) => {
                      const isSelected = selectedId === persona.id && createDraft === null;
                      return h(
                        "li",
                        { key: persona.id, className: "dsh-ag-row-item" },
                        h(
                          Button,
                          {
                            className: `dsh-ag-row${isSelected ? " dsh-ag-row-selected" : ""}`,
                            "aria-expanded": isSelected,
                            onClick: () => {
                              setCreateDraft(null);
                              setSelectedId(persona.id);
                              setDetailTab("overview");
                            },
                          },
                          h(IconAgentPresetOutlineRegular, { className: "dsh-ag-row-glyph" }),
                          h(
                            "span",
                            { className: "dsh-ag-row-content" },
                            h("span", { className: "dsh-ag-row-title" }, persona.name),
                            h(
                              "span",
                              { className: "dsh-ag-row-summary" },
                              persona.description
                                ? h("span", { className: "dsh-ag-meta" }, persona.description)
                                : null,
                              h(
                                "span",
                                { className: "dsh-ag-meta" },
                                h("span", { className: "dsh-ag-mono" }, `@${persona.id}`)
                              ),
                              persona.model
                                ? h(
                                    "span",
                                    { className: "dsh-ag-meta" },
                                    modelLabel(persona.model, snapshot?.models, snapshot?.defaultModel)
                                  )
                                : null,
                              persona.autoApprove !== "inherit"
                                ? h(
                                    "span",
                                    { className: "dsh-ag-meta" },
                                    persona.autoApprove ? "Auto-approve" : "Ask before edits"
                                  )
                                : null,
                              persona.mcpAccess !== "inherit"
                                ? h(
                                    "span",
                                    { className: "dsh-ag-meta" },
                                    `MCP: ${personaMcpSummary(persona)}`
                                  )
                                : null,
                              persona.schedules.length > 0
                                ? h(
                                    "span",
                                    { className: "dsh-ag-meta" },
                                    `${persona.schedules.length} schedule${
                                      persona.schedules.length === 1 ? "" : "s"
                                    }`
                                  )
                                : null
                            )
                          )
                        ),
                        h(
                          Tooltip,
                          { label: `Start chat as ${persona.name}`, side: "left", portal: true },
                          h(
                            Button,
                            {
                              variant: "ghost",
                              size: "sm",
                              className: "dsh-ag-row-quick",
                              disabled: chatBusyId === persona.id,
                              "aria-label": `Start chat as ${persona.name}`,
                              onClick: (e: React.MouseEvent) => {
                                e.stopPropagation();
                                void handleStartChat(persona);
                              },
                            },
                            h(IconNewChatOutlineRegular, { size: 15 })
                          )
                        )
                      );
                    })
                  )
          )
        )
      )
    ),

    // Right-hand Detail / Create Pane
    createDraft !== null
      ? h(
          "aside",
          { className: "dsh-ag-detail", "aria-label": "Create persona" },
          h(
            "div",
            { className: "dsh-ag-detail-bar" },
            h("h2", { className: "dsh-ag-create-title" }, "New persona"),
            h(
              "div",
              { className: "dsh-ag-detail-actions" },
              h(
                Button,
                {
                  variant: "ghost",
                  size: "sm",
                  className: "dsh-ag-detail-icon-btn",
                  "aria-label": "Close",
                  onClick: closeDetail,
                },
                h(IconCloseOutlineRegular, { size: 15 })
              )
            )
          ),
          h(PersonaConfigForm, {
            mode: "create",
            initial: createDraft,
            models: snapshot?.models ?? [],
            defaultModel: snapshot?.defaultModel,
            mcpServers: snapshot?.mcpServers ?? [],
            busy: actionBusy,
            openPluginsPanel: props.openPluginsPanel,
            onCancel: closeDetail,
            onSubmit: handleCreate,
          })
        )
      : selectedPersona !== undefined
        ? h(
            "aside",
            { className: "dsh-ag-detail", "aria-label": selectedPersona.name },
            h(
              "div",
              { className: "dsh-ag-detail-bar" },
              h(
                "div",
                { className: "dsh-ag-detail-tabs", role: "tablist" },
                (
                  [
                    ["overview", "Overview"],
                    ["config", "Configuration"],
                  ] as const
                ).map(([tabKey, label]) =>
                  h(
                    "button",
                    {
                      key: tabKey,
                      type: "button",
                      role: "tab",
                      className: "dsh-ag-detail-tab",
                      "aria-selected": detailTab === tabKey,
                      onClick: () => setDetailTab(tabKey),
                    },
                    label
                  )
                )
              ),
              h(
                "div",
                { className: "dsh-ag-detail-actions" },
                h(
                  Menu,
                  {
                    open: detailMenuOpen,
                    onClose: () => setDetailMenuOpen(false),
                    align: "end",
                    portal: true,
                    anchor: h(
                      Tooltip,
                      {
                        label: "Persona actions",
                        side: "bottom",
                        portal: true,
                        disabled: detailMenuOpen,
                      },
                      h(
                        Button,
                        {
                          variant: "ghost",
                          size: "sm",
                          className: "dsh-ag-detail-icon-btn",
                          "aria-label": "Persona actions",
                          "aria-haspopup": "menu",
                          "aria-expanded": detailMenuOpen,
                          disabled: actionBusy,
                          onClick: () => setDetailMenuOpen((v) => !v),
                        },
                        h(IconEllipsisOutlineRegular, { size: 16 })
                      )
                    ),
                  },
                  h(
                    MenuItemButton,
                    {
                      icon: h(IconUsersOutlineRegular, { size: 14 }),
                      onSelect: () => {
                        setDetailMenuOpen(false);
                        openGlobalOverlay({
                          type: "team",
                          workspaceId: chosenWorkspace?.workspaceId,
                          workspacePath: chosenWorkspace?.workspacePath,
                          workspaceTitle: chosenWorkspace?.title,
                        });
                      },
                    },
                    "Start team chat…"
                  ),
                  h(
                    MenuItemButton,
                    {
                      separatorBefore: true,
                      danger: true,
                      icon: h(IconTrashOutlineRegular, { size: 14 }),
                      disabled: actionBusy,
                      onSelect: () => {
                        setDetailMenuOpen(false);
                        setModal({ type: "delete", persona: selectedPersona });
                      },
                    },
                    "Delete persona"
                  )
                ),
                h(
                  Button,
                  {
                    variant: "ghost",
                    size: "sm",
                    className: "dsh-ag-detail-icon-btn",
                    "aria-label": "Close details",
                    onClick: closeDetail,
                  },
                  h(IconCloseOutlineRegular, { size: 15 })
                )
              )
            ),

            detailTab === "overview"
              ? h(
                  "div",
                  { className: "dsh-ag-detail-scroll" },
                  h("h2", { className: "dsh-ag-detail-name" }, selectedPersona.name),
                  h(
                    "p",
                    { className: "dsh-ag-detail-sub" },
                    `@${selectedPersona.id}`
                  ),
                  selectedPersona.description
                    ? h("p", { className: "dsh-ag-detail-desc" }, selectedPersona.description)
                    : null,

                  workspaceSelectOptions.length > 0
                    ? h(
                        "div",
                        { className: "dsh-ag-rule-rows", style: { marginBottom: 14 } },
                        h(RuleSelectRow, {
                          label: "Workspace",
                          value: chosenWorkspace?.workspacePath || "",
                          options: workspaceSelectOptions,
                          onChange: setTargetWorkspacePath,
                        })
                      )
                    : null,

                  h(
                    "div",
                    { className: "dsh-ag-detail-cta" },
                    h(
                      Button,
                      {
                        variant: "primary",
                        size: "sm",
                        className: "dsh-ag-header-action",
                        icon: h(IconNewChatOutlineRegular, { size: 14 }),
                        disabled: chatBusyId === selectedPersona.id,
                        onClick: () => void handleStartChat(selectedPersona, chosenWorkspace),
                      },
                      chatBusyId === selectedPersona.id ? "Opening…" : "Start chat"
                    ),
                    h(
                      Button,
                      {
                        variant: "outline",
                        size: "sm",
                        className: "dsh-ag-header-action",
                        icon: h(IconPlayOutlineRegular, { size: 14 }),
                        onClick: () => setModal({ type: "run", persona: selectedPersona }),
                      },
                      "Run task"
                    ),
                    h(
                      Button,
                      {
                        variant: "outline",
                        size: "sm",
                        className: "dsh-ag-header-action",
                        icon: h(IconClockOutlineRegular, { size: 14 }),
                        onClick: () => setModal({ type: "schedule", persona: selectedPersona }),
                      },
                      "Schedule"
                    )
                  ),

                  h(
                    "div",
                    { className: "dsh-ag-rule-rows" },
                    h(
                      "div",
                      { className: "dsh-ag-rule-row" },
                      h("span", { className: "dsh-ag-rule-label" }, "Model"),
                      h(
                        "span",
                        { className: "dsh-ag-rule-val" },
                        modelLabel(selectedPersona.model, snapshot?.models, snapshot?.defaultModel)
                      )
                    ),
                    h(
                      "div",
                      { className: "dsh-ag-rule-row" },
                      h("span", { className: "dsh-ag-rule-label" }, "Edit approval"),
                      h(
                        "span",
                        { className: "dsh-ag-rule-val" },
                        personaApprovalSummary(selectedPersona.autoApprove)
                      )
                    ),
                    h(
                      "div",
                      { className: "dsh-ag-rule-row" },
                      h("span", { className: "dsh-ag-rule-label" }, "MCP connectors"),
                      h(
                        "span",
                        { className: "dsh-ag-rule-val" },
                        personaMcpSummary(selectedPersona)
                      )
                    ),
                  ),

                  selectedPersona.instructions
                    ? h(
                        "div",
                        { className: "dsh-ag-section" },
                        h("h3", { className: "dsh-ag-section-title" }, "Instructions"),
                        h(
                          "pre",
                          { className: "dsh-ag-instruction-preview" },
                          selectedPersona.instructions
                        )
                      )
                    : null,

                  selectedPersona.recentSessions.length > 0
                    ? h(
                        "div",
                        { className: "dsh-ag-section" },
                        h("h3", { className: "dsh-ag-section-title" }, "Recent sessions"),
                        h(
                          "div",
                          { className: "dsh-ag-sub-rows" },
                          selectedPersona.recentSessions.map((s) =>
                            h(
                              Button,
                              {
                                key: s.sessionId,
                                className: "dsh-ag-sub-row",
                                onClick: () => props.openSession(s.sessionId),
                              },
                              h(
                                "span",
                                { className: "dsh-ag-sub-row-title" },
                                s.title || s.sessionId
                              ),
                              h(
                                "span",
                                { className: "dsh-ag-sub-row-meta" },
                                `${
                                  s.workspacePath ? `${basenameOfPath(s.workspacePath)} · ` : ""
                                }${formatShortDate(s.createdAt)}`
                              )
                            )
                          )
                        )
                      )
                    : null,

                  selectedPersona.schedules.length > 0
                    ? h(
                        "div",
                        { className: "dsh-ag-section" },
                        h("h3", { className: "dsh-ag-section-title" }, "Schedules"),
                        h(
                          "div",
                          { className: "dsh-ag-rule-rows" },
                          selectedPersona.schedules.map((sch) =>
                            h(
                              "div",
                              { key: sch.id, className: "dsh-ag-rule-row" },
                              h("span", { className: "dsh-ag-rule-label" }, sch.title),
                              h(
                                "span",
                                { className: "dsh-ag-rule-val" },
                                `${sch.kind} · ${sch.status}`
                              )
                            )
                          )
                        )
                      )
                    : null
                )
              : h(PersonaConfigForm, {
                  mode: "edit",
                  initial: selectedPersona,
                  models: snapshot?.models ?? [],
                  defaultModel: snapshot?.defaultModel,
                  mcpServers: snapshot?.mcpServers ?? [],
                  busy: actionBusy,
                  openPluginsPanel: props.openPluginsPanel,
                  onCancel: () => setDetailTab("overview"),
                  onSubmit: handleUpdate,
                })
          )
        : null,

    modal?.type === "run"
      ? h(RunPersonaTaskModal, {
          persona: modal.persona,
          modelName: modelPhrase(modal.persona.model, snapshot?.models, snapshot?.defaultModel),
          workspaces,
          defaultWorkspacePath: chosenWorkspace?.workspacePath || snapshot?.defaultWorkspace || "",
          busy: actionBusy,
          onClose: () => setModal(null),
          onRun: async ({ workspacePath, workspaceId, task, isolateWorktree }) => {
            setActionBusy(true);
            try {
              const res = await callApi<{ sessionId: string; state?: AgentsStateSnapshot }>(
                "/run",
                {
                  method: "POST",
                  headers: MUTATION_HEADERS,
                  body: JSON.stringify({
                    id: modal.persona.id,
                    workspacePath,
                    workspaceId,
                    task,
                    isolateWorktree,
                    wait: false,
                  }),
                }
              );
              if (res.state) applySnapshot(res.state);
              setModal(null);
              props.openSession(res.sessionId);
            } finally {
              setActionBusy(false);
            }
          },
        })
      : null,

    modal?.type === "schedule"
      ? h(SchedulePersonaModal, {
          persona: modal.persona,
          modelName: modelPhrase(modal.persona.model, snapshot?.models, snapshot?.defaultModel),
          workspaces,
          defaultWorkspacePath: chosenWorkspace?.workspacePath || snapshot?.defaultWorkspace || "",
          busy: actionBusy,
          onClose: () => setModal(null),
          onSubmit: async (payload) => {
            setActionBusy(true);
            try {
              const res = await callApi<{ state?: AgentsStateSnapshot }>("/schedule", {
                method: "POST",
                headers: MUTATION_HEADERS,
                body: JSON.stringify({ id: modal.persona.id, ...payload }),
              });
              if (res.state) applySnapshot(res.state);
              setModal(null);
              setNotice({
                kind: "ok",
                text: `Scheduled "${payload.title}" for ${modal.persona.name}.`,
              });
            } finally {
              setActionBusy(false);
            }
          },
        })
      : null,

    modal?.type === "delete"
      ? h(Modal, {
          open: true,
          tone: "warning",
          onClose: () => {
            if (!actionBusy) setModal(null);
          },
          title: `Delete persona "${modal.persona.name}"?`,
          closeLabel: "Close",
          description:
            "Removes this persona from the mode menu. Schedules that use it stop working. Workspaces, sandboxes, and files stay as they are.",
          footer: h(
            "div",
            { className: "dsh-ag-modal-actions" },
            h(
              Button,
              { variant: "outline", disabled: actionBusy, onClick: () => setModal(null) },
              "Cancel"
            ),
            h(
              Button,
              {
                variant: "outline",
                className: "dsh-ag-delete-btn",
                disabled: actionBusy,
                onClick: () => void handleDelete(modal.persona),
              },
              actionBusy ? "Deleting…" : "Delete persona"
            )
          ),
        })
      : null
  );
}

// --- Client Plugin Entry ---

export const name = "dsh-openshell-agents-client";
export const inject = ["slots", "locale"];

export function apply(ctx: ClientContext): void {
  ensureStyles();

  const registerLocale = () =>
    ctx.locale?.register?.(NS, {
      en: { title: "Agents" },
      zh: { title: "智能体" },
    });

  if (typeof ctx.effect === "function") {
    ctx.effect(() => registerLocale(), "dsh-openshell-agents: locale");
  } else {
    registerLocale();
  }

  let uiWorkspaceService: UiWorkspaceServiceLike | undefined;
  let layoutService: LayoutServiceLike | undefined;

  if (typeof ctx.inject === "function") {
    try {
      ctx.inject(["uiWorkspace"], (scope: any) => {
        uiWorkspaceService = scope?.uiWorkspace;
        return () => {
          if (uiWorkspaceService === scope?.uiWorkspace) uiWorkspaceService = undefined;
        };
      });
    } catch {
      /* optional */
    }
    try {
      ctx.inject(["layout"], (scope: any) => {
        layoutService = scope?.layout;
        return () => {
          if (layoutService === scope?.layout) layoutService = undefined;
        };
      });
    } catch {
      /* optional */
    }

    // Native Workspace "..." / right-click Context Menu integration!
    try {
      ctx.inject(["contextMenus"], (scope: any) => {
        const menus = scope?.contextMenus;
        if (!menus?.register) return;
        const unregister = menus.register({
          id: "dsh-openshell-agents:workspace",
          target: "workspace",
          order: 25,
          resolve: (target: WorkspaceContextMenuTarget) => {
            ensureCacheFresh();
            const ws =
              cachedSnapshot?.workspaces?.find((w) => w.workspaceId === target.workspaceId) ??
              cachedSnapshot?.workspaces?.find((w) => w.workspacePath === target.path);
            return [
              {
                id: "dsh-os-workspace-sandbox",
                label: ws && ws.syncStatus === "error" ? "Sandbox settings (file sync failed)…" : "Sandbox settings…",
                separatorBefore: true,
                run: () =>
                  openGlobalOverlay({
                    type: "workspace-sandbox",
                    workspaceId: target.workspaceId,
                    workspacePath: target.path,
                    title: target.displayTitle,
                  }),
              },
              {
                id: "dsh-os-workspace-team",
                label: "Start team chat…",
                run: () =>
                  openGlobalOverlay({
                    type: "team",
                    workspaceId: target.workspaceId,
                    workspacePath: target.path,
                    workspaceTitle: target.displayTitle,
                  }),
              },
            ];
          },
        });
        return () => {
          try {
            unregister?.();
          } catch {
            /* ignore */
          }
        };
      });
    } catch {
      /* optional */
    }
  }

  const openSession = (sessionId: string) => {
    if (uiWorkspaceService && typeof uiWorkspaceService.openSession === "function") {
      uiWorkspaceService.openSession(sessionId);
      return;
    }
    if (layoutService && typeof layoutService.selectPanel === "function") {
      layoutService.selectPanel(null);
    }
  };

  const startPersonaDraft = (presetId: string, workspaceId?: string): boolean => {
    if (uiWorkspaceService && typeof uiWorkspaceService.startSession === "function") {
      try {
        uiWorkspaceService.startSession(workspaceId, {
          clearPreviousDraft: false,
          agentPreset: presetId,
        });
        layoutService?.selectPanel?.(null);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  };

  const openPluginsPanel = () => {
    if (layoutService && typeof layoutService.selectPanel === "function") {
      layoutService.selectPanel("plugins");
    }
  };

  const mountMainPanel = () =>
    ctx.slots?.register(
      { name: "main", key: PANEL_ID, locale: NS },
      () => h(AgentsPanel, { openSession, startPersonaDraft, openPluginsPanel })
    );

  const mountSidebarEntry = () =>
    ctx.slots?.register(
      {
        name: "sidebar.panellist",
        id: PANEL_ID,
        order: PANEL_ORDER,
        label: () => ctx.locale?.bind?.(NS)?.("title") || "Agents",
        locale: NS,
      },
      (ownerProps?: { size?: number }) =>
        h(IconAgentPresetOutlineRegular, {
          size: typeof ownerProps?.size === "number" ? ownerProps.size : 16,
        })
    );

  const mountOverlay = () =>
    ctx.slots?.register(
      { name: "shell.overlay", id: "dsh-openshell-agents.overlay", locale: NS },
      () => h(GlobalOverlayHost, { openSession, openPluginsPanel })
    );

  const mountComposerPermission = () =>
    ctx.slots?.register(
      {
        name: "conversation.input.permission",
        priority: 10,
        locale: NS,
      },
      (slotProps: any) => h(OpenShellComposerPermission, slotProps)
    );

  const mountHeroOption = () =>
    ctx.slots?.register(
      {
        name: "conversation.hero.options",
        id: "dsh-openshell-hero",
        order: 10,
        locale: NS,
      },
      (slotProps: any) => h(OpenShellHeroChip, slotProps)
    );

  const mountEnvironmentRow = () =>
    ctx.slots?.register(
      {
        name: "conversation.session.panel.environment.row",
        id: "dsh-openshell-sandbox",
        order: 10,
        locale: NS,
      },
      (slotProps: any) => h(SandboxEnvironmentRow, slotProps)
    );

  const mountSidebarRowLeading = () =>
    ctx.slots?.register(
      {
        name: "sidebar.session.row.leading",
        id: "dsh-openshell-row-icon",
        order: 10,
        locale: NS,
      },
      (ownerProps?: { sessionId?: string }) =>
        h(SidebarSessionLeadingIcon, { sessionId: ownerProps?.sessionId })
    );

  const mountSidebarRowHover = () =>
    ctx.slots?.register(
      {
        name: "sidebar.session.row.hover",
        id: "dsh-openshell-row-hover",
        order: 10,
        locale: NS,
      },
      (ownerProps?: { sessionId?: string }) =>
        h(SidebarSessionHoverInfo, { sessionId: ownerProps?.sessionId })
    );

  if (typeof ctx.slots?.inject === "function") {
    ctx.slots.inject("main", mountMainPanel);
    ctx.slots.inject("sidebar.panellist", mountSidebarEntry);
    ctx.slots.inject("shell.overlay", mountOverlay);
    ctx.slots.inject("conversation.input.permission", mountComposerPermission);
    ctx.slots.inject("conversation.hero.options", mountHeroOption);
    ctx.slots.inject("conversation.session.panel.environment.row", mountEnvironmentRow);
    ctx.slots.inject("sidebar.session.row.leading", mountSidebarRowLeading);
    ctx.slots.inject("sidebar.session.row.hover", mountSidebarRowHover);
  } else {
    mountMainPanel();
    mountSidebarEntry();
    mountOverlay();
    mountComposerPermission();
    mountHeroOption();
    mountEnvironmentRow();
    mountSidebarRowLeading();
    mountSidebarRowHover();
  }
}
