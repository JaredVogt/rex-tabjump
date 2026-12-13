#!/usr/bin/env node
// Synchronous, request-scoped hook adapter. Never send keys to another
// terminal. A decision goes only to the hook process that asked for it.
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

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
    const event = input as {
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
  const h = parseHook(JSON.parse(input), process.argv[2], id);
  return h ? requestDecision(h) : {};
}
if (import.meta.main) {
  const result = await main().catch(() => ({}));
  // In Antigravity "allow" delegates to the next hook and normal policy.
  // It cannot grant a permission by itself.
  const defer = process.argv[2] === "antigravity" && !("decision" in result);
  console.log(JSON.stringify(defer ? { decision: "allow" } : result));
}
