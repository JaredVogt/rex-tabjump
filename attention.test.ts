import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { clean, eventChange, Inbox, sameTab, type Source, type Signal } from "./attention.ts";
import { attentionBounds } from "./attention-watch.ts";
import { render } from "./attention-panel.ts";
import { parseHook, requestDecision, type Hook } from "./attention-hook.ts";
import { configure } from "./attention-setup.ts";
import { shown } from "./terminal.ts";

const src: Source = {
  sessionId: "session:one",
  windowId: "window:a",
  blockId: "block:one",
  session: "API",
  title: "Rebuild index",
};
const bell: Signal = { kind: "bell", at: 5000, app: "", text: "" };
const permission: Signal = { kind: "permission", at: 8000, app: "codex", text: "Check the order index?" };
const cmd = { command: "pnpm test orders", cwd: "/projects/api" };
const blockId = "block:01a26ca3-0acb-7910-aeb7-79a54fa61ddd";
function event(name: string, payload = {}) {
  return eventChange(
    {
      type: "session_event",
      payload: {
        session_id: src.sessionId,
        event: {
          type: "block_event",
          payload: {
            block_id: src.blockId,
            creator_name: "com.superlogical.terminal",
            name,
            payload,
          },
        },
      },
    },
    5000,
  );
}

test("bell, agent activity, expiry and unrelated subagent reports", () => {
  assert.deepEqual(event("bell")?.signal, bell);
  for (const app of ["claude-code", "codex", "antigravity"]) {
    const status = event("program_status_changed", {
      record: { state: "blocked", kind: "permission", effective_app: app, msg: "May I?" },
    });
    assert.equal(status?.signal?.kind, "permission");
    assert.equal(status?.signal?.app, app);
  }
  for (const state of ["working", "idle"])
    assert.equal(event("program_status_changed", { record: { state } })?.signal, null);
  assert.equal(event("program_status_changed", { id: "child", record: { state: "done" } }), undefined);
  assert.equal(event("program_status_removed", { ids: [""] })?.signal, null);
  assert.equal(event("program_status_removed", { ids: ["child"] }), undefined);
  assert.equal(event("title_changed"), undefined);
  assert.equal(clean("x\x1b[2J\ny\u202ez"), "x [2J y z");
});
test("the whole visible tab is suppressed even with a different focused pane", () => {
  const split = { ...src, blockId: "block:two" };
  assert.ok(sameTab(src, split));
  assert.ok(!sameTab(src, { ...split, windowId: "window:b" }));
  assert.ok(!sameTab(src, { ...split, sessionId: "session:two" }));
});
test("newest goes last, stable jump keys, one alert per pane, explicit hook required", () => {
  const inbox = new Inbox();
  const a = inbox.update(src, bell)!;
  const s = inbox.update({ ...src, blockId: "2" }, { ...bell, kind: "done" })!;
  const d = inbox.update({ ...src, blockId: "3" }, permission)!;
  assert.deepEqual(
    inbox.items.map((i) => i.key),
    ["a", "s", "d"],
  );
  const passive = render({ items: inbox.items, focused: true }, 64, 20, d.id);
  assert.deepEqual(passive.keys.get("d"), { type: "jump", id: d.id });
  assert.ok(!passive.keys.has("y") && !passive.keys.has("n"));
  assert.match(passive.text, /\d\d:\d\d:\d\d/);
  const reply = inbox.update(src, permission, cmd)!;
  assert.notEqual(a.id, reply.id);
  assert.deepEqual(
    inbox.items.map((i) => i.key),
    ["s", "d", "a"],
  );
  assert.equal(inbox.update(src, bell), undefined);
  assert.equal(inbox.update(src, permission, cmd), undefined);
  const multiple = inbox.update({ ...src, blockId: "4" }, permission, cmd)!;
  const frame = render({ items: inbox.items, focused: true }, 65, 26, multiple.id);
  assert.deepEqual(frame.keys.get("y"), { type: "allow", id: reply.id });
  assert.deepEqual(frame.keys.get("n"), { type: "deny", id: reply.id });
  assert.deepEqual(frame.keys.get("u"), { type: "allow", id: multiple.id });
  assert.equal(frame.hits.filter((h) => h.action.type === "allow").length, 2);
  inbox.remove(s.id);
  assert.equal(reply.key, "a");
  assert.equal(multiple.reply?.yes, "u");
});
test("offscreen or incomplete commands have no reply targets", () => {
  const box = new Inbox();
  const first = box.update(src, permission, cmd)!;
  const second = box.update({ ...src, blockId: "second" }, permission, cmd)!;
  for (const [width, height] of [
    [25, 25],
    [65, 6],
    [65, 8],
    [40, 5],
  ]) {
    const frame = render({ items: box.items, focused: true }, width, height, second.id);
    assert.ok(!frame.keys.has("y"));
    if (height < 8 || width < 34) assert.ok(!frame.keys.has("u"));
    assert.ok(!frame.hits.some((h) => h.action.type === "allow" && h.action.id === first.id));
    for (const row of frame.text.split(/\x1b\[\d+;1H/)) assert.ok(shown(row.replace(/\x1b\[K/g, "")) < width);
  }
  const search = render({ items: box.items, focused: true }, 65, 25, first.id, "re");
  assert.equal(search.keys.has("y"), false);
  assert.equal(search.keys.get("a")?.type, "jump");
});
const sample = {
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "npm test" },
  cwd: "/home/demo",
};
test("only known, displayable, request-scoped operations are eligible", () => {
  assert.equal(parseHook(sample, "claude-code", ""), null);
  assert.equal(parseHook(sample, "antigravity", blockId), null);
  assert.equal(parseHook({ ...sample, tool_name: "apply_patch" }, "codex", blockId), null);
  for (const command of ["npm test\nnext", "echo \u202ex", "ls\x1b[2J", "", "a".repeat(122)]) {
    assert.equal(parseHook({ ...sample, tool_input: { command } }, "codex", blockId), null);
  }
  const id = blockId.slice(6);
  assert.equal(parseHook({ ...sample, session_id: id }, "codex", "")?.conversation, id);
});

async function exchange(h: Hook, behavior: string, wrong = false) {
  const dir = mkdtempSync(join(tmpdir(), "tj-"));
  const path = join(dir, "s");
  const server = createServer((sock) =>
    sock.once("data", (bytes) => {
      const sent = JSON.parse(bytes.toString());
      sock.end(JSON.stringify({ nonce: wrong ? "other" : sent.nonce, behavior }) + "\n");
    }),
  );
  try {
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(path, resolve));
    return await requestDecision(h, path, 1000);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
test("only an explicit response to this exact hook can decide it", async () => {
  for (const agent of ["claude-code", "codex"]) {
    const h = parseHook(sample, agent, blockId)!;
    assert.deepEqual(await exchange(h, "allow"), {
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
    });
    assert.deepEqual(await exchange(h, "deny"), {
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "deny", message: "Denied in Rex Tab Jump." },
      },
    });
    assert.deepEqual(await exchange(h, "allow", true), {});
    assert.deepEqual(await exchange(h, "expired"), {});
    assert.deepEqual(await requestDecision(h, "/nonexistent/tabjump.sock", 100), {});
  }
});
test("Claude simple-choice answers echo only the original question and chosen label", async () => {
  const q = {
    question: "Which target?",
    header: "Target",
    options: [
      { label: "A", description: "Test only" },
      { label: "B", description: "Staging" },
    ],
  };
  const input = { hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_input: { questions: [q] } };
  const h = parseHook(input, "claude-code", blockId)!;
  assert.deepEqual(await exchange(h, "deny"), {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      updatedInput: { questions: [q], answers: { "Which target?": "B" } },
    },
  });
  assert.equal(
    parseHook({ ...input, tool_input: { questions: [{ ...q, multiSelect: true }] } }, "claude-code", blockId),
    null,
  );
  assert.equal(parseHook(input, "codex", blockId), null);
});
test("installing twice and removing the adapters preserves existing hooks", () => {
  const original = {
    hooks: {
      PermissionRequest: [{ matcher: "existing", hooks: [{ command: "existing", timeout: 2, type: "command" }] }],
    },
  };
  for (const agent of ["claude-code", "codex"] as const) {
    const settings = structuredClone(original);
    configure(settings, agent, "/bin/node", true);
    configure(settings, agent, "/bin/node", true);
    assert.equal(settings.hooks.PermissionRequest.length, 2);
    assert.deepEqual(settings.hooks.PermissionRequest[0], original.hooks.PermissionRequest[0]);
    configure(settings, agent, "/bin/node", false);
    assert.deepEqual(settings, original);
  }
});

test("long commands must be completely visible before a key can act", () => {
  const box = new Inbox();
  const n = box.update(src, permission, { ...cmd, command: "echo " + "a".repeat(100) + " && false" })!;
  const complete = render({ items: box.items, focused: true }, 65, 14, n.id);
  assert.match(complete.text, /&& false/);
  assert.ok(complete.keys.has("y"));
  const clipped = render({ items: box.items, focused: true }, 65, 8, n.id);
  assert.ok(!clipped.keys.has("y"));
  assert.ok(!clipped.hits.some((h) => h.action.type === "allow"));
});

test("Antigravity only offers explicit foreground sandbox exceptions", async () => {
  const toolCall = { name: "run_command", id: "t1", args: { CommandLine: "npm test", BypassSandbox: true } };
  const input = { hookEventName: "PreToolUse", toolCall, cwd: "/home/demo" };
  assert.equal(parseHook(input, "antigravity", ""), null);
  for (const overrides of [
    { BypassSandbox: false },
    { IsDaemon: true },
    { CommandLine: "line1\nline2" },
    { Hidden: true },
  ]) {
    assert.equal(
      parseHook(
        { ...input, toolCall: { ...toolCall, args: { ...toolCall.args, ...overrides } } },
        "antigravity",
        blockId,
      ),
      null,
    );
  }
  const h = parseHook(input, "antigravity", blockId)!;
  assert.equal(h.command, "npm test");
  assert.deepEqual(await exchange(h, "allow", true), {});
  assert.deepEqual(await exchange(h, "deny"), { decision: "deny", reason: "Denied in Rex Tab Jump." });
  assert.deepEqual(await exchange(h, "allow"), {
    decision: "auto_approve",
    reason: "Allowed once in Rex Tab Jump.",
  });
});
test("Antigravity hook setup preserves other groups", async () => {
  const { configureAntigravity } = await import("./attention-setup.ts");
  const settings = { custom: { enabled: true } };
  configureAntigravity(settings, "/opt/homebrew/bin/node", true);
  configureAntigravity(settings, "/opt/homebrew/bin/node", true);
  assert.equal(Object.keys(settings).length, 2);
  configureAntigravity(settings, "/opt/homebrew/bin/node", false);
  assert.deepEqual(settings, { custom: { enabled: true } });
});

test("attention grows from the picker's origin and keeps its compact width", () => {
  const grid = { left: 0.25, top: 0.12, columns: 396, rows: 102 };
  const box = new Inbox();
  box.update(src, bell);
  const first = attentionBounds(grid, box.items);
  box.update({ ...src, blockId: "second" }, permission, cmd);
  const taller = attentionBounds(grid, box.items);
  assert.deepEqual(first.slice(0, 3), [0.25, 0.12, 66 / 396]);
  assert.deepEqual(taller.slice(0, 3), first.slice(0, 3));
  assert.ok(taller[3] > first[3]);
});

test("attention uses the adjusted origin even in a small or customized window", () => {
  const grid = { left: 0.05, top: 0.36, columns: 60, rows: 5 };
  const [left, top, width, height] = attentionBounds(grid, []);
  assert.deepEqual([left, top], [0.05, 0.36]);
  assert.ok(left + width <= 1 && top + height <= 1);
});
