import * as React from "react";
import {
  Button,
  IconAgentPresetOutlineRegular,
  IconChevronDownOutlineRegular,
  IconClockOutlineRegular,
  IconCloseOutlineRegular,
  IconDownloadOutlineRegular,
  IconEllipsisOutlineRegular,
  IconNewChatOutlineRegular,
  IconPauseOutlineRegular,
  IconPlayOutlineRegular,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconRightUpOutlineRegular,
  IconSearchOutlineRegular,
  IconSparkleRegular,
  IconTrashOutlineRegular,
  IconUploadOutlineRegular,
  IconUsersOutlineRegular,
  Input,
  Menu,
  MenuItemButton,
  Modal,
  Switch,
  Tooltip,
} from "@deepseek-ai/dsh-client-ui-primitives";
import type {
  AgentDefinition,
  AgentLifecycleAction,
  AgentsStateSnapshot,
  AgentView,
  CreateAgentInput,
  CreateTeamChatInput,
  McpAccessMode,
  McpApprovalMode,
  McpServerSummary,
  NetworkAccessMode,
  NetworkPreset,
  ScheduleTimingInput,
  SessionAgentIdentity,
} from "./types.js";

const h = React.createElement;

const PANEL_ID = "agents";
const PANEL_ORDER = -10;
const NS = "dsh-openshell-agents";
const STYLE_ID = "dsh-os-agents-ui-style-v40";
const API_PREFIX = "/api/dsh-openshell-agents";
const PRESET_PREFIX = "agent:";
const MUTATION_HEADERS: Record<string, string> = {
  "content-type": "application/json",
  "x-dsh-openshell-agents": "1",
};

interface ClientContext {
  slots?: {
    register(meta: Record<string, unknown>, render: (...args: any[]) => React.ReactNode): (() => void) | void;
    inject?(slotName: string, callback: () => (() => void) | void): (() => void) | void;
  };
  locale?: {
    register?(ns: string, dict: Record<string, Record<string, string>>): (() => void) | void;
    bind?(ns: string): (key: string) => string;
  };
  effect?(callback: () => void | (() => void), label?: string): (() => void) | void;
  inject?(deps: readonly string[], callback: (scope: any) => void | (() => void)): (() => void) | void;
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

.dsh-ag-heading{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:16px;padding-top:28px;margin-bottom:24px}
[data-platform="darwin"] .dsh-ag-heading{padding-top:calc(28px + var(--dsh-frame-top-clearance,0px))}
.dsh-ag-heading h1{flex:0 1 auto;min-width:0;max-width:100%;margin:0;font-size:20px;line-height:28px;font-weight:500}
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
.dsh-ag-page button.dsh-ag-row-dim .dsh-ag-row-title{color:var(--dsw-alias-label-tertiary)}
.dsh-ag-page button.dsh-ag-row-dim .dsh-ag-row-summary{color:var(--dsw-alias-label-caption)}
@media (hover:hover){.dsh-ag-page .dsh-ag-row-item:hover button.dsh-ag-row-dim .dsh-ag-row-title,.dsh-ag-page button.dsh-ag-row-dim:hover .dsh-ag-row-title{color:inherit}.dsh-ag-page .dsh-ag-row-item:hover button.dsh-ag-row-dim .dsh-ag-row-summary,.dsh-ag-page button.dsh-ag-row-dim:hover .dsh-ag-row-summary{color:var(--dsw-alias-label-tertiary)}}
.dsh-ag-page button.dsh-ag-row-dim.dsh-ag-row-selected .dsh-ag-row-title{color:inherit}
.dsh-ag-page button.dsh-ag-row-dim.dsh-ag-row-selected .dsh-ag-row-summary{color:var(--dsw-alias-label-tertiary)}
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
.dsh-ag-rule-row-stack{flex-direction:column;align-items:stretch;gap:8px;padding:10px 0}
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
.dsh-ag-select-menu-wrap{display:flex;width:100%}
.dsh-ag-select-btn{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;height:36px;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13.5px;line-height:20px;text-align:left;cursor:pointer;outline:none;transition:border-color 0.15s,background 0.15s}
@media (hover:hover){.dsh-ag-select-btn:not(:disabled):hover{border-color:var(--dsw-alias-border-l2)}}
.dsh-ag-select-btn:focus-visible,.dsh-ag-select-btn[aria-expanded="true"]{border-color:var(--dsw-alias-state-business-primary)}
.dsh-ag-select-btn:disabled{opacity:0.5;cursor:not-allowed}
.dsh-ag-select-btn-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ag-select-btn > svg{flex:none;color:var(--dsw-alias-label-tertiary)}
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
.dsh-ag-instruction{box-sizing:border-box;display:block;width:100%;min-height:92px;margin:0;padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);outline:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13.5px;line-height:21px;resize:vertical;transition:border-color 0.15s}
@media (hover:hover){.dsh-ag-instruction:hover{border-color:var(--dsw-alias-border-l2)}}
.dsh-ag-instruction:focus{border-color:var(--dsw-alias-state-business-primary)}
.dsh-ag-instruction::placeholder{color:var(--dsw-alias-label-tertiary)}
.dsh-ag-save-footer{display:flex;flex-wrap:wrap;flex-shrink:0;align-items:center;justify-content:flex-end;gap:8px;padding:16px var(--detail-gutter);border-top:0.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-base)}
.dsh-ag-save-footer > button{height:32px;font-size:13px}
.dsh-ag-save-err{flex:1;min-width:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}

.dsh-ag-log-toolbar{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}
.dsh-ag-logbox{margin:0;padding:12px 14px;border-radius:var(--dsw-radius-lg);border:0.5px solid var(--dsw-alias-border-l3);background:var(--dsw-specific-sidebar-fill);color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:18px;max-height:65vh;overflow:auto;white-space:pre-wrap;word-break:break-word}

[role="dialog"].dsh-ag-modal-dialog{width:min(520px,100%);max-height:100%}
.dsh-ag-modal-content{min-height:0;overflow-y:auto;overscroll-behavior:contain;--dsh-scrollbar-width:9px;--dsh-scrollbar-thumb-border:2px}
.dsh-ag-modal-form{display:grid;gap:16px}
.dsh-ag-modal-actions{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px}
.dsh-ag-modal-actions button.dsh-ag-delete-btn{color:var(--dsw-alias-state-error-primary);--dsh-button-outline-color:var(--dsw-alias-state-error-primary)}
.dsh-ag-check-row{display:flex;align-items:flex-start;gap:10px;cursor:pointer;font-size:13.5px;line-height:20px}
.dsh-ag-check-row input{margin-top:3px}
.dsh-ag-roster-box{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:var(--dsw-radius-lg);border:0.5px solid var(--dsw-alias-border-l3)}
.dsh-ag-day-pills{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px;padding:4px 0}
.dsh-ag-day-pills button{min-width:38px;padding:0 8px}

.dsh-ag-env-row{cursor:pointer}
.dsh-ag-env-place{display:flex;flex-wrap:wrap;align-items:baseline;min-width:0;height:1lh;overflow:hidden;white-space:nowrap}
.dsh-ag-env-name{flex:0 1 auto;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;font-weight:500}
.dsh-ag-env-detail{flex:1 1 0;min-width:4em;overflow:hidden;color:var(--dsw-alias-label-tertiary);text-overflow:ellipsis}
.dsh-ag-env-detail::before{padding:0 4px;content:"·"}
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

// Shared reactive cache so Environment row & sidebar session rows stay synchronized.
let cachedAgents: AgentView[] = [];
let cachedSessionMap: Record<string, SessionAgentIdentity> = {};
let cacheFetchedAt = 0;
let cacheInFlight: Promise<void> | null = null;
const cacheListeners = new Set<() => void>();

function notifyCache(): void {
  for (const fn of cacheListeners) {
    try { fn(); } catch { /* ignore */ }
  }
}

function updateCacheFromSnapshot(snap: AgentsStateSnapshot | undefined): void {
  if (!snap) return;
  cachedAgents = snap.agents ?? [];
  cachedSessionMap = snap.sessionMap ?? {};
  cacheFetchedAt = Date.now();
  notifyCache();
}

function ensureCacheFresh(force = false): void {
  if (cacheInFlight) return;
  if (!force && cacheFetchedAt > 0 && Date.now() - cacheFetchedAt < 12_000) return;
  cacheInFlight = callApi<AgentsStateSnapshot>("/state")
    .then((snap) => updateCacheFromSnapshot(snap))
    .catch(() => {})
    .finally(() => {
      cacheInFlight = null;
    });
}

function useAgentsCache(active = true): { agents: AgentView[]; sessionMap: Record<string, SessionAgentIdentity> } {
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
  return { agents: cachedAgents, sessionMap: cachedSessionMap };
}

function agentIdFromPreset(presetId: unknown): string | undefined {
  if (typeof presetId !== "string" || !presetId.startsWith(PRESET_PREFIX)) return undefined;
  const slug = presetId.slice(PRESET_PREFIX.length).trim();
  return slug || undefined;
}

function statusText(status: AgentView["status"]): string {
  switch (status) {
    case "ready": return "Running";
    case "sleeping": return "Sleeping";
    case "stopped": return "Stopped";
    case "creating": return "Starting…";
    case "not-created": return "Idle";
    default: return "Needs attention";
  }
}

function networkShortLabel(agent: Pick<AgentDefinition, "networkPreset" | "networkAccess" | "customDomains">): string {
  if (agent.networkPreset === "offline") return "Offline";
  const suffix = agent.networkAccess === "read-only" ? " · Read-only" : "";
  if (agent.networkPreset === "dev") return `Dev packages${suffix}`;
  if (agent.networkPreset === "research") return `Dev + Research${suffix}`;
  return `Custom (${agent.customDomains.length})${suffix}`;
}

function formatShortDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

const STARTER_TEMPLATES: readonly {
  key: string;
  title: string;
  description: string;
  meta: string;
  draft: Partial<CreateAgentInput>;
}[] = [
  {
    key: "research",
    title: "Research Coder",
    description: "Full-stack coding and technical research with GitHub, npm, PyPI, Go, arXiv, and documentation access.",
    meta: "Dev + Research · Auto-approve · 2 vCPU",
    draft: {
      name: "Research Coder",
      description: "Full-stack coding and technical research agent with GitHub, package registries, and documentation access.",
      instructions:
        "Work methodically inside /workspace. Prefer reproducible scripts, verify builds and tests before reporting back, and keep deliverables neatly organized.",
      networkPreset: "research",
      networkAccess: "full",
      autoApprove: true,
    },
  },
  {
    key: "offline",
    title: "Offline Analyst",
    description: "Air-gapped Python and Go code/data analysis with zero outbound network access from the workspace.",
    meta: "Offline · Auto-approve · 2 vCPU",
    draft: {
      name: "Offline Analyst",
      description: "Air-gapped Python and Go data and code analysis agent with zero outbound network access.",
      instructions:
        "Analyze files uploaded to /workspace completely offline. Produce clear, verifiable reports and scripts without relying on external network calls.",
      networkPreset: "offline",
      autoApprove: true,
    },
  },
];

// Native Environment card row in the right sidebar (replaces "This computer" when a session runs in OpenShell).
function SandboxEnvironmentRow(props: {
  sessionId?: string;
  useProjection?: (key: string) => any;
  openAgentsPanel: () => void;
}) {
  ensureStyles();
  const envSel = typeof props.useProjection === "function"
    ? props.useProjection("workingDirectoryEnvironment")
    : undefined;
  const presetId = typeof props.useProjection === "function"
    ? props.useProjection("agentPreset")
    : undefined;
  const { agents, sessionMap } = useAgentsCache(true);

  const presetAgentId = agentIdFromPreset(presetId);
  const mapped = props.sessionId ? sessionMap[props.sessionId] : undefined;
  const envHost = typeof envSel?.id === "string" && envSel.id ? envSel.id : undefined;

  // If the session explicitly switched back to a non-agent preset and has no active remote tool environment, yield to "This computer".
  if (!envHost && !presetAgentId) return null;

  const matched =
    (envHost ? agents.find((a) => a.sandboxName === envHost) : undefined) ??
    (presetAgentId ? agents.find((a) => a.id === presetAgentId) : undefined) ??
    (mapped ? agents.find((a) => a.id === mapped.agentId) : undefined);

  const sandboxName = envHost || matched?.sandboxName || mapped?.sandboxName || (presetAgentId ? `ag-${presetAgentId.slice(0, 16)}` : "");
  if (!sandboxName) return null;

  const agentName = matched?.name || mapped?.agentName || "OpenShell Agent";
  const cwd = typeof envSel?.cwd === "string" && envSel.cwd ? envSel.cwd : "/workspace";

  const tipLines = [
    `OpenShell sandbox: ${sandboxName}`,
    `Agent: ${agentName}${matched?.id ? ` (@${matched.id})` : ""}`,
    `Directory: ${cwd}`,
    "Click to manage in Agents",
  ];

  return h(
    "div",
    {
      "data-session-panel-row": "",
      "data-session-panel-environment": "",
      className: "dsh-ag-env-row",
      role: "button",
      tabIndex: 0,
      title: tipLines.join("\n"),
      onClick: () => props.openAgentsPanel(),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          props.openAgentsPanel();
        }
      },
    } as any,
    h(
      "span",
      { "data-row-part": "body" },
      h("span", { "data-row-part": "icon", "aria-hidden": "true" }, h(SandboxCubeIcon, { size: 16 })),
      h(
        "span",
        { "data-row-part": "content" },
        h(
          "span",
          { className: "dsh-ag-env-place" },
          h("span", { className: "dsh-ag-env-name" }, sandboxName),
          h("span", { className: "dsh-ag-env-detail" }, cwd)
        )
      )
    )
  );
}

function SidebarSessionLeadingIcon(props: { sessionId?: string }) {
  ensureStyles();
  const { sessionMap } = useAgentsCache(true);
  const info = props.sessionId ? sessionMap[props.sessionId] : undefined;
  if (!info) return null;
  return h(
    "span",
    {
      className: "dsh-ag-row-lead",
      title: `${info.agentName} · ${info.sandboxName}`,
      "aria-label": `Agent: ${info.agentName}`,
    },
    h(IconAgentPresetOutlineRegular, { size: 13 })
  );
}

function SidebarSessionHoverInfo(props: { sessionId?: string }) {
  ensureStyles();
  const { sessionMap } = useAgentsCache(true);
  const info = props.sessionId ? sessionMap[props.sessionId] : undefined;
  if (!info) return null;
  return h(
    "div",
    { className: "dsh-ag-row-hover" },
    h(SandboxCubeIcon, { size: 12 }),
    h("span", null, `${info.agentName} · ${info.sandboxName}`)
  );
}

type StatusFilter = "all" | "running" | "idle";
type DetailTab = "overview" | "config" | "activity";
type ActiveModal =
  | null
  | { type: "run"; agent: AgentView }
  | { type: "schedule"; agent: AgentView }
  | { type: "sync"; agent: AgentView }
  | { type: "delete"; agent: AgentView }
  | { type: "team" };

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

function FieldSelect(props: {
  ariaLabel: string;
  value: string;
  options: readonly SelectOption[];
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const current = props.options.find((o) => o.value === props.value)?.label ?? props.value;
  const items = React.useMemo(() => renderSelectMenuItems(props.options), [props.options]);

  return h(Menu, {
    className: "dsh-ag-select-menu-wrap",
    listClassName: "dsh-ag-select-list",
    open: open && !props.disabled,
    onClose: () => setOpen(false),
    align: "start",
    portal: true,
    minWidthFromAnchor: true,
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
        className: "dsh-ag-select-btn",
        disabled: props.disabled,
        "aria-label": props.ariaLabel,
        "aria-haspopup": "menu",
        "aria-expanded": open && !props.disabled,
        onClick: () => setOpen((v) => !v),
      },
      h("span", { className: "dsh-ag-select-btn-text" }, current),
      h(IconChevronDownOutlineRegular, { size: 14 })
    ),
  });
}

const NETWORK_PRESET_OPTIONS: readonly SelectOption[] = [
  { value: "offline", label: "Offline", description: "Blocks all outbound network connections from /workspace" },
  { value: "dev", label: "Dev packages", description: "GitHub, npm, PyPI, and Go proxy" },
  { value: "research", label: "Dev + Research", description: "Dev packages plus arXiv, Wikipedia, Hugging Face, and docs" },
  { value: "custom", label: "Custom allowlist", description: "Restrict outbound traffic to your listed domains" },
];

const NETWORK_ACCESS_OPTIONS: readonly SelectOption[] = [
  { value: "full", label: "Full HTTPS", description: "All HTTP methods to allowed domains" },
  { value: "read-only", label: "Read-only (GET/HEAD)", description: "Blocks POST, PUT, PATCH, and DELETE requests" },
];

const CPU_OPTIONS: readonly SelectOption[] = [
  { value: "1", label: "1 vCPU" },
  { value: "2", label: "2 vCPU" },
  { value: "4", label: "4 vCPU" },
  { value: "6", label: "6 vCPU" },
];

const MEMORY_OPTIONS: readonly SelectOption[] = [
  { value: "2048", label: "2 GB" },
  { value: "4096", label: "4 GB" },
  { value: "8192", label: "8 GB" },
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
    label: "Direct agent session",
    description: "Reuses one dedicated session and retains context between runs",
  },
  {
    value: "fresh",
    label: "Fresh session per run",
    description: "Starts a clean session each trigger and delegates via invoke_sandbox_agent",
  },
];

const MCP_ACCESS_OPTIONS: readonly SelectOption[] = [
  { value: "none", label: "None", description: "No access to host MCP connectors" },
  { value: "selected", label: "Selected servers", description: "Only the host MCP servers checked below" },
  { value: "all", label: "All servers", description: "Every enabled host MCP server configured in DSH" },
];

const MCP_APPROVAL_OPTIONS: readonly SelectOption[] = [
  { value: "ask", label: "Ask before each call", description: "Confirms external MCP calls even if workspace tools auto-approve" },
  { value: "auto", label: "Auto-approve", description: "Runs delegated host MCP calls without prompting" },
];

function mcpSummaryText(agent: Pick<AgentDefinition, "mcpAccess" | "mcpServers" | "mcpApproval">): string {
  if (agent.mcpAccess === "none") return "None";
  const appr = agent.mcpApproval === "auto" ? "Auto-approve" : "Ask";
  if (agent.mcpAccess === "all") return `All servers · ${appr}`;
  if (agent.mcpServers.length === 0) return "None selected";
  const names = agent.mcpServers.length <= 2 ? agent.mcpServers.join(", ") : `${agent.mcpServers.length} servers`;
  return `${names} · ${appr}`;
}

function mcpRowChip(agent: Pick<AgentDefinition, "mcpAccess" | "mcpServers">): string | null {
  if (agent.mcpAccess === "none") return null;
  if (agent.mcpAccess === "all") return "MCP: all";
  if (agent.mcpServers.length === 0) return null;
  if (agent.mcpServers.length === 1) return `MCP: ${agent.mcpServers[0]}`;
  return `MCP: ${agent.mcpServers.length} servers`;
}

function AgentConfigForm(props: {
  mode: "create" | "edit";
  initial?: Partial<CreateAgentInput> | AgentView;
  providers: string[];
  mcpServers: McpServerSummary[];
  busy: boolean;
  openPluginsPanel: () => void;
  onCancel: () => void;
  onSubmit: (payload: CreateAgentInput & { id?: string }) => Promise<void>;
}) {
  const init = props.initial as Partial<AgentView> | undefined;
  const resetKey = props.mode === "edit" ? `${init?.id ?? ""}:${init?.updatedAt ?? ""}` : JSON.stringify(init ?? {});

  const [name, setName] = React.useState(init?.name ?? "");
  const [id, setId] = React.useState(init?.id ?? "");
  const [description, setDescription] = React.useState(init?.description ?? "");
  const [instructions, setInstructions] = React.useState(init?.instructions ?? "");
  const [networkPreset, setNetworkPreset] = React.useState<NetworkPreset>(init?.networkPreset ?? "dev");
  const [networkAccess, setNetworkAccess] = React.useState<NetworkAccessMode>(init?.networkAccess ?? "full");
  const [domainsText, setDomainsText] = React.useState((init?.customDomains ?? []).join("\n"));
  const [autoApprove, setAutoApprove] = React.useState(init?.autoApprove !== false);
  const [mcpAccess, setMcpAccess] = React.useState<McpAccessMode>(init?.mcpAccess ?? "none");
  const [selectedMcpServers, setSelectedMcpServers] = React.useState<string[]>(init?.mcpServers ?? []);
  const [mcpApproval, setMcpApproval] = React.useState<McpApprovalMode>(init?.mcpApproval ?? "ask");
  const [hostSyncPath, setHostSyncPath] = React.useState(init?.hostSyncPath ?? "");
  const [selectedProviders, setSelectedProviders] = React.useState<string[]>(init?.providers ?? []);
  const [cpu, setCpu] = React.useState(init?.cpu ?? 2);
  const [memoryMb, setMemoryMb] = React.useState(init?.memoryMb ?? 4096);
  const [startNow, setStartNow] = React.useState(props.mode === "create");
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setName(init?.name ?? "");
    setId(init?.id ?? "");
    setDescription(init?.description ?? "");
    setInstructions(init?.instructions ?? "");
    setNetworkPreset(init?.networkPreset ?? "dev");
    setNetworkAccess(init?.networkAccess ?? "full");
    setDomainsText((init?.customDomains ?? []).join("\n"));
    setAutoApprove(init?.autoApprove !== false);
    setMcpAccess(init?.mcpAccess ?? "none");
    setSelectedMcpServers(init?.mcpServers ?? []);
    setMcpApproval(init?.mcpApproval ?? "ask");
    setHostSyncPath(init?.hostSyncPath ?? "");
    setSelectedProviders(init?.providers ?? []);
    setCpu(init?.cpu ?? 2);
    setMemoryMb(init?.memoryMb ?? 4096);
    setStartNow(props.mode === "create");
    setError(null);
  }, [resetKey, props.mode]);

  const toggleProvider = (provider: string) => {
    setSelectedProviders((prev) =>
      prev.includes(provider) ? prev.filter((p) => p !== provider) : [...prev, provider]
    );
  };

  const toggleMcpServer = (serverName: string) => {
    setSelectedMcpServers((prev) =>
      prev.includes(serverName) ? prev.filter((s) => s !== serverName) : [...prev, serverName]
    );
  };

  const mcpRoster = React.useMemo(() => {
    const byName = new Map<string, McpServerSummary>();
    for (const srv of props.mcpServers) byName.set(srv.name, srv);
    for (const saved of selectedMcpServers) {
      if (!byName.has(saved)) {
        byName.set(saved, { name: saved, state: "not-configured", toolCount: 0, configured: false });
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
    const customDomains = domainsText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await props.onSubmit({
        id: props.mode === "edit" ? init?.id : id.trim() || undefined,
        name: name.trim(),
        description: description.trim(),
        instructions: instructions.trim(),
        networkPreset,
        networkAccess,
        customDomains,
        providers: selectedProviders,
        autoApprove,
        mcpAccess,
        mcpServers: mcpAccess === "selected" ? selectedMcpServers : [],
        mcpApproval,
        hostSyncPath: hostSyncPath.trim() || undefined,
        cpu,
        memoryMb,
        startNow: props.mode === "create" ? startNow : undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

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
            placeholder: "Short summary shown in the New Session picker and teams",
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
            placeholder: "Optional persona, coding standards, research methodology, or reporting format…",
            value: instructions,
            onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setInstructions(e.target.value),
          })
        ),

        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", null, "Environment & policy"),
          h(
            "div",
            { className: "dsh-ag-rule-rows" },
            h(RuleSelectRow, {
              label: "Network access",
              value: networkPreset,
              options: NETWORK_PRESET_OPTIONS,
              onChange: (v) => setNetworkPreset(v as NetworkPreset),
            }),
            networkPreset !== "offline"
              ? h(RuleSelectRow, {
                  label: "Traffic mode",
                  value: networkAccess,
                  options: NETWORK_ACCESS_OPTIONS,
                  onChange: (v) => setNetworkAccess(v as NetworkAccessMode),
                })
              : null,
            h(
              "div",
              { className: "dsh-ag-rule-row" },
              h("span", { className: "dsh-ag-rule-label" }, "Auto-approve workspace tools"),
              h(Switch, {
                checked: autoApprove,
                onChange: setAutoApprove,
                label: "Auto-approve tool actions inside workspace",
              })
            ),
            h(RuleSelectRow, {
              label: "MCP access",
              value: mcpAccess,
              options: MCP_ACCESS_OPTIONS,
              onChange: (v) => setMcpAccess(v as McpAccessMode),
            }),
            mcpAccess !== "none"
              ? h(RuleSelectRow, {
                  label: "MCP tool approval",
                  value: mcpApproval,
                  options: MCP_APPROVAL_OPTIONS,
                  onChange: (v) => setMcpApproval(v as McpApprovalMode),
                })
              : null,
            h(RuleSelectRow, {
              label: "CPU",
              value: String(cpu),
              options: CPU_OPTIONS,
              onChange: (v) => setCpu(Number(v)),
            }),
            h(RuleSelectRow, {
              label: "Memory",
              value: String(memoryMb),
              options: MEMORY_OPTIONS,
              onChange: (v) => setMemoryMb(Number(v)),
            }),
            props.mode === "create"
              ? h(
                  "div",
                  { className: "dsh-ag-rule-row" },
                  h("span", { className: "dsh-ag-rule-label" }, "Prepare sandbox immediately"),
                  h(Switch, {
                    checked: startNow,
                    onChange: setStartNow,
                    label: "Prepare sandbox immediately",
                  })
                )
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
                    h("span", null, "No host MCP servers configured yet. Add official or custom MCP servers in Plugins → Connectors, then delegate them here."),
                    h(Button, { variant: "outline", size: "sm", onClick: props.openPluginsPanel }, "Open Connectors")
                  )
                : h(
                    "div",
                    { className: "dsh-ag-roster-box" },
                    mcpRoster.map((srv) => {
                      const detail = srv.state === "connected"
                        ? `${srv.toolCount} tool${srv.toolCount === 1 ? "" : "s"}`
                        : srv.state;
                      return h(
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
                          h("span", { className: "dsh-ag-mcp-meta" }, detail)
                        )
                      );
                    })
                  ),
              h("span", { className: "dsh-ag-field-hint" }, "MCP servers run on the host so credentials never enter the agent's sandbox.")
            )
          : null,

        networkPreset !== "offline"
          ? h(
              "div",
              { className: "dsh-ag-field" },
              h("label", null, networkPreset === "custom" ? "Allowed domains" : "Extra allowed domains (optional)"),
              h("textarea", {
                className: "dsh-ag-instruction",
                style: { minHeight: 68 },
                placeholder: "One per line or comma-separated, e.g. github.com, *.example.com",
                value: domainsText,
                onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setDomainsText(e.target.value),
              }),
              h("span", { className: "dsh-ag-field-hint" }, "Subdomain wildcards like *.example.com are supported; bare * is disallowed.")
            )
          : null,

        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", null, "Default host sync folder (optional)"),
          h(Input, {
            placeholder: "/home/bdubs/workspace/my-project",
            value: hostSyncPath,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setHostSyncPath(e.target.value),
          })
        ),

        props.providers.length > 0
          ? h(
              "div",
              { className: "dsh-ag-field" },
              h("label", null, "Credential providers"),
              h(
                "div",
                { className: "dsh-ag-roster-box" },
                props.providers.map((p) =>
                  h(
                    "label",
                    { key: p, className: "dsh-ag-check-row" },
                    h("input", {
                      type: "checkbox",
                      checked: selectedProviders.includes(p),
                      onChange: () => toggleProvider(p),
                    }),
                    h("span", null, p)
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
      h(Button, { variant: "outline", size: "sm", disabled: props.busy, onClick: props.onCancel }, "Cancel"),
      h(
        Button,
        { type: "submit", variant: "primary", size: "sm", disabled: props.busy },
        props.busy ? "Saving…" : props.mode === "create" ? "Create agent" : "Save changes"
      )
    )
  );
}

function AgentActivityTab(props: { agent: AgentView }) {
  const [logs, setLogs] = React.useState("Loading activity logs…");
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const data = await callApi<{ logs: string }>(`/logs?id=${encodeURIComponent(props.agent.id)}&tail=120`);
      setLogs(data.logs || "(No sandbox activity logs yet.)");
    } catch (err) {
      setLogs(`Unable to load logs: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [props.agent.id]);

  React.useEffect(() => {
    void load();
  }, [load]);

  return h(
    "div",
    { className: "dsh-ag-detail-scroll" },
    h(
      "div",
      { className: "dsh-ag-log-toolbar" },
      h("span", { className: "dsh-ag-section-title", style: { margin: 0 } }, `Sandbox logs · ${props.agent.sandboxName}`),
      h(
        Button,
        {
          variant: "outline",
          size: "sm",
          icon: h(IconRefreshOutlineRegular, { size: 13 }),
          disabled: loading,
          onClick: () => void load(),
        },
        loading ? "Refreshing…" : "Refresh"
      )
    ),
    h("pre", { className: "dsh-ag-logbox" }, logs)
  );
}

function RunTaskModal(props: {
  agent: AgentView;
  busy: boolean;
  onClose: () => void;
  onRun: (task: string, syncFromHost?: string) => Promise<void>;
}) {
  const [task, setTask] = React.useState("");
  const [syncFromHost, setSyncFromHost] = React.useState(props.agent.hostSyncPath ?? "");
  const [doSync, setDoSync] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const submit = async () => {
    if (!task.trim()) {
      setError("Describe the task to run.");
      return;
    }
    setError(null);
    try {
      await props.onRun(task.trim(), doSync && syncFromHost.trim() ? syncFromHost.trim() : undefined);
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
      onClose: () => { if (!props.busy) props.onClose(); },
      title: `Run task with ${props.agent.name}`,
      closeLabel: "Close",
      description: `Starts a tracked session inside ${props.agent.sandboxName} (/workspace) and runs immediately.`,
      footer: h(
        "div",
        { className: "dsh-ag-modal-actions" },
        h(Button, { variant: "outline", disabled: props.busy, onClick: props.onClose }, "Cancel"),
        h(Button, { variant: "primary", disabled: props.busy, onClick: () => void submit() }, props.busy ? "Starting…" : "Run & open session")
      ),
    },
    h(
      "div",
      { className: "dsh-ag-modal-form" },
      error ? h("div", { className: "dsh-ag-notice dsh-ag-notice-err", style: { margin: 0 } }, error) : null,
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Instructions"),
        h("textarea", {
          className: "dsh-ag-instruction",
          style: { minHeight: 112 },
          placeholder: "Describe what this agent should research, build, or verify in /workspace…",
          value: task,
          onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setTask(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-rule-rows" },
        h(
          "div",
          { className: "dsh-ag-rule-row" },
          h("span", { className: "dsh-ag-rule-label" }, "Upload host folder before starting"),
          h(Switch, { checked: doSync, onChange: setDoSync, label: "Upload host folder before starting" })
        )
      ),
      doSync
        ? h(
            "div",
            { className: "dsh-ag-field" },
            h("label", null, "Host folder path"),
            h(Input, {
              placeholder: "/home/bdubs/workspace/project",
              value: syncFromHost,
              onChange: (e: React.ChangeEvent<HTMLInputElement>) => setSyncFromHost(e.target.value),
            })
          )
        : null
    )
  );
}

function ScheduleModal(props: {
  agent: AgentView;
  busy: boolean;
  onClose: () => void;
  onSubmit: (payload: {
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

  const [title, setTitle] = React.useState(`${props.agent.name}: Routine task`);
  const [prompt, setPrompt] = React.useState("");
  const [kind, setKind] = React.useState<"every" | "daily" | "weekly" | "cron">("daily");
  const [everyMinutes, setEveryMinutes] = React.useState("60");
  const [dailyTime, setDailyTime] = React.useState("09:00");
  const [cronExpr, setCronExpr] = React.useState("0 9 * * 1-5");
  const [weekdays, setWeekdays] = React.useState<number[]>([1, 3, 5]);
  const [mode, setMode] = React.useState<"persistent" | "fresh">("persistent");
  const [error, setError] = React.useState<string | null>(null);

  const toggleDay = (d: number) => {
    setWeekdays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b)));
  };

  const submit = async () => {
    setError(null);
    if (!title.trim() || !prompt.trim()) {
      setError("Title and prompt are required.");
      return;
    }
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

    try {
      await props.onSubmit({ title: title.trim(), prompt: prompt.trim(), timing, mode });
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
      onClose: () => { if (!props.busy) props.onClose(); },
      title: `Schedule automation — ${props.agent.name}`,
      closeLabel: "Close",
      description: "Created tasks also appear in Automation tasks where you can pause, edit, or inspect delivery history.",
      footer: h(
        "div",
        { className: "dsh-ag-modal-actions" },
        h(Button, { variant: "outline", disabled: props.busy, onClick: props.onClose }, "Cancel"),
        h(Button, { variant: "primary", disabled: props.busy, onClick: () => void submit() }, props.busy ? "Creating…" : "Create task")
      ),
    },
    h(
      "div",
      { className: "dsh-ag-modal-form" },
      error ? h("div", { className: "dsh-ag-notice dsh-ag-notice-err", style: { margin: 0 } }, error) : null,
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Task title"),
        h(Input, {
          maxLength: 120,
          value: title,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setTitle(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Prompt"),
        h("textarea", {
          className: "dsh-ag-instruction",
          placeholder: "What should this agent check, build, summarize, or verify on each trigger?",
          value: prompt,
          onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setPrompt(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Schedule"),
        h(
          "div",
          { className: "dsh-ag-rule-rows" },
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
                  onChange: (e: React.ChangeEvent<HTMLInputElement>) => setEveryMinutes(e.target.value),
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
                    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setCronExpr(e.target.value),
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
                    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDailyTime(e.target.value),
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
            label: "Session mode",
            value: mode,
            options: SCHEDULE_MODE_OPTIONS,
            onChange: (v) => setMode(v as "persistent" | "fresh"),
          })
        )
      )
    )
  );
}

function SyncModal(props: {
  agent: AgentView;
  defaultWorkspace: string;
  busy: boolean;
  onClose: () => void;
  onSync: (direction: "upload" | "download", hostPath: string, sandboxPath: string) => Promise<void>;
}) {
  const [hostPath, setHostPath] = React.useState(props.agent.hostSyncPath || props.defaultWorkspace);
  const [sandboxPath, setSandboxPath] = React.useState("/workspace");
  const [error, setError] = React.useState<string | null>(null);

  const run = async (direction: "upload" | "download") => {
    setError(null);
    try {
      await props.onSync(direction, hostPath.trim(), sandboxPath.trim() || "/workspace");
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
      onClose: () => { if (!props.busy) props.onClose(); },
      title: `Sync files — ${props.agent.name}`,
      closeLabel: "Close",
      description: `Copy files between the host and ${props.agent.sandboxName}.`,
      footer: h(
        "div",
        { className: "dsh-ag-modal-actions" },
        h(
          Button,
          {
            variant: "outline",
            icon: h(IconDownloadOutlineRegular, { size: 14 }),
            disabled: props.busy,
            onClick: () => void run("download"),
          },
          props.busy ? "Working…" : "Download to host"
        ),
        h(
          Button,
          {
            variant: "primary",
            icon: h(IconUploadOutlineRegular, { size: 14 }),
            disabled: props.busy,
            onClick: () => void run("upload"),
          },
          props.busy ? "Working…" : "Upload to sandbox"
        )
      ),
    },
    h(
      "div",
      { className: "dsh-ag-modal-form" },
      error ? h("div", { className: "dsh-ag-notice dsh-ag-notice-err", style: { margin: 0 } }, error) : null,
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Host folder path"),
        h(Input, {
          value: hostPath,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setHostPath(e.target.value),
        })
      ),
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Sandbox path"),
        h(Input, {
          value: sandboxPath,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setSandboxPath(e.target.value),
        })
      )
    )
  );
}

function TeamChatModal(props: {
  agents: AgentView[];
  busy: boolean;
  onClose: () => void;
  onStart: (payload: CreateTeamChatInput) => Promise<void>;
}) {
  const [title, setTitle] = React.useState("Agent Team");
  const [leadAgentId, setLeadAgentId] = React.useState<string>("");
  const [selectedMembers, setSelectedMembers] = React.useState<string[]>(() => props.agents.map((a) => a.id));
  const [goal, setGoal] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);

  const toggleMember = (id: string) => {
    setSelectedMembers((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const submit = async () => {
    setError(null);
    try {
      await props.onStart({
        title: title.trim() || "Agent Team",
        leadAgentId: leadAgentId || undefined,
        memberAgentIds: selectedMembers,
        goal: goal.trim() || undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const leadOptions = React.useMemo<SelectOption[]>(
    () => [
      { value: "", label: "Default workspace (host lead)", description: "Coordinates from host workspace" },
      ...props.agents.map((a) => ({
        value: a.id,
        label: a.name,
        description: `Runs inside ${a.sandboxName}`,
      })),
    ],
    [props.agents]
  );

  return h(
    Modal,
    {
      open: true,
      className: "dsh-ag-modal-dialog",
      contentClassName: "dsh-ag-modal-content",
      onClose: () => { if (!props.busy) props.onClose(); },
      title: "Start team chat",
      closeLabel: "Close",
      description:
        "Opens a native DSH Agent Teams session (Shared Tasks + subagents) briefed to coordinate your isolated specialist agents in parallel.",
      footer: h(
        "div",
        { className: "dsh-ag-modal-actions" },
        h(Button, { variant: "outline", disabled: props.busy, onClick: props.onClose }, "Cancel"),
        h(Button, { variant: "primary", disabled: props.busy, onClick: () => void submit() }, props.busy ? "Launching…" : "Launch team chat")
      ),
    },
    h(
      "div",
      { className: "dsh-ag-modal-form" },
      error ? h("div", { className: "dsh-ag-notice dsh-ag-notice-err", style: { margin: 0 } }, error) : null,
      h(
        "div",
        { className: "dsh-ag-field-row" },
        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", null, "Session title"),
          h(Input, {
            value: title,
            maxLength: 100,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setTitle(e.target.value),
          })
        ),
        h(
          "div",
          { className: "dsh-ag-field" },
          h("label", null, "Team lead"),
          h(FieldSelect, {
            ariaLabel: "Team lead",
            value: leadAgentId,
            options: leadOptions,
            onChange: setLeadAgentId,
          })
        )
      ),
      props.agents.length > 0
        ? h(
            "div",
            { className: "dsh-ag-field" },
            h("label", null, "Specialist roster (callable in parallel)"),
            h(
              "div",
              { className: "dsh-ag-roster-box" },
              props.agents.map((a) =>
                h(
                  "label",
                  { key: a.id, className: "dsh-ag-check-row" },
                  h("input", {
                    type: "checkbox",
                    checked: selectedMembers.includes(a.id),
                    onChange: () => toggleMember(a.id),
                  }),
                  h(
                    "span",
                    null,
                    h("span", { style: { fontWeight: 500 } }, a.name),
                    h("span", { className: "dsh-ag-field-hint dsh-ag-mono", style: { marginLeft: 8 } }, a.sandboxName),
                    a.description ? h("div", { className: "dsh-ag-field-hint" }, a.description) : null
                  )
                )
              )
            )
          )
        : null,
      h(
        "div",
        { className: "dsh-ag-field" },
        h("label", null, "Initial mission (optional)"),
        h("textarea", {
          className: "dsh-ag-instruction",
          placeholder: "Leave blank to start interactively, or enter a mission to launch immediately…",
          value: goal,
          onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setGoal(e.target.value),
        })
      )
    )
  );
}

function AgentsPanel(props: {
  openSession: (sessionId: string) => void;
  startAgentDraft: (presetId: string) => boolean;
  openPluginsPanel: () => void;
}) {
  ensureStyles();
  const [snapshot, setSnapshot] = React.useState<AgentsStateSnapshot | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [filter, setFilter] = React.useState<StatusFilter>("all");
  const [search, setSearch] = React.useState("");
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [detailTab, setDetailTab] = React.useState<DetailTab>("overview");
  const [createDraft, setCreateDraft] = React.useState<Partial<CreateAgentInput> | null>(null);
  const [createMenuOpen, setCreateMenuOpen] = React.useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = React.useState(false);
  const [detailMenuOpen, setDetailMenuOpen] = React.useState(false);
  const [modal, setModal] = React.useState<ActiveModal>(null);
  const [actionBusy, setActionBusy] = React.useState(false);
  const [chatBusyId, setChatBusyId] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const applySnapshot = (data: AgentsStateSnapshot | undefined) => {
    if (!data) return;
    setSnapshot(data);
    updateCacheFromSnapshot(data);
  };

  const refresh = React.useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await callApi<AgentsStateSnapshot>("/state");
      applySnapshot(data);
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  const agents = snapshot?.agents ?? [];
  const selectedAgent = React.useMemo(
    () => (selectedId ? agents.find((a) => a.id === selectedId) : undefined),
    [agents, selectedId]
  );

  React.useEffect(() => {
    if (selectedId && snapshot && !agents.some((a) => a.id === selectedId)) {
      setSelectedId(null);
    }
  }, [agents, selectedId, snapshot]);

  const filteredAgents = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return agents.filter((a) => {
      const isRunning = a.status === "ready" || a.status === "creating";
      if (filter === "running" && !isRunning) return false;
      if (filter === "idle" && isRunning) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.id.toLowerCase().includes(q) ||
        a.sandboxName.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q)
      );
    });
  }, [agents, filter, search]);

  const detailOpen = createDraft !== null || selectedAgent !== undefined;

  const closeDetail = () => {
    setCreateDraft(null);
    setSelectedId(null);
    setDetailMenuOpen(false);
  };

  const openCreate = (preset?: Partial<CreateAgentInput>) => {
    setCreateMenuOpen(false);
    setSelectedId(null);
    setCreateDraft(preset ?? {});
  };

  const handleStartChat = async (agent: AgentView) => {
    setNotice(null);
    // Prefer DSH's native draft creation with the Agent Preset preselected (no stray blank sessions!).
    if (props.startAgentDraft(agent.presetId)) {
      return;
    }
    setChatBusyId(agent.id);
    try {
      const data = await callApi<{ sessionId: string; state?: AgentsStateSnapshot }>("/chat", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({ id: agent.id }),
      });
      if (data.state) applySnapshot(data.state);
      props.openSession(data.sessionId);
    } catch (err) {
      setNotice({ kind: "err", text: `Could not open chat: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setChatBusyId(null);
    }
  };

  const handleCreate = async (payload: CreateAgentInput & { id?: string }) => {
    setActionBusy(true);
    try {
      const res = await callApi<{ agent: AgentDefinition; state: AgentsStateSnapshot }>("/create", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify(payload),
      });
      applySnapshot(res.state);
      setCreateDraft(null);
      setSelectedId(res.agent.id);
      setDetailTab("overview");
      setNotice({ kind: "ok", text: `Created ${res.agent.name}. It is now available in the New Session mode picker.` });
    } finally {
      setActionBusy(false);
    }
  };

  const handleUpdate = async (payload: CreateAgentInput & { id?: string }) => {
    setActionBusy(true);
    try {
      const res = await callApi<{ agent: AgentDefinition; state: AgentsStateSnapshot }>("/update", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify(payload),
      });
      applySnapshot(res.state);
      setDetailTab("overview");
      setNotice({ kind: "ok", text: `Saved changes to ${res.agent.name}.` });
    } finally {
      setActionBusy(false);
    }
  };

  const handleLifecycle = async (agent: AgentView, action: AgentLifecycleAction) => {
    setDetailMenuOpen(false);
    setActionBusy(true);
    setNotice(null);
    try {
      const res = await callApi<{ state: AgentsStateSnapshot }>("/lifecycle", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({ id: agent.id, action }),
      });
      applySnapshot(res.state);
      const verbs: Record<AgentLifecycleAction, string> = {
        wake: "woke up",
        sleep: "put to sleep",
        stop: "stopped",
        reset: "reset to a clean /workspace",
      };
      setNotice({ kind: "ok", text: `${agent.name} ${verbs[action]}.` });
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setActionBusy(false);
    }
  };

  const handleDelete = async (agent: AgentView) => {
    setActionBusy(true);
    try {
      const res = await callApi<{ state: AgentsStateSnapshot }>("/delete", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({ id: agent.id }),
      });
      applySnapshot(res.state);
      setModal(null);
      if (selectedId === agent.id) setSelectedId(null);
      setNotice({ kind: "ok", text: `Deleted ${agent.name}.` });
    } catch (err) {
      setNotice({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setActionBusy(false);
    }
  };

  const showStarters = !loading && agents.length === 0 && search.trim() === "";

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

    // Master list pane (exact Automation tasks proportions and rhythm)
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
            h("h1", null, "Agents"),
            h(
              "div",
              { className: "dsh-ag-creation-actions" },
              h(
                "span",
                { className: "dsh-ag-create-group", role: "group", "aria-label": "Create agent" },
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
                    "New agent"
                  ),
                  h(
                    MenuItemButton,
                    {
                      icon: h(IconUsersOutlineRegular, { size: 14 }),
                      disabled: agents.length === 0,
                      disabledReason: agents.length === 0 ? "Create at least one agent first" : undefined,
                      onSelect: () => {
                        setCreateMenuOpen(false);
                        setModal({ type: "team" });
                      },
                    },
                    "Start team chat"
                  ),
                  STARTER_TEMPLATES.map((tpl, idx) =>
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

          // Filter tabs (All / Running / Idle)
          h(
            "div",
            { className: "dsh-ag-filters" },
            h(
              "div",
              { className: "dsh-ag-filter-tabs", role: "group", "aria-label": "Filter agents by state" },
              (
                [
                  ["all", "All"],
                  ["running", "Running"],
                  ["idle", "Idle"],
                ] as const
              ).map(([value, label]) =>
                h(
                  "button",
                  {
                    key: value,
                    type: "button",
                    className: `dsh-ag-filter-tab${filter === value ? " dsh-ag-filter-tab-active" : ""}`,
                    "aria-pressed": filter === value,
                    onClick: () => setFilter(value),
                  },
                  label
                )
              )
            )
          ),

          // Search + overflow menu
          h(
            "div",
            { className: "dsh-ag-search-tools" },
            h(
              "div",
              { className: "dsh-ag-search-field" },
              h(Input, {
                type: "search",
                icon: h(IconSearchOutlineRegular, { size: 14 }),
                "aria-label": "Search agents",
                placeholder: "Search agents",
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
              h(
                MenuItemButton,
                {
                  icon: h(IconUsersOutlineRegular, { size: 14 }),
                  disabled: agents.length === 0,
                  onSelect: () => {
                    setMoreMenuOpen(false);
                    setModal({ type: "team" });
                  },
                },
                "Start team chat"
              )
            )
          ),

          // Subtle status / error notices
          snapshot && !snapshot.openshellHealthy
            ? h(
                "div",
                { className: "dsh-ag-notice dsh-ag-notice-err" },
                h("p", null, `Sandbox runtime needs attention: ${snapshot.openshellError || "service unreachable"}`)
              )
            : null,

          notice
            ? h(
                "div",
                { className: `dsh-ag-notice${notice.kind === "err" ? " dsh-ag-notice-err" : ""}` },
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

          // List / Empty / Starters
          h(
            "div",
            { className: "dsh-ag-list" },
            loading && !snapshot
              ? h("div", { className: "dsh-ag-empty", role: "status" }, h("h2", null, "Loading agents…"))
              : filteredAgents.length === 0
                ? h(
                    React.Fragment,
                    null,
                    h(
                      "div",
                      { className: "dsh-ag-empty", role: "status" },
                      h(IconAgentPresetOutlineRegular, { size: 24, className: "dsh-ag-empty-glyph" }),
                      h(
                        "h2",
                        null,
                        search.trim()
                          ? "No matching agents"
                          : filter === "running"
                            ? "No running agents"
                            : filter === "idle"
                              ? "No idle agents"
                              : "No agents yet"
                      ),
                      agents.length === 0
                        ? h(
                            Button,
                            { variant: "outline", className: "dsh-ag-empty-action", onClick: () => openCreate() },
                            "Create agent"
                          )
                        : null
                    ),
                    showStarters
                      ? h(
                          "div",
                          { className: "dsh-ag-recs" },
                          h("h3", { className: "dsh-ag-recs-heading" }, "Starter templates"),
                          h(
                            "ul",
                            { className: "dsh-ag-rec-grid" },
                            STARTER_TEMPLATES.map((tpl) =>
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
                    { className: "dsh-ag-list-rows", "aria-label": "Agents" },
                    filteredAgents.map((agent) => {
                      const isSelected = selectedId === agent.id && createDraft === null;
                      const isDim = agent.status !== "ready" && agent.status !== "creating";
                      return h(
                        "li",
                        { key: agent.id, className: "dsh-ag-row-item" },
                        h(
                          Button,
                          {
                            className: `dsh-ag-row${isSelected ? " dsh-ag-row-selected" : ""}${isDim ? " dsh-ag-row-dim" : ""}`,
                            "aria-expanded": isSelected,
                            onClick: () => {
                              setCreateDraft(null);
                              setSelectedId(agent.id);
                              setDetailTab("overview");
                            },
                          },
                          h(IconAgentPresetOutlineRegular, { className: "dsh-ag-row-glyph" }),
                          h(
                            "span",
                            { className: "dsh-ag-row-content" },
                            h("span", { className: "dsh-ag-row-title" }, agent.name),
                            h(
                              "span",
                              { className: "dsh-ag-row-summary" },
                              h("span", { className: "dsh-ag-meta" }, statusText(agent.status)),
                              h("span", { className: "dsh-ag-meta" }, h("span", { className: "dsh-ag-mono" }, agent.sandboxName)),
                              h("span", { className: "dsh-ag-meta" }, networkShortLabel(agent)),
                              h("span", { className: "dsh-ag-meta" }, agent.autoApprove ? "Auto-approve" : "Ask before edits"),
                              mcpRowChip(agent)
                                ? h("span", { className: "dsh-ag-meta" }, mcpRowChip(agent))
                                : null,
                              agent.schedules.length > 0
                                ? h(
                                    "span",
                                    { className: "dsh-ag-meta" },
                                    `${agent.schedules.length} schedule${agent.schedules.length === 1 ? "" : "s"}`
                                  )
                                : null
                            )
                          )
                        ),
                        h(
                          Tooltip,
                          { label: `Start chat with ${agent.name}`, side: "left", portal: true },
                          h(
                            Button,
                            {
                              variant: "ghost",
                              size: "sm",
                              className: "dsh-ag-row-quick",
                              disabled: chatBusyId === agent.id,
                              "aria-label": `Start chat with ${agent.name}`,
                              onClick: (e: React.MouseEvent) => {
                                e.stopPropagation();
                                void handleStartChat(agent);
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

    // Split right-hand Detail / Create Pane
    createDraft !== null
      ? h(
          "aside",
          { className: "dsh-ag-detail", "aria-label": "Create agent" },
          h(
            "div",
            { className: "dsh-ag-detail-bar" },
            h("h2", { className: "dsh-ag-create-title" }, "New agent"),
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
          h(AgentConfigForm, {
            mode: "create",
            initial: createDraft,
            providers: snapshot?.providers ?? [],
            mcpServers: snapshot?.mcpServers ?? [],
            busy: actionBusy,
            openPluginsPanel: props.openPluginsPanel,
            onCancel: closeDetail,
            onSubmit: handleCreate,
          })
        )
      : selectedAgent !== undefined
        ? h(
            "aside",
            { className: "dsh-ag-detail", "aria-label": selectedAgent.name },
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
                    ["activity", "Activity"],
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
                      { label: "Agent actions", side: "bottom", portal: true, disabled: detailMenuOpen },
                      h(
                        Button,
                        {
                          variant: "ghost",
                          size: "sm",
                          className: "dsh-ag-detail-icon-btn",
                          "aria-label": "Agent actions",
                          "aria-haspopup": "menu",
                          "aria-expanded": detailMenuOpen,
                          disabled: actionBusy,
                          onClick: () => setDetailMenuOpen((v) => !v),
                        },
                        h(IconEllipsisOutlineRegular, { size: 16 })
                      )
                    ),
                  },
                  selectedAgent.status === "ready"
                    ? h(
                        MenuItemButton,
                        {
                          icon: h(IconPauseOutlineRegular, { size: 14 }),
                          disabled: actionBusy,
                          onSelect: () => void handleLifecycle(selectedAgent, "sleep"),
                        },
                        "Put sandbox to sleep"
                      )
                    : h(
                        MenuItemButton,
                        {
                          icon: h(IconPlayOutlineRegular, { size: 14 }),
                          disabled: actionBusy,
                          onSelect: () => void handleLifecycle(selectedAgent, "wake"),
                        },
                        "Wake sandbox"
                      ),
                  h(
                    MenuItemButton,
                    {
                      icon: h(IconUploadOutlineRegular, { size: 14 }),
                      disabled: actionBusy,
                      onSelect: () => {
                        setDetailMenuOpen(false);
                        setModal({ type: "sync", agent: selectedAgent });
                      },
                    },
                    "Sync files…"
                  ),
                  h(
                    MenuItemButton,
                    {
                      icon: h(IconRefreshOutlineRegular, { size: 14 }),
                      disabled: actionBusy,
                      onSelect: () => void handleLifecycle(selectedAgent, "reset"),
                    },
                    "Reset /workspace"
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
                        setModal({ type: "delete", agent: selectedAgent });
                      },
                    },
                    "Delete agent"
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
                  h("h2", { className: "dsh-ag-detail-name" }, selectedAgent.name),
                  h(
                    "p",
                    { className: "dsh-ag-detail-sub" },
                    `${statusText(selectedAgent.status)} · ${selectedAgent.sandboxName} · ${selectedAgent.cpu} vCPU · ${Math.round(selectedAgent.memoryMb / 1024)} GB`
                  ),
                  selectedAgent.description
                    ? h("p", { className: "dsh-ag-detail-desc" }, selectedAgent.description)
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
                        disabled: chatBusyId === selectedAgent.id,
                        onClick: () => void handleStartChat(selectedAgent),
                      },
                      chatBusyId === selectedAgent.id ? "Opening…" : "Start chat"
                    ),
                    h(
                      Button,
                      {
                        variant: "outline",
                        size: "sm",
                        className: "dsh-ag-header-action",
                        icon: h(IconPlayOutlineRegular, { size: 14 }),
                        onClick: () => setModal({ type: "run", agent: selectedAgent }),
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
                        onClick: () => setModal({ type: "schedule", agent: selectedAgent }),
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
                      h("span", { className: "dsh-ag-rule-label" }, "Sandbox"),
                      h("span", { className: "dsh-ag-rule-val dsh-ag-mono" }, selectedAgent.sandboxName)
                    ),
                    h(
                      "div",
                      { className: "dsh-ag-rule-row" },
                      h("span", { className: "dsh-ag-rule-label" }, "Workspace"),
                      h("span", { className: "dsh-ag-rule-val dsh-ag-mono" }, "/workspace")
                    ),
                    h(
                      "div",
                      { className: "dsh-ag-rule-row" },
                      h("span", { className: "dsh-ag-rule-label" }, "Network"),
                      h("span", { className: "dsh-ag-rule-val" }, networkShortLabel(selectedAgent))
                    ),
                    h(
                      "div",
                      { className: "dsh-ag-rule-row" },
                      h("span", { className: "dsh-ag-rule-label" }, "Tool approval"),
                      h("span", { className: "dsh-ag-rule-val" }, selectedAgent.autoApprove ? "Auto-approve" : "Ask before edits")
                    ),
                    h(
                      "div",
                      { className: "dsh-ag-rule-row" },
                      h("span", { className: "dsh-ag-rule-label" }, "MCP connectors"),
                      h("span", { className: "dsh-ag-rule-val" }, mcpSummaryText(selectedAgent))
                    ),
                    h(
                      "div",
                      { className: "dsh-ag-rule-row" },
                      h("span", { className: "dsh-ag-rule-label" }, "New Session picker"),
                      h("span", { className: "dsh-ag-rule-val" }, selectedAgent.name)
                    )
                  ),

                  selectedAgent.recentSessions.length > 0
                    ? h(
                        "div",
                        { className: "dsh-ag-section" },
                        h("h3", { className: "dsh-ag-section-title" }, "Recent sessions"),
                        h(
                          "div",
                          { className: "dsh-ag-sub-rows" },
                          selectedAgent.recentSessions.map((s) =>
                            h(
                              Button,
                              {
                                key: s.sessionId,
                                className: "dsh-ag-sub-row",
                                onClick: () => props.openSession(s.sessionId),
                              },
                              h("span", { className: "dsh-ag-sub-row-title" }, s.title || s.sessionId),
                              h("span", { className: "dsh-ag-sub-row-meta" }, formatShortDate(s.createdAt) || s.kind),
                              h(IconRightUpOutlineRegular, { size: 13, style: { color: "var(--dsw-alias-label-tertiary)" } })
                            )
                          )
                        )
                      )
                    : null,

                  selectedAgent.schedules.length > 0
                    ? h(
                        "div",
                        { className: "dsh-ag-section" },
                        h("h3", { className: "dsh-ag-section-title" }, "Scheduled tasks"),
                        h(
                          "div",
                          { className: "dsh-ag-rule-rows" },
                          selectedAgent.schedules.map((sc) =>
                            h(
                              "div",
                              { key: sc.id, className: "dsh-ag-rule-row", title: sc.prompt },
                              h("span", { className: "dsh-ag-rule-label" }, sc.title || sc.id),
                              h("span", { className: "dsh-ag-rule-val" }, sc.status)
                            )
                          )
                        )
                      )
                    : null
                )
              : detailTab === "config"
                ? h(AgentConfigForm, {
                    mode: "edit",
                    initial: selectedAgent,
                    providers: snapshot?.providers ?? [],
                    mcpServers: snapshot?.mcpServers ?? [],
                    busy: actionBusy,
                    openPluginsPanel: props.openPluginsPanel,
                    onCancel: () => setDetailTab("overview"),
                    onSubmit: handleUpdate,
                  })
                : h(AgentActivityTab, { agent: selectedAgent })
          )
        : null,

    // Native modals for targeted secondary flows
    modal?.type === "run"
      ? h(RunTaskModal, {
          agent: modal.agent,
          busy: actionBusy,
          onClose: () => setModal(null),
          onRun: async (task, syncFromHost) => {
            setActionBusy(true);
            try {
              const res = await callApi<{ sessionId: string; state?: AgentsStateSnapshot }>("/run", {
                method: "POST",
                headers: MUTATION_HEADERS,
                body: JSON.stringify({ id: modal.agent.id, task, syncFromHost, wait: false }),
              });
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
      ? h(ScheduleModal, {
          agent: modal.agent,
          busy: actionBusy,
          onClose: () => setModal(null),
          onSubmit: async (payload) => {
            setActionBusy(true);
            try {
              const res = await callApi<{ state: AgentsStateSnapshot }>("/schedule", {
                method: "POST",
                headers: MUTATION_HEADERS,
                body: JSON.stringify({ id: modal.agent.id, ...payload }),
              });
              applySnapshot(res.state);
              setModal(null);
              setNotice({ kind: "ok", text: `Scheduled "${payload.title}" for ${modal.agent.name}.` });
            } finally {
              setActionBusy(false);
            }
          },
        })
      : null,

    modal?.type === "sync"
      ? h(SyncModal, {
          agent: modal.agent,
          defaultWorkspace: snapshot?.defaultWorkspace || "/home/bdubs/workspace",
          busy: actionBusy,
          onClose: () => setModal(null),
          onSync: async (direction, hostPath, sandboxPath) => {
            setActionBusy(true);
            try {
              await callApi("/sync", {
                method: "POST",
                headers: MUTATION_HEADERS,
                body: JSON.stringify({ id: modal.agent.id, direction, hostPath, sandboxPath }),
              });
              setModal(null);
              setNotice({
                kind: "ok",
                text: direction === "upload" ? `Uploaded ${hostPath} → ${sandboxPath}.` : `Downloaded ${sandboxPath} → ${hostPath}.`,
              });
            } finally {
              setActionBusy(false);
            }
          },
        })
      : null,

    modal?.type === "team"
      ? h(TeamChatModal, {
          agents,
          busy: actionBusy,
          onClose: () => setModal(null),
          onStart: async (payload) => {
            setActionBusy(true);
            try {
              const res = await callApi<{ sessionId: string; state?: AgentsStateSnapshot }>("/team-chat", {
                method: "POST",
                headers: MUTATION_HEADERS,
                body: JSON.stringify(payload),
              });
              if (res.state) applySnapshot(res.state);
              setModal(null);
              props.openSession(res.sessionId);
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
          onClose: () => { if (!actionBusy) setModal(null); },
          title: `Delete "${modal.agent.name}"?`,
          closeLabel: "Close",
          description:
            "Removes this agent from the New Session mode picker and permanently destroys its isolated /workspace sandbox. Past chat transcripts remain stored.",
          footer: h(
            "div",
            { className: "dsh-ag-modal-actions" },
            h(Button, { variant: "outline", disabled: actionBusy, onClick: () => setModal(null) }, "Cancel"),
            h(
              Button,
              {
                variant: "outline",
                className: "dsh-ag-delete-btn",
                disabled: actionBusy,
                onClick: () => void handleDelete(modal.agent),
              },
              actionBusy ? "Deleting…" : "Delete agent"
            )
          ),
        })
      : null
  );
}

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
    } catch { /* optional */ }
    try {
      ctx.inject(["layout"], (scope: any) => {
        layoutService = scope?.layout;
        return () => {
          if (layoutService === scope?.layout) layoutService = undefined;
        };
      });
    } catch { /* optional */ }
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

  const startAgentDraft = (presetId: string): boolean => {
    if (uiWorkspaceService && typeof uiWorkspaceService.startSession === "function") {
      try {
        uiWorkspaceService.startSession(undefined, { clearPreviousDraft: false, agentPreset: presetId });
        layoutService?.selectPanel?.(null);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  };

  const openAgentsPanel = () => {
    if (layoutService && typeof layoutService.selectPanel === "function") {
      layoutService.selectPanel(PANEL_ID);
    }
  };

  const openPluginsPanel = () => {
    if (layoutService && typeof layoutService.selectPanel === "function") {
      layoutService.selectPanel("plugins");
    }
  };

  const mountMainPanel = () =>
    ctx.slots?.register(
      { name: "main", key: PANEL_ID, locale: NS },
      () => h(AgentsPanel, { openSession, startAgentDraft, openPluginsPanel })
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
        h(IconAgentPresetOutlineRegular, { size: typeof ownerProps?.size === "number" ? ownerProps.size : 16 })
    );

  const mountEnvironmentRow = () =>
    ctx.slots?.register(
      {
        name: "conversation.session.panel.environment.row",
        id: "dsh-openshell-sandbox",
        order: 10,
        locale: NS,
      },
      (ownerProps?: { sessionId?: string; useProjection?: (key: string) => any }) =>
        h(SandboxEnvironmentRow, {
          sessionId: ownerProps?.sessionId,
          useProjection: ownerProps?.useProjection,
          openAgentsPanel,
        })
    );

  const mountSidebarRowLeading = () =>
    ctx.slots?.register(
      {
        name: "sidebar.session.row.leading",
        id: "dsh-openshell-row-icon",
        order: 10,
        locale: NS,
      },
      (ownerProps?: { sessionId?: string }) => h(SidebarSessionLeadingIcon, { sessionId: ownerProps?.sessionId })
    );

  const mountSidebarRowHover = () =>
    ctx.slots?.register(
      {
        name: "sidebar.session.row.hover",
        id: "dsh-openshell-row-hover",
        order: 10,
        locale: NS,
      },
      (ownerProps?: { sessionId?: string }) => h(SidebarSessionHoverInfo, { sessionId: ownerProps?.sessionId })
    );

  if (typeof ctx.slots?.inject === "function") {
    ctx.slots.inject("main", mountMainPanel);
    ctx.slots.inject("sidebar.panellist", mountSidebarEntry);
    ctx.slots.inject("conversation.session.panel.environment.row", mountEnvironmentRow);
    ctx.slots.inject("sidebar.session.row.leading", mountSidebarRowLeading);
    ctx.slots.inject("sidebar.session.row.hover", mountSidebarRowHover);
  } else {
    mountMainPanel();
    mountSidebarEntry();
    mountEnvironmentRow();
    mountSidebarRowLeading();
    mountSidebarRowHover();
  }
}
