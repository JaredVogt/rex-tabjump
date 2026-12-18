#!/usr/bin/env node
// Synchronous, request-scoped hook adapter. Never send keys to another
// terminal. A decision goes only to the hook process that asked for it.
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { autoModeBehavior, hookAllowed, loadAttentionConfig, type AttentionConfig } from "./attention-config.ts";

export const stateDir = join(homedir(), ".local", "state", "rex-tabjump", "attention");
export const socketPath = join(stateDir, "listener.sock");
type Choice = { label: string; description: string };
type Question = { question: string; options: [Choice, Choice]; multiSelect?: boolean };
export type Hook = {
  agent: "codex" | "claude-code" | "antigravity";
  blockId: string;
  pid: number;
  nonce: string;
  conversation?: string;
  command: string;
  cwd: string;
  reason: string;
  question?: Question;
};

const AUTO_PERMISSION_MODES = new Set([
  "auto",
  "auto_review",
  "guardian_subagent",
  "bypasspermissions",
  "dontask",
  "never",
]);
const AUTO_REVIEWERS = new Set(["auto_review", "guardian_subagent"]);
const ANTIGRAVITY_MODES = new Set(["auto", "accept-edits", "plan", "default", "request-review", "turbo"]);

function lowerString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().toLowerCase() : undefined;
}

function readJsonFile(path: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function stripTomlComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === "\\") i++;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlString(raw: string): string | undefined {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      const value = JSON.parse(s);
      return typeof value === "string" ? value : undefined;
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1);
  return undefined;
}

type CodexPolicy = { approvalPolicy?: string; approvalsReviewer?: string };

export function parseCodexToml(text: string): CodexPolicy {
  let section = "";
  let profile: string | undefined;
  const top: CodexPolicy = {};
  const profiles = new Map<string, CodexPolicy>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      section = line.startsWith("[[") ? "__array__" : line.slice(1, -1).trim();
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    const parsed = parseTomlString(val);
    const policyVal = parsed !== undefined ? lowerString(parsed) : val.startsWith("{") ? "granular" : undefined;
    if (section === "") {
      if (key === "profile" && parsed) profile = parsed;
      else if (key === "approval_policy" && policyVal) top.approvalPolicy = policyVal;
      else if (key === "approvals_reviewer" && parsed) top.approvalsReviewer = lowerString(parsed);
      continue;
    }
    const pm = /^profiles\.([A-Za-z0-9_-]+|"[^"]+"|'[^']+')$/.exec(section);
    if (!pm) continue;
    const name = parseTomlString(pm[1]) ?? pm[1];
    const target = profiles.get(name) ?? {};
    if (key === "approval_policy" && policyVal) target.approvalPolicy = policyVal;
    else if (key === "approvals_reviewer" && parsed) target.approvalsReviewer = lowerString(parsed);
    profiles.set(name, target);
  }
  const active = profile ? profiles.get(profile) : undefined;
  return {
    approvalPolicy: active?.approvalPolicy ?? top.approvalPolicy,
    approvalsReviewer: active?.approvalsReviewer ?? top.approvalsReviewer,
  };
}

function extractCodexFields(obj: Record<string, unknown>, out: CodexPolicy) {
  if (out.approvalsReviewer === undefined) {
    const r = lowerString(obj.approvals_reviewer ?? obj.approvalsReviewer);
    if (r) out.approvalsReviewer = r;
  }
  if (out.approvalPolicy === undefined) {
    const raw = obj.approval_policy ?? obj.approvalPolicy;
    const p = lowerString(raw);
    if (p) out.approvalPolicy = p;
    else if (raw && typeof raw === "object") out.approvalPolicy = "granular";
  }
}

// Scan from EOF in chunks so large rollout logs resolve in O(last turn).
export function readCodexTranscript(path: string, limit = 8 * 1024 * 1024): CodexPolicy {
  const out: CodexPolicy = {};
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    let pos = fstatSync(fd).size;
    let carry: Buffer = Buffer.alloc(0);
    let scanned = 0;
    const step = 128 * 1024;
    const inspectLine = (slice: Buffer) => {
      if (!slice.length) return false;
      const line = slice.toString("utf8");
      if (!line.includes("turn_context") && !line.includes("thread_settings_applied")) return false;
      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(line);
      } catch {
        return false;
      }
      if (!rec || typeof rec !== "object") return false;
      if (rec.type === "turn_context") {
        const p = rec.payload && typeof rec.payload === "object" ? (rec.payload as Record<string, unknown>) : rec;
        extractCodexFields(p, out);
      } else if (rec.type === "event_msg" && rec.payload && typeof rec.payload === "object") {
        const p = rec.payload as Record<string, unknown>;
        if (p.type === "thread_settings_applied") {
          const s = p.thread_settings ?? p.threadSettings ?? p;
          if (s && typeof s === "object") extractCodexFields(s as Record<string, unknown>, out);
        }
      }
      return out.approvalPolicy === "never" || (out.approvalPolicy !== undefined && out.approvalsReviewer !== undefined);
    };
    while (pos > 0 && scanned < limit) {
      const len = Math.min(step, pos);
      pos -= len;
      const buf = Buffer.allocUnsafe(len);
      const got = readSync(fd, buf, 0, len, pos);
      if (got <= 0) break;
      scanned += got;
      const combined = carry.length ? Buffer.concat([buf.subarray(0, got), carry]) : buf.subarray(0, got);
      let end = combined.length;
      const firstNewline = pos > 0 ? combined.indexOf(0x0a) : -1;
      if (pos > 0 && firstNewline === -1) {
        carry = combined;
        continue;
      }
      const stop = pos > 0 ? firstNewline + 1 : 0;
      carry = pos > 0 ? combined.subarray(0, firstNewline) : Buffer.alloc(0);
      while (end > stop) {
        const nl = combined.lastIndexOf(0x0a, end - 1);
        const start = nl >= stop ? nl + 1 : stop;
        if (inspectLine(combined.subarray(start, end))) return out;
        end = nl >= stop ? nl : stop;
      }
    }
    if (pos === 0 && carry.length) inspectLine(carry);
  } catch {
    return out;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return out;
}

function isAutoAntigravitySettings(settings: Record<string, unknown>): boolean {
  const tool = lowerString(settings.toolPermission);
  if (tool === "strict") return false;
  if (tool === "always-proceed" || tool === "auto" || tool === "turbo") return true;
  const preset = lowerString(settings.permissionPreset) ?? lowerString(settings.permissionMode);
  if (preset === "auto" || preset === "turbo" || preset === "always-proceed" || preset === "bypasspermissions")
    return true;
  const mode = lowerString(settings.agentMode);
  if (mode === "auto" || mode === "turbo") return true;
  return settings.autoApprove === true;
}

function extractInlineJson(text: string): { json?: Record<string, unknown>; end: number } {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(text.slice(0, i + 1));
          return {
            json: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined,
            end: i + 1,
          };
        } catch {
          return { end: i + 1 };
        }
      }
    }
  }
  return { end: text.length };
}

export function parseAntigravityCli(
  argsLine: string,
  cwd?: string,
): { skipAll?: boolean; mode?: string; settings?: Record<string, unknown> } {
  const result: { skipAll?: boolean; mode?: string; settings?: Record<string, unknown> } = {};
  let i = 0;
  const nextToken = (): string | undefined => {
    while (i < argsLine.length && /\s/.test(argsLine[i])) i++;
    if (i >= argsLine.length) return undefined;
    const start = i;
    while (i < argsLine.length && !/\s/.test(argsLine[i])) i++;
    return argsLine.slice(start, i);
  };
  const readSettingsArg = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) result.settings = parsed;
      } catch {
        // Ignore malformed inline settings.
      }
      return;
    }
    const target = trimmed.startsWith("/") ? trimmed : cwd ? resolve(cwd, trimmed) : undefined;
    if (target) {
      const parsed = readJsonFile(target);
      if (parsed) result.settings = parsed;
    }
  };
  while (i < argsLine.length) {
    const tok = nextToken();
    if (!tok || tok === "--") break;
    if (tok === "--dangerously-skip-permissions") {
      result.skipAll = true;
    } else if (tok.startsWith("--mode=")) {
      const v = lowerString(tok.slice("--mode=".length));
      if (v && ANTIGRAVITY_MODES.has(v)) result.mode = v;
    } else if (tok === "--mode") {
      const saved = i;
      const v = lowerString(nextToken());
      if (v && ANTIGRAVITY_MODES.has(v)) result.mode = v;
      else i = saved;
    } else if (tok.startsWith("--settings=")) {
      const rest = tok.slice("--settings=".length);
      if (rest.startsWith("{")) {
        const full = rest + argsLine.slice(i);
        const { json, end } = extractInlineJson(full);
        if (json) result.settings = json;
        i += Math.max(0, end - rest.length);
      } else {
        readSettingsArg(rest);
      }
    } else if (tok === "--settings") {
      while (i < argsLine.length && /\s/.test(argsLine[i])) i++;
      if (argsLine[i] === "{") {
        const { json, end } = extractInlineJson(argsLine.slice(i));
        if (json) result.settings = json;
        i += end;
      } else {
        const v = nextToken();
        if (v) readSettingsArg(v);
      }
    }
  }
  return result;
}

function findAntigravityArgs(startPid = process.ppid): string {
  let pid = startPid;
  for (let hop = 0; hop < 6 && Number.isSafeInteger(pid) && pid > 1; hop++) {
    try {
      const out = execFileSync("/bin/ps", ["-o", "ppid=,comm=", "-p", String(pid)], {
        encoding: "utf8",
        timeout: 300,
      }).trim();
      const match = /^(\d+)\s+(.+)$/.exec(out);
      if (!match) return "";
      const comm = match[2].trim();
      const name = basename(comm);
      if (name === "agy" || name === "antigravity") {
        const args = execFileSync("/bin/ps", ["-o", "args=", "-p", String(pid)], {
          encoding: "utf8",
          timeout: 300,
        }).trim();
        return args.startsWith(comm) ? args.slice(comm.length).trim() : args.replace(/^\S+\s*/, "");
      }
      pid = Number(match[1]);
    } catch {
      return "";
    }
  }
  return "";
}

export type AutoOptions = {
  home?: string;
  codexHome?: string;
  antigravitySettings?: string;
  antigravityArgs?: string | null;
};

// Detect when the agent's own auto-mode / auto-reviewer will handle the
// request without prompting, so Tab Jump neither stalls the agent nor shows
// phantom prompts that vanish before the user opens the tab.
export function autoHandled(input: unknown, agent: string, options: AutoOptions = {}): boolean {
  if (!input || typeof input !== "object") return false;
  const h = input as Record<string, unknown>;
  const home = options.home ?? homedir();
  const cwd = typeof h.cwd === "string" && h.cwd.startsWith("/") ? h.cwd : undefined;

  if (agent === "antigravity") {
    const rawArgs = options.antigravityArgs !== undefined ? (options.antigravityArgs ?? "") : findAntigravityArgs();
    const cli = parseAntigravityCli(rawArgs, cwd);
    if (cli.skipAll) return true;
    const settingsPath = options.antigravitySettings ?? join(home, ".gemini", "antigravity-cli", "settings.json");
    const fileSettings = readJsonFile(settingsPath) ?? {};
    const effective: Record<string, unknown> = {
      ...fileSettings,
      ...(cli.settings ?? {}),
      ...(cli.mode ? { agentMode: cli.mode } : {}),
    };
    for (const key of ["agentMode", "toolPermission", "permissionPreset", "permissionMode", "autoApprove"]) {
      if (h[key] !== undefined) effective[key] = h[key];
    }
    return isAutoAntigravitySettings(effective);
  }

  if (agent === "claude-code") {
    if (h.hook_event_name === "PreToolUse" && h.tool_name === "AskUserQuestion") return false;
    const mode = lowerString(h.permission_mode);
    if (mode !== undefined) return AUTO_PERMISSION_MODES.has(mode);
    const candidates = [
      ...(cwd ? [join(cwd, ".claude", "settings.local.json"), join(cwd, ".claude", "settings.json")] : []),
      join(home, ".claude", "settings.json"),
    ];
    for (const file of candidates) {
      const cfg = readJsonFile(file);
      const perms = cfg?.permissions;
      const defaultMode =
        perms && typeof perms === "object"
          ? lowerString((perms as Record<string, unknown>).defaultMode)
          : undefined;
      if (defaultMode !== undefined) return AUTO_PERMISSION_MODES.has(defaultMode);
    }
    return false;
  }

  if (agent === "codex") {
    const mode = lowerString(h.permission_mode);
    if (mode && AUTO_PERMISSION_MODES.has(mode)) return true;
    const state: CodexPolicy = {};
    extractCodexFields(h, state);
    if (state.approvalPolicy === "never") return true;
    if (state.approvalsReviewer && AUTO_REVIEWERS.has(state.approvalsReviewer)) return true;

    const transcript = typeof h.transcript_path === "string" ? h.transcript_path : "";
    if (transcript && existsSync(transcript)) {
      const tr = readCodexTranscript(transcript);
      state.approvalPolicy ??= tr.approvalPolicy;
      state.approvalsReviewer ??= tr.approvalsReviewer;
      if (state.approvalPolicy === "never") return true;
      if (state.approvalsReviewer && AUTO_REVIEWERS.has(state.approvalsReviewer)) return true;
      if (state.approvalsReviewer !== undefined && state.approvalPolicy !== undefined) return false;
    }

    const codexHome =
      options.codexHome ?? (options.home ? join(home, ".codex") : process.env.CODEX_HOME || join(home, ".codex"));
    const globalCfg = resolve(codexHome, "config.toml");
    const candidates: string[] = [];
    if (cwd) {
      let dir = resolve(cwd);
      while (true) {
        const p = join(dir, ".codex", "config.toml");
        if (p !== globalCfg && existsSync(p)) candidates.push(p);
        const parent = dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    }
    if (existsSync(globalCfg)) candidates.push(globalCfg);
    for (const file of candidates) {
      try {
        const cfg = parseCodexToml(readFileSync(file, "utf8"));
        state.approvalPolicy ??= cfg.approvalPolicy;
        state.approvalsReviewer ??= cfg.approvalsReviewer;
        if (state.approvalPolicy === "never") return true;
        if (state.approvalsReviewer && AUTO_REVIEWERS.has(state.approvalsReviewer)) return true;
        if (state.approvalsReviewer !== undefined && state.approvalPolicy !== undefined) return false;
      } catch {
        // Ignore unreadable config files.
      }
    }
    return (
      state.approvalPolicy === "never" ||
      (state.approvalsReviewer !== undefined && AUTO_REVIEWERS.has(state.approvalsReviewer))
    );
  }

  return false;
}

export function shouldInterceptHook(
  input: unknown,
  hook: Hook,
  config: AttentionConfig,
  autoOptions?: AutoOptions,
): boolean {
  const kind = hook.question ? "question" : "permission";
  if (!hookAllowed(config, hook.agent, kind)) return false;
  if (
    !hook.question &&
    autoModeBehavior(config, hook.agent) === "defer" &&
    autoHandled(input, hook.agent, autoOptions)
  )
    return false;
  return true;
}

function displayable(command: unknown, cwd: unknown) {
  return (
    typeof command === "string" &&
    /^[\x20-\x7e]{1,120}$/.test(command) &&
    command.trim() === command &&
    typeof cwd === "string" &&
    /^\/[\x20-\x7e]{1,119}$/.test(cwd)
  );
}

export function parseHook(input: unknown, agent: string, blockId: string): Hook | null {
  // Antigravity has no PermissionRequest event. Only offer a decision on
  // an explicit foreground request to run outside the sandbox. Never
  // manufacture a prompt for ordinary commands or change the tool input.
  if (agent === "antigravity") {
    const event = input as Record<string, unknown> & {
      hookEventName?: string;
      cwd?: unknown;
      toolCall?: { name?: string; id?: string; args?: Record<string, unknown> };
    };
    const call = event?.toolCall;
    const args = call?.args;
    if (
      event?.hookEventName !== "PreToolUse" ||
      call?.name !== "run_command" ||
      !call.id ||
      args?.BypassSandbox !== true ||
      args.IsDaemon ||
      !/^block:[a-f0-9-]{36}$/.test(blockId)
    )
      return null;
    if (
      Object.keys(args).some(
        (name) =>
          ![
            "CommandLine",
            "BypassSandbox",
            "IsDaemon",
            "WaitMsBeforeAsync",
            "NotificationTimeoutSeconds",
            "toolSummary",
          ].includes(name),
      )
    )
      return null;
    if (!displayable(args.CommandLine, event.cwd)) return null;
    return {
      agent,
      blockId,
      command: args.CommandLine as string,
      cwd: event.cwd as string,
      pid: process.pid,
      nonce: randomUUID(),
      reason: "Run outside the Antigravity sandbox?",
    };
  }
  if (agent !== "claude-code" && agent !== "codex") return null;
  const h = input as {
    session_id?: unknown;
    hook_event_name?: string;
    permission_mode?: unknown;
    approvals_reviewer?: unknown;
    approval_policy?: unknown;
    tool_name?: string;
    cwd?: unknown;
    tool_input?: Record<string, unknown>;
  };
  if (agent === "claude-code" && h?.hook_event_name === "PreToolUse" && h.tool_name === "AskUserQuestion") {
    const questions = h.tool_input?.questions;
    if (!Array.isArray(questions) || questions.length !== 1 || !/^block:[a-f0-9-]{36}$/.test(blockId)) return null;
    const q = questions[0] as Question;
    const plain = (s: unknown, limit: number) =>
      typeof s === "string" && s.trim() !== "" && s.length <= limit && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);
    if (
      !q ||
      q.multiSelect ||
      !plain(q.question, 62) ||
      !Array.isArray(q.options) ||
      q.options.length !== 2 ||
      !q.options.every((o) => o && plain(o.label, 22) && plain(o.description, 60)) ||
      q.options[0].label === q.options[1].label
    )
      return null;
    return {
      agent,
      blockId,
      nonce: randomUUID(),
      pid: process.pid,
      command: "",
      cwd: "",
      reason: q.question,
      question: q,
    };
  }
  if (h?.hook_event_name !== "PermissionRequest" || h.tool_name !== "Bash") return null;
  const { command, description } = h.tool_input ?? {};
  // A multi-line command, altered directory or additional tool arguments
  // must be reviewed in the agent's full prompt.
  if (!displayable(command, h.cwd)) return null;
  if (Object.keys(h.tool_input ?? {}).some((k) => !["command", "description", "timeout"].includes(k))) return null;
  const conversation =
    agent === "codex" && typeof h.session_id === "string" && /^[0-9a-f-]{36}$/i.test(h.session_id)
      ? h.session_id
      : undefined;
  if (!conversation && !/^block:[a-f0-9-]{36}$/.test(blockId)) return null;
  return {
    agent,
    blockId,
    conversation,
    command: command as string,
    cwd: h.cwd as string,
    reason: typeof description === "string" ? description.slice(0, 200) : "",
    nonce: randomUUID(),
    pid: process.pid,
  };
}

export function requestDecision(h: Hook, path = socketPath, ms = 30000): Promise<object> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    const timer = setTimeout(() => finish({}), ms);
    function finish(reply: object) {
      clearTimeout(timer);
      socket.destroy();
      resolve(reply);
    }
    let buffer = "";
    socket.on("connect", () => {
      const { question, ...request } = h;
      const options = question?.options.map((o) => ({ label: o.label, description: o.description }));
      socket.write(JSON.stringify({ ...request, options }) + "\n");
    });
    socket.on("error", () => finish({})).on("close", () => finish({}));
    socket.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 256) return finish({});
      if (!buffer.includes("\n")) return;
      try {
        const { nonce, behavior } = JSON.parse(buffer);
        if (nonce !== h.nonce || (behavior !== "allow" && behavior !== "deny")) return finish({});
        if (h.agent === "antigravity") {
          // Only an explicit, nonce-matched answer reaches this branch.
          return finish(
            behavior === "allow"
              ? { decision: "auto_approve", reason: "Allowed once in Rex Tab Jump." }
              : { decision: "deny", reason: "Denied in Rex Tab Jump." },
          );
        }
        if (h.question) {
          const q = h.question;
          const answer = q.options[behavior === "allow" ? 0 : 1].label;
          return finish({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "allow",
              updatedInput: { questions: [q], answers: { [q.question]: answer } },
            },
          });
        }
        const decision = behavior === "allow" ? { behavior } : { behavior, message: "Denied in Rex Tab Jump." };
        finish({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });
      } catch {
        finish({});
      }
    });
  });
}

async function main(): Promise<object> {
  const id = process.env.REX_BLOCK ?? "";
  if (!id && process.argv[2] !== "codex") return {};
  let input = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    input += chunk;
    if (input.length > 65536) return {};
  }
  const raw = JSON.parse(input);
  const agent = process.argv[2];
  const h = parseHook(raw, agent, id);
  if (!h) return {};
  if (!shouldInterceptHook(raw, h, loadAttentionConfig())) return {};
  return requestDecision(h);
}
if (import.meta.main) {
  const result = await main().catch(() => ({}));
  // In Antigravity "allow" delegates to the next hook and normal policy.
  // It cannot grant a permission by itself.
  const defer = process.argv[2] === "antigravity" && !("decision" in result);
  console.log(JSON.stringify(defer ? { decision: "allow" } : result));
}
