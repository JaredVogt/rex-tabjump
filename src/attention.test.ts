import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { clean, eventChange, Inbox, sameTab, type Source, type Signal } from "./attention.ts";
import { attentionBounds, calibrateLayout, panelNode, retryWeb } from "./attention-watch.ts";
import { movement, render } from "./attention-panel.ts";
import {
  autoHandled,
  parseAntigravityCli,
  parseCodexToml,
  parseHook,
  readCodexTranscript,
  requestDecision,
  shouldInterceptHook,
  type Hook,
} from "./attention-hook.ts";
import {
  configPath,
  hookAllowed,
  loadAttentionConfig,
  parseAttentionConfig,
  starterConfig,
  statusAllowed,
} from "./attention-config.ts";
import { configure, planHooks, runtimeFiles } from "./attention-setup.ts";
import { sentence, setSpeaking, Speaker, speaking } from "./attention-speech.ts";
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

test("j and k navigate without consuming a search or overlapping tab and response hints", () => {
  for (const key of ["j", "J", "\x1b[B"]) assert.equal(movement(key, null), 1);
  for (const key of ["k", "K", "\x1b[A"]) assert.equal(movement(key, null), -1);
  assert.equal(movement("j", ""), 0);
  assert.equal(movement("k", "a"), 0);
  assert.equal(movement("k", "jk"), -1);
  const box = new Inbox();
  for (let i = 0; i < 18; i++) box.update({ ...src, blockId: String(i) }, permission, i < 7 ? cmd : undefined);
  const shortcuts = box.items.flatMap((n) => [n.key, n.reply?.yes, n.reply?.no]).filter(Boolean);
  assert.equal(shortcuts.length, new Set(shortcuts).size);
  for (const reserved of ["j", "k", "x"]) assert.ok(!shortcuts.includes(reserved));
});

test("long queues grow to the bottom gutter and shrink with the window", () => {
  const panel = { left: 0.25, top: 0.12, columns: 165, rows: 30 };
  const box = new Inbox();
  for (let i = 0; i < 14; i++) box.update({ ...src, blockId: String(i) }, permission);
  const small = attentionBounds(panel, box.items);
  assert.equal(small[3], 0.86);
  assert.equal(small[1] + small[3], 0.98);
  const tall = attentionBounds({ ...panel, rows: 98 }, box.items);
  assert.ok(tall[3] < small[3]);
  assert.equal(tall[3] * 98, 46);
});

test("the scrollbar tracks whole cards, preserves the viewport while moving, and disappears when everything fits", () => {
  const box = new Inbox();
  for (let i = 0; i < 12; i++) box.update({ ...src, blockId: String(i), title: "Item " + i }, bell);
  const data = { items: box.items, focused: true };
  const full = render(data, 60, 26, 12);
  assert.equal(full.track, null);
  const bottom = render(data, 60, 10, 12);
  assert.equal(bottom.firstVisible, 9);
  assert.match(bottom.text, /9–12\/12/);
  assert.ok(bottom.track);
  assert.ok(bottom.hits.every((hit) => hit.end < bottom.track!.x));
  const lastLine = bottom.text.split("\x1b[9;1H")[1].split("\x1b[10;1H")[0];
  assert.match(lastLine, /┃/);
  const inside = render(data, 60, 10, 10, null, bottom.firstVisible);
  assert.equal(inside.firstVisible, 9);
  const scrolled = render(data, 60, 10, 8, null, inside.firstVisible);
  assert.equal(scrolled.firstVisible, 8);
  const top = render(data, 60, 10, 1, null, scrolled.firstVisible);
  assert.equal(top.firstVisible, 1);
  assert.match(top.text, /1–4\/12/);
  assert.match(top.text.split("\x1b[2;1H")[1].split("\x1b[3;1H")[0], /┃/);
  assert.equal(render(data, 60, 10, 10, "11").track, null);
});

test("live graphic alerts share picker width, fit content and grow to the bottom gutter", () => {
  const g = { web: true, width: 0.32, height: 0.7, pixels: 2000, top: 0.12, left: 0.25, columns: 300, rows: 100 };
  assert.deepEqual(attentionBounds(g, [], 530), [0.25, 0.12, 0.32, 0.265]);
  assert.deepEqual(attentionBounds(g, [], 3000), [0.25, 0.12, 0.32, 0.86]);
  assert.deepEqual(attentionBounds(g, [], 530, true), [0.25, 0.12, 0.32, 0.7]);
  assert.equal(attentionBounds({ ...g, web: false }, [], 530)[2], 66 / 300);
});

test("Retina cell dimensions and live RexWeb chrome are calibrated from WebKit viewport metrics", () => {
  // Rex reports 2x physical backing pixels (381x100 grid at 18x40px = 6858x4000px on a 3429x2000pt window).
  const retinaPlacement = {
    web: true,
    left: 0.25,
    want_left: 0.25,
    top: 0.12,
    width: 0.1312335958,
    web_width: 900,
    height: 0.7,
    columns: 381,
    rows: 100,
    pixels: 4000,
    raw_width: 6858,
    raw_pixels: 4000,
  };
  const tinyBounds = [0.25, 0.12, 0.1312335958, 0.062]; // 450pt x 124pt (46pt viewport + 78pt chrome)
  const cal = calibrateLayout(retinaPlacement, tinyBounds, {
    height: 190,
    allTabs: false,
    dpr: 2,
    viewportW: 448,
    viewportH: 46,
  });
  assert.equal(cal.scale, 2);
  assert.equal(cal.placement.pixels, 2000);
  assert.equal(cal.chrome, 78);
  assert.equal(cal.contentHeight, 268);
  assert.ok(Math.abs((cal.placement.width ?? 0) - 900 / (448 / 0.1312335958)) < 1e-6);
  const resized = attentionBounds(cal.placement, [], cal.contentHeight);
  assert.ok(resized[2] > 0.26 && resized[2] < 0.27);
  assert.equal(resized[3], 268 / 2000);

  // Fallback before init.lua reload (no raw_width/raw_pixels) still divides physical pixels by dpr.
  const legacyPlacement = { web: true, left: 0.25, top: 0.12, width: 0.1312, height: 0.7, columns: 381, rows: 100, pixels: 4000 };
  const legacy = calibrateLayout(legacyPlacement, [0.25, 0.12, 0.1312, 0.062], {
    height: 190,
    allTabs: false,
    dpr: 2,
    viewportW: 448,
    viewportH: 46,
  });
  assert.equal(legacy.scale, 2);
  assert.equal(legacy.placement.pixels, 2000);
  assert.equal(legacy.contentHeight, 268);

  // When Rex already reports CSS points (ratio ~ 1) even on a 2x display, never double-scale.
  const cssPointPlacement = {
    web: true,
    left: 0.25,
    want_left: 0.25,
    top: 0.12,
    width: 0.2625,
    web_width: 900,
    height: 0.7,
    columns: 381,
    rows: 100,
    pixels: 2000,
    raw_width: 3429,
    raw_pixels: 2000,
  };
  const cssCal = calibrateLayout(cssPointPlacement, [0.25, 0.12, 0.2625, 0.135], {
    height: 190,
    allTabs: false,
    dpr: 2,
    viewportW: 896,
    viewportH: 190,
  });
  assert.equal(cssCal.scale, 1);
  assert.equal(cssCal.placement.pixels, 2000);
  assert.equal(cssCal.chrome, 80);
  assert.equal(cssCal.contentHeight, 270);

  // Returning from All tabs preserves previously measured chrome and ignores 1px jitter.
  const afterAllTabs = calibrateLayout(cssCal.placement, [0.25, 0.12, 0.2625, 0.7], {
    height: 190,
    allTabs: false,
    dpr: 2,
    viewportW: 896,
    viewportH: 1320,
  }, cssCal.chrome, true);
  assert.equal(afterAllTabs.chrome, 80);
  assert.equal(afterAllTabs.contentHeight, 270);
  const jitter = calibrateLayout(cssCal.placement, [0.25, 0.12, 0.2625, 0.135], {
    height: 190,
    allTabs: false,
    dpr: 2,
    viewportW: 896,
    viewportH: 189,
  }, 80, false);
  assert.equal(jitter.chrome, 80);
});

test("web replies require the current actionable notice and cannot supply a command", async () => {
  const { noticeAction } = await import("./attention-web.ts");
  const queue = new Inbox();
  const old = queue.update(src, permission)!;
  const frame = { items: queue.items, focused: true };
  assert.equal(noticeAction(frame, "allow", old.id), undefined);
  assert.deepEqual(noticeAction(frame, "jump", old.id), { type: "jump", id: old.id });
  const current = queue.update(src, permission, cmd)!;
  frame.items = queue.items;
  assert.equal(noticeAction(frame, "allow", old.id), undefined);
  assert.equal(noticeAction(frame, "jump", old.id), undefined);
  assert.equal(noticeAction(frame, "exec", current.id), undefined);
  assert.equal(noticeAction(frame, "allow", { id: current.id, command: "other" }), undefined);
  assert.deepEqual(noticeAction(frame, "allow", current.id), { type: "allow", id: current.id });
  queue.remove(current.id);
  assert.equal(noticeAction({ items: queue.items, focused: true }, "deny", current.id), undefined);
});

test("auto permission modes defer immediately while preserving questions and manual prompts", () => {
  const deferCfg = parseAttentionConfig({});
  const interceptCfg = parseAttentionConfig({ autoMode: "intercept" });
  const isolated = { home: "/nonexistent", antigravityArgs: "" };

  for (const permission_mode of ["auto", "bypassPermissions", "dontAsk"]) {
    const input = { ...sample, permission_mode };
    const h = parseHook(input, "claude-code", blockId)!;
    assert.ok(h);
    assert.equal(shouldInterceptHook(input, h, deferCfg, isolated), false);
    assert.equal(shouldInterceptHook(input, h, interceptCfg, isolated), true);
  }
  for (const permission_mode of ["default", "acceptEdits", "plan"]) {
    const input = { ...sample, permission_mode };
    const h = parseHook(input, "claude-code", blockId)!;
    assert.equal(shouldInterceptHook(input, h, deferCfg, isolated), true);
  }
  const q = {
    question: "Deploy now?",
    options: [
      { label: "Yes", description: "Push to staging" },
      { label: "No", description: "Wait" },
    ],
  };
  const ask = {
    hook_event_name: "PreToolUse",
    tool_name: "AskUserQuestion",
    permission_mode: "auto",
    tool_input: { questions: [q] },
  };
  const askHook = parseHook(ask, "claude-code", blockId)!;
  assert.ok(askHook);
  assert.equal(autoHandled(ask, "claude-code", isolated), false);
  assert.equal(shouldInterceptHook(ask, askHook, deferCfg, isolated), true);

  for (const extra of [{ permission_mode: "never" }, { approvals_reviewer: "auto_review" }]) {
    const input = { ...sample, ...extra };
    const h = parseHook(input, "codex", blockId)!;
    assert.equal(shouldInterceptHook(input, h, deferCfg, isolated), false);
    assert.equal(shouldInterceptHook(input, h, interceptCfg, isolated), true);
  }
  const codexDefault = { ...sample, permission_mode: "default" };
  assert.equal(shouldInterceptHook(codexDefault, parseHook(codexDefault, "codex", blockId)!, deferCfg, isolated), true);

  const agy = {
    hookEventName: "PreToolUse",
    cwd: "/home/demo",
    toolCall: { name: "run_command", id: "t1", args: { CommandLine: "pgrep -fl tessos", BypassSandbox: true } },
  };
  for (const extra of [{ agentMode: "auto" }, { toolPermission: "always-proceed" }]) {
    const input = { ...agy, ...extra };
    const h = parseHook(input, "antigravity", blockId)!;
    assert.equal(shouldInterceptHook(input, h, deferCfg, isolated), false);
    assert.equal(shouldInterceptHook(input, h, interceptCfg, isolated), true);
  }
});

test("attention config drives pure direct-status mode, per-agent overrides, hook toggles and status filtering", () => {
  // Global pure direct-status mode disables all hooks while preserving direct Rex status alerts.
  const statusOnly = parseAttentionConfig({ mode: "status" });
  for (const agent of ["claude-code", "codex", "antigravity"] as const) {
    assert.equal(hookAllowed(statusOnly, agent, "permission"), false);
    assert.equal(hookAllowed(statusOnly, agent, "question"), false);
    assert.equal(statusAllowed(statusOnly, "permission", agent), true);
  }
  assert.equal(statusAllowed(statusOnly, "bell", ""), true);

  // Global status mode with a single selective hook override (Claude questions only).
  const questionsOnly = parseAttentionConfig({
    mode: "status",
    agents: { claude: { questions: true } },
  });
  assert.equal(hookAllowed(questionsOnly, "claude-code", "permission"), false);
  assert.equal(hookAllowed(questionsOnly, "claude-code", "question"), true);
  assert.equal(hookAllowed(questionsOnly, "codex", "permission"), false);
  assert.equal(hookAllowed(questionsOnly, "antigravity", "permission"), false);

  // Per-agent shorthands, aliases, off-muting and status kind filters.
  const mixed = parseAttentionConfig({
    mode: "hooks",
    status: { bell: false },
    agents: {
      "claude-code": { mode: "hooks", permissions: false, questions: true },
      codex: { mode: "hooks", autoMode: "intercept" },
      agy: "status",
    },
  });
  assert.equal(hookAllowed(mixed, "claude-code", "permission"), false);
  assert.equal(hookAllowed(mixed, "claude-code", "question"), true);
  assert.equal(hookAllowed(mixed, "codex", "permission"), true);
  assert.equal(mixed.agents.codex.autoMode, "intercept");
  assert.equal(hookAllowed(mixed, "antigravity", "permission"), false);
  assert.equal(statusAllowed(mixed, "permission", "antigravity"), true);
  assert.equal(statusAllowed(mixed, "bell", ""), false);

  const muted = parseAttentionConfig({ agents: { antigravity: "off" } });
  assert.equal(hookAllowed(muted, "antigravity", "permission"), false);
  assert.equal(statusAllowed(muted, "permission", "antigravity"), false);
  assert.equal(statusAllowed(muted, "permission", "agy"), false);
  assert.equal(statusAllowed(muted, "permission", "codex"), true);

  // Starter templates parse cleanly and match expected defaults.
  const defaultStarter = parseAttentionConfig(JSON.parse(starterConfig(false)));
  assert.equal(hookAllowed(defaultStarter, "claude-code", "permission"), true);
  assert.equal(hookAllowed(defaultStarter, "claude-code", "question"), true);
  assert.equal(hookAllowed(defaultStarter, "codex", "permission"), true);
  assert.equal(hookAllowed(defaultStarter, "antigravity", "permission"), false);
  assert.equal(statusAllowed(defaultStarter, "permission", "antigravity"), true);

  const statusStarter = parseAttentionConfig(JSON.parse(starterConfig(true)));
  assert.equal(statusStarter.mode, "status");
  assert.equal(hookAllowed(statusStarter, "codex", "permission"), false);

  // File loading respects custom home, strict error handling and non-strict fallback.
  const dir = mkdtempSync(join(tmpdir(), "tj-cfg-"));
  try {
    const file = configPath({ home: dir });
    assert.equal(loadAttentionConfig({ home: dir }).mode, "hooks");
    mkdirSync(join(dir, ".config", "rex-tabjump"), { recursive: true });
    writeFileSync(file, JSON.stringify({ mode: "status" }));
    assert.equal(loadAttentionConfig({ home: dir }).mode, "status");
    writeFileSync(file, "{bad json");
    assert.equal(loadAttentionConfig({ home: dir }).mode, "hooks");
    assert.throws(() => loadAttentionConfig({ home: dir, strict: true }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("attention setup plans and configures granular hooks and status-only syncing", () => {
  const cfg = parseAttentionConfig({
    mode: "hooks",
    agents: {
      "claude-code": { permissions: false, questions: true },
      codex: "hooks",
      antigravity: "status",
    },
  });
  // Without a config file, plain install leaves external hook files untouched.
  assert.deepEqual(planHooks(parseAttentionConfig({}), false, []), {});
  assert.deepEqual(planHooks(parseAttentionConfig({}), false, ["--status-only"]), {
    "claude-code": { permissions: false, questions: false },
    codex: { permissions: false },
    antigravity: { permissions: false },
  });
  assert.deepEqual(planHooks(parseAttentionConfig({}), false, ["--no-antigravity"]), {
    antigravity: { permissions: false },
  });
  // With a config file, install syncs every agent and allows CLI overrides.
  assert.deepEqual(planHooks(cfg, true, []), {
    "claude-code": { permissions: false, questions: true },
    codex: { permissions: true },
    antigravity: { permissions: false },
  });
  assert.deepEqual(planHooks(cfg, true, ["--status-only", "--codex"]), {
    "claude-code": { permissions: false, questions: false },
    codex: { permissions: true },
    antigravity: { permissions: false },
  });

  // Granular Claude hook configure installs only PreToolUse when permissions=false, questions=true.
  const settings: { hooks?: Record<string, { matcher?: string; hooks: { type: string; command: string; timeout: number }[] }[]> } = {};
  configure(settings, "claude-code", "/bin/node", { permissions: false, questions: true });
  assert.equal(settings.hooks?.PermissionRequest, undefined);
  assert.equal(settings.hooks?.PreToolUse?.length, 1);
  assert.equal(settings.hooks?.PreToolUse?.[0].matcher, "^AskUserQuestion$");
  configure(settings, "claude-code", "/bin/node", { permissions: false, questions: false });
  assert.equal(settings.hooks?.PreToolUse, undefined);
});

test("Codex auto-review detection respects transcript overrides, chunk boundaries and config precedence", () => {
  const dir = mkdtempSync(join(tmpdir(), "tj-codex-"));
  try {
    const home = join(dir, "home");
    const project = join(dir, "repo");
    const nested = join(project, "sub");
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(project, ".codex"), { recursive: true });
    mkdirSync(nested, { recursive: true });

    // Global config sets auto_review; comments and unrelated sections are ignored.
    assert.deepEqual(
      parseCodexToml(`
# approvals_reviewer = "user"
approval_policy = "on-request" # inline comment
approvals_reviewer = "auto_review"
[hooks.state]
approvals_reviewer = "user"
`),
      { approvalPolicy: "on-request", approvalsReviewer: "auto_review" },
    );
    assert.deepEqual(
      parseCodexToml(`
profile = "work"
approvals_reviewer = "user"
[profiles.work]
approvals_reviewer = "auto_review"
approval_policy = { reject = { rules = true } }
`),
      { approvalPolicy: "granular", approvalsReviewer: "auto_review" },
    );

    writeFileSync(
      join(home, ".codex", "config.toml"),
      'approval_policy = "on-request"\napprovals_reviewer = "auto_review"\n',
    );
    assert.equal(autoHandled({ ...sample, cwd: nested, permission_mode: "default" }, "codex", { home }), true);

    // Project config overrides global config.
    writeFileSync(join(project, ".codex", "config.toml"), 'approvals_reviewer = "user"\n');
    assert.equal(autoHandled({ ...sample, cwd: nested, permission_mode: "default" }, "codex", { home }), false);

    // Rollout transcript overrides config (including multi-chunk >128KB logs with UTF-8).
    const transcript = join(dir, "rollout.jsonl");
    const bigLine = JSON.stringify({ type: "response_item", payload: { text: "✓".repeat(60000) } });
    writeFileSync(
      transcript,
      [
        JSON.stringify({
          type: "turn_context",
          payload: { approval_policy: "on-request", approvals_reviewer: "auto_review" },
        }),
        bigLine,
        JSON.stringify({ type: "event_msg", payload: { type: "other", value: 1 } }),
      ].join("\n") + "\n",
    );
    assert.deepEqual(readCodexTranscript(transcript), {
      approvalPolicy: "on-request",
      approvalsReviewer: "auto_review",
    });
    assert.equal(
      autoHandled({ ...sample, cwd: nested, permission_mode: "default", transcript_path: transcript }, "codex", {
        home,
      }),
      true,
    );

    // A later thread_settings_applied switch back to user review wins over earlier turn_context and global config.
    writeFileSync(
      transcript,
      [
        JSON.stringify({
          type: "turn_context",
          payload: { approval_policy: "on-request", approvals_reviewer: "auto_review" },
        }),
        JSON.stringify({
          type: "event_msg",
          payload: { type: "thread_settings_applied", thread_settings: { approvals_reviewer: "user" } },
        }),
      ].join("\n") + "\n",
    );
    rmSync(join(project, ".codex", "config.toml"));
    assert.equal(
      autoHandled({ ...sample, cwd: nested, permission_mode: "default", transcript_path: transcript }, "codex", {
        home,
      }),
      false,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Claude and Antigravity auto-mode detection checks mode payloads, settings and CLI overrides", () => {
  const dir = mkdtempSync(join(tmpdir(), "tj-auto-"));
  try {
    const home = join(dir, "home");
    const cwd = join(dir, "work");
    mkdirSync(join(home, ".claude"), { recursive: true });
    mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
    mkdirSync(join(cwd, ".claude"), { recursive: true });

    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ permissions: { defaultMode: "auto" } }));
    // Explicit payload mode takes precedence over settings.json.
    assert.equal(autoHandled({ ...sample, cwd, permission_mode: "default" }, "claude-code", { home }), false);
    assert.equal(autoHandled({ ...sample, cwd, permission_mode: "auto" }, "claude-code", { home }), true);
    // Missing permission_mode falls back to settings files.
    assert.equal(autoHandled({ ...sample, cwd }, "claude-code", { home }), true);
    writeFileSync(
      join(cwd, ".claude", "settings.local.json"),
      JSON.stringify({ permissions: { defaultMode: "default" } }),
    );
    assert.equal(autoHandled({ ...sample, cwd }, "claude-code", { home }), false);

    // Antigravity settings.json and CLI flag overrides.
    const agyInput = {
      hookEventName: "PreToolUse",
      cwd,
      toolCall: { name: "run_command", id: "t1", args: { CommandLine: "pgrep -fl tessos", BypassSandbox: true } },
    };
    const agySettings = join(home, ".gemini", "antigravity-cli", "settings.json");
    writeFileSync(agySettings, JSON.stringify({ agentMode: "auto", toolPermission: "proceed-in-sandbox" }));
    assert.equal(autoHandled(agyInput, "antigravity", { home, antigravityArgs: "" }), true);
    // CLI --mode accept-edits overrides agentMode: "auto" in settings.json.
    assert.equal(autoHandled(agyInput, "antigravity", { home, antigravityArgs: "--mode accept-edits" }), false);
    // --dangerously-skip-permissions always skips even over strict toolPermission.
    writeFileSync(agySettings, JSON.stringify({ agentMode: "auto", toolPermission: "strict" }));
    assert.equal(autoHandled(agyInput, "antigravity", { home, antigravityArgs: "" }), false);
    assert.equal(
      autoHandled(agyInput, "antigravity", { home, antigravityArgs: "--dangerously-skip-permissions" }),
      true,
    );
    // --settings inline JSON and file path overrides.
    writeFileSync(agySettings, JSON.stringify({ agentMode: "default", toolPermission: "request-review" }));
    assert.equal(autoHandled(agyInput, "antigravity", { home, antigravityArgs: "" }), false);
    assert.equal(
      autoHandled(agyInput, "antigravity", {
        home,
        antigravityArgs: '--settings {"agentMode": "auto"}',
      }),
      true,
    );
    const overrideFile = join(dir, "override.json");
    writeFileSync(overrideFile, JSON.stringify({ toolPermission: "always-proceed" }));
    assert.equal(
      autoHandled(agyInput, "antigravity", { home, antigravityArgs: `--settings=${overrideFile}` }),
      true,
    );
    assert.deepEqual(parseAntigravityCli("--mode=auto -- --dangerously-skip-permissions"), { mode: "auto" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the installed Attention copy has every file its scripts load and no tests", () => {
  const files = runtimeFiles();
  assert.ok(files.includes("attention-watch.ts"));
  assert.ok(!files.some((name) => name.endsWith(".test.ts")));
  // Local imports, plus files found beside a script at run time.
  const reference = /from "\.\/([^"]+)"|import\("\.\/([^"]+)"\)|join\(import\.meta\.dirname, "([^"]+)"\)/g;
  for (const file of files.filter((name) => name.endsWith(".ts"))) {
    const text = readFileSync(join(import.meta.dirname, file), "utf8");
    for (const match of text.matchAll(reference)) {
      const needed = match[1] ?? match[2] ?? match[3];
      assert.ok(files.includes(needed), `${file} needs ${needed}`);
    }
  }
});

test("panels open with a Node path that outlives an upgrade", () => {
  const cellar = "/opt/homebrew/Cellar/node/26.15.0/bin/node";
  assert.equal(panelNode("/opt/homebrew/bin/node", cellar), "/opt/homebrew/bin/node");
  assert.equal(panelNode("node", cellar), cellar);
});

test("the page gets longer to connect once RexWeb has accepted the pane", async () => {
  const { attachAttention } = await import("./attention-web.ts");
  const dir = mkdtempSync(join(tmpdir(), "attention-wait-"));
  const path = join(dir, "s");
  const run = (accept: boolean) =>
    new Promise<{ ms: number; reason: string }>((resolve) => {
      let began = 0;
      const server = createServer((socket) => {
        socket.on("data", (data) => {
          for (const line of data.toString().trim().split("\n")) {
            const message = JSON.parse(line);
            if (message.panel) {
              began = Date.now();
              if (accept) web.registered();
            } else if (message.type === "fallback") {
              web.stop();
              server.close();
              resolve({ ms: Date.now() - began, reason: message.reason });
            }
          }
        });
      });
      let web: ReturnType<typeof attachAttention>;
      server.listen(path, () => {
        web = attachAttention(path, "token", "block", () => {}, { silent: 100, accepted: 400 });
      });
    });
  try {
    const silent = await run(false);
    assert.match(silent.reason, /never accepted/);
    const slow = await run(true);
    assert.match(slow.reason, /page never connected/);
    assert.ok(slow.ms >= 300, `fell back after ${slow.ms}ms`);
  } finally {
    process.stdin.removeAllListeners("data").pause();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new alert retries RexWeb, but not in a burst or under the user's hands", () => {
  const idle = { focused: false, allTabs: false };
  assert.equal(retryWeb(30000, idle), true);
  assert.equal(retryWeb(30000), true);
  assert.equal(retryWeb(2000, idle), false);
  assert.equal(retryWeb(60000, { ...idle, focused: true }), false);
  assert.equal(retryWeb(60000, { ...idle, allTabs: true }), false);
});

test("spoken alerts name the tab and never hand say a command", () => {
  const n = { title: "Rebuild index", session: "API", kind: "done" as const };
  assert.equal(sentence(n), "Rebuild index in API is done.");
  assert.equal(sentence({ ...n, title: "✳ Fix [[volm 1]] build", kind: "error" }), "Fix volm 1 build in API has an error.");
  assert.equal(sentence({ ...n, session: "3fa9c1", title: "✳", kind: "question" }), "A tab has a question.");
});

test("speech settles on one alert per pane, skips handled ones and respects the switch", async () => {
  const queue = new Inbox();
  const said: string[] = [];
  let on = true;
  const speaker = new Speaker(
    (id) => queue.items.find((n) => n.blockId === id),
    () => on,
    async (text) => void said.push(text),
    10,
  );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
  const tell = (from: Source, signal: Signal, request?: typeof cmd) => {
    if (queue.update(from, signal, request)) speaker.announce(from.blockId);
  };
  tell(src, bell);
  tell(src, permission);
  await settle();
  // The hook for the same request replaces the notice without a repeat.
  tell(src, { ...permission, at: permission.at + 900 }, cmd);
  await settle();
  assert.deepEqual(said, ["Rebuild index in API needs permission."]);
  tell({ ...src, blockId: "2" }, bell);
  queue.items = [];
  await settle();
  on = false;
  tell({ ...src, blockId: "3" }, bell);
  await settle();
  assert.equal(said.length, 1);
});

test("the Speak switch persists and the terminal header toggles it", () => {
  const dir = mkdtempSync(join(tmpdir(), "tabjump-speak-"));
  try {
    const file = join(dir, "state", "speak");
    assert.equal(speaking(file), false);
    setSpeaking(true, file);
    assert.equal(speaking(file), true);
    setSpeaking(false, file);
    setSpeaking(false, file);
    assert.equal(speaking(file), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const speak of [false, true]) {
    const frame = render({ items: [], focused: false, speak }, 66, 12, 0);
    const header = frame.text.split("\x1b[2;1H")[0].replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    const hit = frame.hits.find((h) => h.action.type === "speak")!;
    assert.deepEqual(hit.action, { type: "speak", on: !speak });
    assert.equal(header.slice(hit.x - 1, hit.end).trim(), speak ? "[x] Speak" : "[ ] Speak");
  }
});
