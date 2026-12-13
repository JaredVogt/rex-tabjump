#!/usr/bin/env node
// One listener per macOS account. All terminal content stays in memory.
// Only the local Rex server is observed. Nothing here starts a Rex server.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  clean,
  eventChange,
  Inbox,
  sameTab,
  type Action,
  type Notice,
  type RexEvent,
  type Source,
} from "./attention.ts";
import { type Hook, socketPath, stateDir } from "./attention-hook.ts";
import { jumpToPane, readHistory, rex } from "./tabs.ts";

const exec = promisify(execFile);
const panelScript = join(import.meta.dirname, "attention-panel.ts");
const marker = join(stateDir, "panel");
const rexBin = process.env.REX_BIN_DIR ? join(process.env.REX_BIN_DIR, "rex") : "rex";
const api = async <T>(...args: string[]): Promise<T> =>
  JSON.parse(await rex(["--autostart=false", "--timeout", "3s", ...args]));
type Block = { block_id: string; label: string; owner?: string };
type Layer = {
  layer_id: string;
  kind: string;
  blocks: Block[];
  minimized?: boolean;
};
type Placement = { left: number; top: number; columns: number; rows: number };
type Win = { window_id: string; label: string; focused_block_id: string; layers: Layer[] };
type View = { session_id: string; label: string; active_window_id?: string; windows?: Win[] };
type Client = {
  client_id: string;
  info?: { kind: string; platform: string };
  principal?: { transport: string };
  connection_state: string;
};
type Location = { sessionId: string; windowId: string; win: Win };
type Panel = Location & {
  id: string;
  token: string;
  client: string;
  origin: string;
  layer: string;
  connection?: Socket;
  height: number;
  placement: Placement;
  focused: boolean;
  last?: string;
};

function inspect(target: string) {
  return api<View>("session", "inspect", target, "--json");
}
function blockIn(win: Win, block: string) {
  return win.layers.flatMap((l) => l.blocks).find((b) => b.block_id === block);
}
// Rex attaches the Mac client to many sessions. Its last-focused preference
// disambiguates them (the same preference RexWeb uses). Never guess from
// the attached session list or from the launch agent's environment.
export async function focusedSession(): Promise<string> {
  const { stdout } = await exec("/usr/bin/defaults", ["export", "com.superlogical.rex", "-"], {
    timeout: 2000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const data = stdout.match(/<key>Workspace\.lastFocusedSession<\/key>\s*<data>([^<]+)<\/data>/)?.[1];
  if (!data) return "";
  const id = JSON.parse(Buffer.from(data, "base64").toString()).sessionID;
  return typeof id === "string" && id.startsWith("session:") ? id : "";
}

async function current(): Promise<Location | undefined> {
  const sessionId = await focusedSession();
  if (!sessionId) return;
  const view = await inspect(sessionId).catch(() => undefined);
  if (!view) return;
  const win = view.windows?.find((w) => w.window_id === view.active_window_id);
  if (win) return { sessionId, windowId: win.window_id, win };
}

async function localClient(where: Location) {
  const { clients } = await api<{ clients: Client[] }>("client", "ls", "--json");
  const apps = (clients ?? []).filter(
    (c) =>
      c.info?.kind === "app" &&
      c.info.platform === "macos" &&
      c.principal?.transport === "unix" &&
      c.connection_state === "connected",
  );
  const owner = blockIn(where.win, where.win.focused_block_id)?.owner;
  return apps.find((c) => c.client_id === owner)?.client_id ?? (apps.length === 1 ? apps[0].client_id : "");
}

async function source(blockId: string, sessionId = blockId): Promise<Source | undefined> {
  const view = await inspect(sessionId);
  const win = view.windows?.find((w) => blockIn(w, blockId));
  if (!win) return;
  const block = blockIn(win, blockId)!;
  let title = clean(win.label);
  if (!title || /^Window [0-9a-f]{8}$/.test(title)) {
    const t = await api<{ title?: string }>("block", "call", "-s", view.session_id, "-b", blockId, "title").catch(
      () => null,
    );
    title = clean(t?.title) || clean(block.label) || blockId.slice(-6);
  }
  return {
    sessionId: view.session_id,
    windowId: win.window_id,
    blockId,
    session: clean(view.label) || view.session_id.slice(-6),
    title,
  };
}

// Measure against the underlying pane before creating the floating layer.
// Keep that origin fixed as notices change the height of the panel.
async function measure(loc: Location): Promise<Placement> {
  return api<Placement>(
    "do",
    "-s",
    loc.sessionId,
    "-b",
    loc.win.focused_block_id,
    "tabjump_attention",
    "measure=true",
    "--json",
  );
}
export function attentionBounds({ left, top, columns, rows }: Placement, items: Notice[]) {
  const width = Math.min(0.94, 66 / (columns || 150), 1 - left);
  const count = items.reduce((n, item) => {
    const base = n + 2 + (item.text ? 1 : 0);
    if (!item.reply) return base;
    if (item.reply.options) return base + 2;
    return base + 1 + Math.ceil(item.reply.command.length / 56) + Math.ceil(item.reply.cwd.length / 56);
  }, 4);
  const height = Math.min(0.76, 1 - top, Math.max(0.08, count / (rows || 46)));
  return [left, top, width, height];
}

// Prove that the process waiting on stdin belongs to this pane. Shared
// Codex servers may inherit a different terminal's REX_BLOCK.
export async function belongsTo(pid: number, foreground: number): Promise<boolean> {
  if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(foreground)) return false;
  for (let i = 0; i < 10 && pid > 1; i++) {
    if (pid === foreground) return true;
    const { stdout } = await exec("/bin/ps", ["-o", "ppid=", "-p", String(pid)], { timeout: 600 });
    pid = Number(stdout.trim());
  }
  return false;
}
async function hookSource(h: Hook) {
  if (h.agent === "codex" && h.conversation) {
    const match = await api<{ block_id?: string; session_id?: string }>(
      "do",
      "--all",
      join(import.meta.dirname, "attention-origin.lua"),
      "--args",
      JSON.stringify({ conversation: h.conversation }),
      "--json",
    );
    if (match.block_id && match.session_id) return source(match.block_id, match.session_id);
    return;
  }
  if (!/^block:[0-9a-f-]{36}$/.test(h.blockId)) return;
  const src = await source(h.blockId);
  if (!src) return;
  const p = await api<{ foreground?: { pid: number; name: string } }>(
    "block",
    "call",
    "-s",
    src.sessionId,
    "-b",
    src.blockId,
    "process",
  );
  const fg = p.foreground;
  const names = {
    codex: /^codex(?:\.exe)?$/,
    "claude-code": /^claude(?:\.exe)?$/,
    antigravity: /^(?:antigravity|agy)$/,
  };
  if (fg && names[h.agent].test(fg.name) && (await belongsTo(h.pid, fg.pid))) return src;
}

const inbox = new Inbox();
let panel: Panel | undefined;
const requests = new Map<number, { hook: Hook; socket: Socket }>();
let pending = Promise.resolve();
function schedule(work: () => Promise<void>) {
  pending = pending.then(work).catch(() => {
    console.error("Attention: Rex request unavailable. Will retry on the next change.");
  });
}
function remove(item: Notice, behavior?: "allow" | "deny") {
  inbox.remove(item.id);
  const request = requests.get(item.id);
  if (request) {
    requests.delete(item.id);
    request.socket.end(JSON.stringify({ nonce: request.hook.nonce, behavior }) + "\n");
  }
}
function clear() {
  for (const n of inbox.items) remove(n);
  detach();
}
function detach() {
  const p = panel;
  panel = undefined;
  if (!p) return;
  if (existsSync(marker) && readFileSync(marker, "utf8").trim() === p.id) rmSync(marker, { force: true });
  // Ending the connection lets the block's own process exit. It can't
  // accidentally close another block that has since joined the layer.
  p.connection?.end();
}
function send(message?: string) {
  if (!panel?.connection) return;
  const frame = JSON.stringify({ items: inbox.items, focused: panel.focused, message });
  if (frame === panel.last && !message) return;
  panel.last = frame;
  panel.connection.write(frame + "\n");
}

async function open(loc: Location) {
  const client = await localClient(loc);
  if (!client) return;
  const placement = await measure(loc);
  const box = attentionBounds(placement, inbox.items);
  const token = randomUUID();
  const made = await api<{ block_ids: string[]; layer_id: string }>(
    "api",
    "call",
    "-s",
    loc.sessionId,
    "session.new_layer",
    JSON.stringify({
      window_id: loc.windowId,
      bounds: box,
      focus: false,
      idempotency_key: token,
      layout: {
        block: {
          label: "Tab Jump · Attention",
          flavor: "com.superlogical.terminal.shell",
          options: { command: [process.execPath, panelScript, socketPath, token] },
        },
      },
    }),
  );
  panel = {
    ...loc,
    id: made.block_ids[0],
    layer: made.layer_id,
    origin: loc.win.focused_block_id,
    token,
    client,
    placement,
    height: box[3],
    focused: false,
  };
  setTimeout(
    () =>
      schedule(async () => {
        if (panel?.token === token && !panel.connection) clear();
      }),
    5000,
  ).unref();
}

async function refresh(loc?: Location) {
  if (!inbox.items.length) return detach();
  loc ??= await current();
  if (!loc) return clear();
  for (const n of inbox.items) if (sameTab(n, loc)) remove(n);
  if (!inbox.items.length) return detach();
  if (panel && !sameTab(loc, panel)) detach();
  if (!panel) return open(loc);
  const p = panel;
  const layer = loc.win.layers.find((l) => l.layer_id === p.layer);
  if (!layer || layer.minimized) return clear();
  p.focused = loc.win.focused_block_id === p.id;
  if (!p.focused && loc.win.focused_block_id) p.origin = loc.win.focused_block_id;
  const box = attentionBounds(p.placement, inbox.items);
  if (box[3] !== p.height) {
    p.height = box[3];
    await api(
      "api",
      "call",
      "-s",
      p.sessionId,
      "session.resize_layer",
      JSON.stringify({ layer_id: p.layer, bounds: box }),
    ).catch(() => {});
  }
  send();
}

async function restore(p: Panel, loc: Location) {
  if (loc.win.focused_block_id === p.id && blockIn(loc.win, p.origin)) {
    await api("api", "call", "-s", p.sessionId, "session.focus_block", JSON.stringify({ block_id: p.origin }));
  }
}
async function action(p: Panel, a: Action) {
  if (p !== panel) return;
  const loc = await current();
  if (!loc || !sameTab(p, loc)) return refresh(loc);
  p.last = undefined;
  if (a.type === "return" || a.type === "hide") {
    await restore(p, loc);
    if (a.type === "hide") return clear();
    return refresh();
  }
  if (a.type === "back") {
    const { from, to } = readHistory();
    const key = to === ["", loc.sessionId, loc.windowId].join("\t") ? from : to;
    const [host, sessionId, windowId] = key.split("\t");
    if (host || !sessionId || !windowId) return send("Use regular Tab Jump for more history.");
    const target = (await inspect(sessionId)).windows?.find((w) => w.window_id === windowId);
    if (!target || sameTab(loc, { sessionId, windowId })) return send("No previous tab.");
    await jumpToPane(
      p.client,
      { host: "", sessionId: p.sessionId, windowId: p.windowId },
      { host, sessionId, windowId },
      target.focused_block_id,
    );
    detach();
    return;
  }
  const item = inbox.items.find((it) => it.id === a.id);
  if (!item) return send("This alert has changed.");
  if (a.type === "dismiss") {
    remove(item);
    return refresh(loc);
  }
  const latest = await source(item.blockId).catch(() => undefined);
  if (!latest || !sameTab(item, latest) || sameTab(item, loc)) {
    remove(item);
    return refresh(loc);
  }
  if (a.type === "jump") {
    // Release the original prompt before displaying its tab.
    if (item.reply) remove(item);
    await jumpToPane(
      p.client,
      { host: "", sessionId: p.sessionId, windowId: p.windowId },
      { host: "", ...latest },
      item.blockId,
    );
    for (const n of inbox.items) if (sameTab(n, item)) remove(n);
    detach();
    if (inbox.items.length) setTimeout(() => schedule(() => refresh()), 220);
    return;
  }
  const req = requests.get(item.id);
  if (
    (a.type === "allow" || a.type === "deny") &&
    req &&
    !req.socket.destroyed &&
    loc.win.focused_block_id === p.id &&
    (await hookSource(req.hook))?.blockId === latest.blockId &&
    !req.socket.destroyed
  ) {
    remove(item, a.type);
    await restore(p, loc);
    return refresh();
  }
  send("Focus with ⌘O or review this request in its tab.");
}

async function changed(c: NonNullable<ReturnType<typeof eventChange>>) {
  if (c.blockId === panel?.id) {
    if (c.closed) clear();
    return;
  }
  if (!c.signal) {
    const old = inbox.items.find((it) => it.blockId === c.blockId);
    if (old && (c.closed || (!old.reply && old.kind !== "bell"))) {
      remove(old);
      await refresh();
    }
    return;
  }
  const [src, loc] = await Promise.all([source(c.blockId, c.sessionId), current()]);
  if (!src || !loc || sameTab(src, loc)) return;
  if (inbox.update(src, c.signal)) await refresh(loc);
}

async function acceptHook(socket: Socket, h: Hook & { options?: { label: string; description: string }[] }) {
  if (
    !["codex", "claude-code", "antigravity"].includes(h.agent) ||
    typeof h.command !== "string" ||
    typeof h.cwd !== "string" ||
    !Number.isSafeInteger(h.pid) ||
    typeof h.nonce !== "string"
  )
    return socket.end();
  if (h.options) {
    if (
      h.agent !== "claude-code" ||
      !Array.isArray(h.options) ||
      h.options.length !== 2 ||
      !h.options.every((o) => o && clean(o.label) === o.label && clean(o.description) === o.description)
    )
      return socket.end();
  } else if (!/^[\x20-\x7e]{1,120}$/.test(h.command) || !/^\/[\x20-\x7e]{1,119}$/.test(h.cwd)) return socket.end();
  const [src, loc] = await Promise.all([hookSource(h), current()]);
  if (!src || !loc || sameTab(src, loc) || socket.destroyed) return socket.end();
  const item = inbox.update(
    src,
    {
      kind: h.options ? "question" : "permission",
      app: h.agent,
      text: clean(h.reason) || "Run this command?",
      at: Date.now(),
    },
    { command: h.command, cwd: h.cwd, options: h.options },
  );
  if (!item) return socket.end();
  requests.set(item.id, { hook: h, socket });
  socket.once("close", () =>
    schedule(async () => {
      if (requests.has(item.id)) {
        remove(item);
        await refresh();
      }
    }),
  );
  await refresh(loc);
  if (!panel) remove(item);
}

function connect(socket: Socket) {
  socket.on("error", () => socket.destroy());
  socket.setTimeout(4000, () => socket.destroy());
  let associated: Panel | undefined,
    first = true;
  createInterface({ input: socket }).on("line", (line) => {
    if (line.length > 4096) return socket.destroy();
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return socket.destroy();
    }
    if (!message || typeof message !== "object") return socket.destroy();
    if (first) {
      first = false;
      if (message.panel) {
        schedule(async () => {
          if (
            !panel ||
            panel.connection ||
            panel.id !== message.blockId ||
            panel.token !== message.panel ||
            socket.destroyed
          ) {
            socket.destroy();
            return;
          }
          associated = panel;
          panel.connection = socket;
          socket.setTimeout(0);
          writeFileSync(marker, panel.id + "\n", { mode: 0o600 });
          send();
        });
      } else {
        socket.setTimeout(31000);
        schedule(async () => {
          try {
            await acceptHook(socket, message);
          } catch {
            socket.end();
          }
        });
      }
    } else if (associated) {
      const p = associated;
      schedule(async () => {
        try {
          await action(p, message);
        } catch {
          if (p === panel) send("Could not switch. Check Rex Remote Control.");
        }
      });
    } else socket.destroy();
  });
  socket.once("close", () =>
    schedule(async () => {
      if (associated && panel === associated) clear();
    }),
  );
}

async function listen() {
  process.umask(0o077);
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  chmodSync(stateDir, 0o700);
  if (existsSync(socketPath)) {
    const stale = await new Promise<boolean>((resolve) => {
      const probe = createConnection(socketPath);
      probe.once("connect", () => {
        probe.destroy();
        resolve(false);
      });
      probe.once("error", (e: NodeJS.ErrnoException) => resolve(e.code === "ECONNREFUSED"));
    });
    if (!stale) throw new Error("Attention listener is already running.");
    rmSync(socketPath);
  }
  rmSync(marker, { force: true });
  const server = createServer(connect);
  server.listen(socketPath);
  let stream: ReturnType<typeof spawn> | undefined;
  function stop() {
    clear();
    stream?.kill();
    server.close();
    process.exit(0);
  }
  process.on("SIGTERM", stop).on("SIGINT", stop);
  let scheduled = false;
  function reconcile() {
    if (!inbox.items.length || scheduled) return;
    scheduled = true;
    setTimeout(
      () =>
        schedule(async () => {
          try {
            await refresh();
          } finally {
            scheduled = false;
          }
        }),
      110,
    );
  }
  // Session selection is local to the Mac app. It need not change any
  // session's active tab. Poll only while there is something to display.
  setInterval(reconcile, 1200).unref();
  function follow() {
    const child = spawn(rexBin, ["--autostart=false", "events", "--all", "--json"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    stream = child;
    child.on("error", () => console.error("Could not start rex events."));
    child.on("close", () => {
      schedule(async () => clear());
      setTimeout(follow, 4000);
    });
    const latest = new Map<string, NonNullable<ReturnType<typeof eventChange>>>();
    createInterface({ input: child.stdout }).on("line", (line) => {
      let msg: RexEvent;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.type === "session_destroyed") {
        schedule(async () => {
          for (const item of inbox.items) if (item.sessionId === msg.payload?.session_id) remove(item);
          await refresh();
        });
      }
      if (msg.payload?.event?.type === "session_view_changed" && msg.payload.session_id === panel?.sessionId)
        reconcile();
      const c = eventChange(msg);
      if (!c) return;
      const before = latest.get(c.blockId);
      if (before?.signal && c.signal?.kind === "bell" && before.signal.kind !== "bell") return;
      latest.set(c.blockId, c);
      if (!before)
        setTimeout(
          () =>
            schedule(async () => {
              const change = latest.get(c.blockId)!;
              latest.delete(c.blockId);
              await changed(change);
            }),
          90,
        );
    });
  }
  follow();
}
if (import.meta.main) await listen();
