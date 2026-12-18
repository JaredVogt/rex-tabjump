// User configuration for Tab Jump Attention (~/.config/rex-tabjump/attention.json).
// Read live by hooks and the listener so mode changes take effect immediately.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Kind } from "./attention.ts";

export type AgentName = "claude-code" | "codex" | "antigravity";
export type AgentMode = "hooks" | "status" | "off";
export type GlobalMode = "hooks" | "status";
export type AutoMode = "defer" | "intercept";
export type HookKind = "permission" | "question";

export type ResolvedAgent = {
  mode: AgentMode;
  permissions: boolean;
  questions: boolean;
  autoMode: AutoMode;
};

export type AttentionConfig = {
  mode: GlobalMode;
  autoMode: AutoMode;
  status: boolean | Partial<Record<Kind, boolean>>;
  agents: Record<AgentName, ResolvedAgent>;
};

export type ConfigOptions = {
  path?: string;
  home?: string;
  xdgConfigHome?: string;
  strict?: boolean;
};

export const AGENTS: readonly AgentName[] = ["claude-code", "codex", "antigravity"];

const ALIASES: Record<string, AgentName> = {
  claude: "claude-code",
  "claude-code": "claude-code",
  codex: "codex",
  agy: "antigravity",
  antigravity: "antigravity",
};

const STATUS_KINDS = new Set<Kind>(["permission", "question", "auth", "blocked", "done", "error", "bell"]);

export function normalizeAgent(value: unknown): AgentName | undefined {
  if (typeof value !== "string") return undefined;
  return ALIASES[value.trim().toLowerCase()];
}

export function configPath(options: Pick<ConfigOptions, "path" | "home" | "xdgConfigHome"> = {}): string {
  if (options.path) return options.path;
  const home = options.home ?? homedir();
  const base =
    options.xdgConfigHome ||
    (options.home ? "" : process.env.XDG_CONFIG_HOME) ||
    join(home, ".config");
  return join(base, "rex-tabjump", "attention.json");
}

function asMode(value: unknown): AgentMode | undefined {
  return value === "hooks" || value === "status" || value === "off" ? value : undefined;
}

function asGlobalMode(value: unknown): GlobalMode | undefined {
  return value === "hooks" || value === "status" ? value : undefined;
}

function asAutoMode(value: unknown): AutoMode | undefined {
  return value === "defer" || value === "intercept" ? value : undefined;
}

function parseStatus(value: unknown): boolean | Partial<Record<Kind, boolean>> {
  if (typeof value === "boolean") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return true;
  const out: Partial<Record<Kind, boolean>> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (STATUS_KINDS.has(k as Kind) && typeof v === "boolean") out[k as Kind] = v;
  }
  return out;
}

function resolveAgent(
  agent: AgentName,
  entry: unknown,
  globalMode: GlobalMode,
  globalAuto: AutoMode,
): ResolvedAgent {
  const supportsQuestions = agent === "claude-code";
  const shorthand = asMode(entry);
  if (shorthand) {
    return {
      mode: shorthand,
      permissions: shorthand === "hooks",
      questions: shorthand === "hooks" && supportsQuestions,
      autoMode: globalAuto,
    };
  }
  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    const obj = entry as Record<string, unknown>;
    const explicitMode = asMode(obj.mode);
    const explicitPerm = typeof obj.permissions === "boolean" ? obj.permissions : undefined;
    const explicitQuest = supportsQuestions && typeof obj.questions === "boolean" ? obj.questions : undefined;
    const enabledViaToggle = explicitPerm === true || explicitQuest === true;
    const mode: AgentMode = explicitMode ?? (enabledViaToggle ? "hooks" : globalMode);
    const autoMode = asAutoMode(obj.autoMode) ?? globalAuto;
    if (mode !== "hooks") {
      return { mode, permissions: false, questions: false, autoMode };
    }
    const defaultToggle = explicitMode === "hooks" || globalMode === "hooks";
    return {
      mode,
      permissions: explicitPerm ?? defaultToggle,
      questions: supportsQuestions ? (explicitQuest ?? defaultToggle) : false,
      autoMode,
    };
  }
  return {
    mode: globalMode,
    permissions: globalMode === "hooks",
    questions: globalMode === "hooks" && supportsQuestions,
    autoMode: globalAuto,
  };
}

export function parseAttentionConfig(raw: unknown): AttentionConfig {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const mode = asGlobalMode(obj.mode) ?? "hooks";
  const autoMode = asAutoMode(obj.autoMode) ?? "defer";
  const status = parseStatus(obj.status);
  const rawAgents =
    obj.agents && typeof obj.agents === "object" && !Array.isArray(obj.agents)
      ? (obj.agents as Record<string, unknown>)
      : {};
  const byAgent = new Map<AgentName, unknown>();
  for (const [k, v] of Object.entries(rawAgents)) {
    const name = normalizeAgent(k);
    if (!name) continue;
    // Canonical name wins over shorthand alias if both appear.
    if (k === name || !byAgent.has(name)) byAgent.set(name, v);
  }
  return {
    mode,
    autoMode,
    status,
    agents: {
      "claude-code": resolveAgent("claude-code", byAgent.get("claude-code"), mode, autoMode),
      codex: resolveAgent("codex", byAgent.get("codex"), mode, autoMode),
      antigravity: resolveAgent("antigravity", byAgent.get("antigravity"), mode, autoMode),
    },
  };
}

export function loadAttentionConfig(options: ConfigOptions = {}): AttentionConfig {
  const file = configPath(options);
  if (!existsSync(file)) return parseAttentionConfig({});
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Expected a JSON object in ${file}`);
    }
    return parseAttentionConfig(parsed);
  } catch (err) {
    if (options.strict) throw err;
    return parseAttentionConfig({});
  }
}

export function hookAllowed(config: AttentionConfig, agent: AgentName, kind: HookKind): boolean {
  const entry = config.agents[agent];
  if (entry.mode !== "hooks") return false;
  return kind === "question" ? entry.questions : entry.permissions;
}

export function autoModeBehavior(config: AttentionConfig, agent: AgentName): AutoMode {
  return config.agents[agent].autoMode;
}

export function statusAllowed(config: AttentionConfig, kind: Kind, app: string): boolean {
  if (config.status === false) return false;
  if (typeof config.status === "object" && config.status[kind] === false) return false;
  const agent = normalizeAgent(app);
  if (agent && config.agents[agent].mode === "off") return false;
  return true;
}

export function starterConfig(statusOnly = false): string {
  const body = statusOnly
    ? {
        mode: "status",
        autoMode: "defer",
        agents: {
          "claude-code": "status",
          codex: "status",
          antigravity: "status",
        },
      }
    : {
        mode: "hooks",
        autoMode: "defer",
        agents: {
          "claude-code": {
            mode: "hooks",
            permissions: true,
            questions: true,
          },
          codex: {
            mode: "hooks",
            permissions: true,
          },
          antigravity: "status",
        },
      };
  return JSON.stringify(body, null, 2) + "\n";
}
