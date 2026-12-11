import type { AgentDefinition, NetworkAccessMode, NetworkPreset } from "./types.js";

export interface DomainEndpoint {
  host: string;
  port: number;
}

export const DEV_PRESET_DOMAINS: readonly string[] = [
  "github.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "codeload.github.com",
  "registry.npmjs.org",
  "pypi.org",
  "files.pythonhosted.org",
  "proxy.golang.org",
  "sum.golang.org",
  "storage.googleapis.com",
];

export const RESEARCH_EXTRA_DOMAINS: readonly string[] = [
  "en.wikipedia.org",
  "*.wikipedia.org",
  "arxiv.org",
  "export.arxiv.org",
  "api.semanticscholar.org",
  "docs.python.org",
  "pkg.go.dev",
  "developer.mozilla.org",
  "stackoverflow.com",
  "huggingface.co",
  "cdn-lfs.huggingface.co",
];

const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/**
 * Validate and parse one domain entry like "github.com", "*.example.com", or "api.example.com:8443".
 * Rejects bare wildcards ("*", "**", "**.*") and invalid DNS syntax so generated YAML always passes openshell policy lint.
 */
export function parseDomainEntry(raw: string): DomainEndpoint {
  const trimmed = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!trimmed) {
    throw new Error("Domain entry cannot be empty.");
  }
  if (/\s/.test(trimmed)) {
    throw new Error(`Invalid domain "${raw}": whitespace is not allowed.`);
  }
  let host = trimmed;
  let port = 443;
  const colonIdx = trimmed.lastIndexOf(":");
  if (colonIdx !== -1) {
    const portStr = trimmed.slice(colonIdx + 1);
    if (!/^\d{1,5}$/.test(portStr)) {
      throw new Error(`Invalid port in domain "${raw}".`);
    }
    port = Number(portStr);
    if (port < 1 || port > 65535) {
      throw new Error(`Port out of range in domain "${raw}".`);
    }
    host = trimmed.slice(0, colonIdx);
  }

  if (host === "*" || host === "**" || host === "**.*") {
    throw new Error(`Global wildcard "${raw}" is not permitted; specify concrete domains or subdomain wildcards like "*.example.com".`);
  }

  const labels = host.split(".");
  if (labels.length < 2) {
    throw new Error(`Invalid domain "${raw}": must include a domain and TLD (e.g. "github.com").`);
  }

  const lastLabel = labels[labels.length - 1];
  if (lastLabel === "*" || lastLabel === "**" || !HOST_LABEL_RE.test(lastLabel)) {
    throw new Error(`Invalid TLD in domain "${raw}": TLD wildcards are not allowed.`);
  }

  for (let i = 0; i < labels.length - 1; i++) {
    const label = labels[i];
    if (label === "*") {
      // Single-label wildcard allowed (e.g. *.example.com)
      continue;
    }
    if (label === "**") {
      if (i !== 0) {
        throw new Error(`Invalid domain "${raw}": "**" is only allowed as the first label.`);
      }
      continue;
    }
    if (!HOST_LABEL_RE.test(label)) {
      throw new Error(`Invalid domain label "${label}" in "${raw}".`);
    }
  }

  return { host, port };
}

export function normalizeCustomDomains(domains: readonly string[] | undefined): string[] {
  if (!domains || domains.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of domains) {
    const clean = item.trim();
    if (!clean) continue;
    const parsed = parseDomainEntry(clean);
    const canonical = parsed.port === 443 ? parsed.host : `${parsed.host}:${parsed.port}`;
    if (!seen.has(canonical)) {
      seen.add(canonical);
      out.push(canonical);
    }
  }
  return out;
}

export function resolveEffectiveEndpoints(
  preset: NetworkPreset,
  customDomains: readonly string[]
): DomainEndpoint[] {
  const rawList: string[] = [];
  if (preset === "dev") {
    rawList.push(...DEV_PRESET_DOMAINS);
    rawList.push(...customDomains);
  } else if (preset === "research") {
    rawList.push(...DEV_PRESET_DOMAINS, ...RESEARCH_EXTRA_DOMAINS);
    rawList.push(...customDomains);
  } else if (preset === "custom") {
    rawList.push(...customDomains);
  }
  // For "offline", always return empty list regardless of saved customDomains.
  const seen = new Set<string>();
  const endpoints: DomainEndpoint[] = [];
  for (const item of rawList) {
    const parsed = parseDomainEntry(item);
    const key = `${parsed.host}:${parsed.port}`;
    if (!seen.has(key)) {
      seen.add(key);
      endpoints.push(parsed);
    }
  }
  return endpoints;
}

function yamlQuote(value: string): string {
  if (/^[a-zA-Z0-9._/-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

function policyRuleKey(ep: DomainEndpoint, idx: number): string {
  const safe = ep.host
    .replace(/\*\*/g, "any")
    .replace(/\*/g, "sub")
    .replace(/[^a-z0-9]+/gi, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 42);
  return `allow_${safe || "host"}_${ep.port}_${idx}`;
}

export function buildOpenShellPolicyYaml(
  agent: Pick<AgentDefinition, "networkPreset" | "networkAccess" | "customDomains">
): string {
  const lines: string[] = [
    "version: 1",
    "filesystem_policy:",
    "  include_workdir: true",
    "  read_only:",
    "    - /bin",
    "    - /usr",
    "    - /lib",
    "    - /lib64",
    "    - /opt/dsh",
    "    - /proc",
    "    - /dev/urandom",
    "    - /etc",
    "    - /var/log",
    "  read_write:",
    "    - /workspace",
    "    - /tmp",
    "    - /dev/null",
    "landlock:",
    "  compatibility: best_effort",
  ];

  const endpoints = resolveEffectiveEndpoints(agent.networkPreset, agent.customDomains);
  if (endpoints.length > 0) {
    const access: NetworkAccessMode = agent.networkAccess === "full" ? "full" : "read-only";
    lines.push("network_policies:");
    endpoints.forEach((ep, idx) => {
      const ruleName = policyRuleKey(ep, idx);
      lines.push(`  ${ruleName}:`);
      lines.push(`    name: ${ruleName}`);
      lines.push("    endpoints:");
      lines.push(`      - host: ${yamlQuote(ep.host)}`);
      lines.push(`        port: ${ep.port}`);
      if (access === "read-only") {
        lines.push("        protocol: rest");
        lines.push("        enforcement: enforce");
        lines.push("        access: read-only");
      } else {
        lines.push("        access: full");
      }
    });
  }

  return `${lines.join("\n")}\n`;
}
