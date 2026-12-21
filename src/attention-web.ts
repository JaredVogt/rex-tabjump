// Relay changes from the existing local listener to a single RexWeb page.
// The page can select an existing notice ID, never a command or target pane.
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import type { ServerResponse } from "node:http";
import { titles, type Display, type Action } from "./attention.ts";

export function noticeAction(frame: Display | undefined, type: unknown, id: unknown): Action | undefined {
  if (type !== "allow" && type !== "deny" && type !== "jump" && type !== "dismiss") return;
  const item = frame?.items.find((n) => n.id === id);
  if (!item || ((type === "allow" || type === "deny") && !item.reply)) return;
  return { type, id: item.id };
}

export function attachAttention(path: string, token: string, blockId: string, done: () => void) {
  const socket = createConnection(path);
  let stream: ServerResponse | undefined;
  let frame: Display | undefined;
  let pendingView = "attention";
  let timer: NodeJS.Timeout;
  function write(value: object) {
    if (!socket.destroyed) socket.write(JSON.stringify(value) + "\n");
  }
  function publish(event: object) {
    stream?.write("data: " + JSON.stringify(event) + "\n\n");
  }
  function display() {
    if (frame) publish({ frame, titles });
  }
  function startTimer() {
    clearTimeout(timer);
    timer = setTimeout(() => write({ type: "fallback" }), 5000);
  }
  socket.once("connect", () => {
    write({ panel: token, blockId });
    if (!stream) startTimer();
  });
  socket.on("error", () => socket.destroy());
  socket.once("close", () => {
    clearTimeout(timer);
    stream?.end();
    done();
  });
  createInterface({ input: socket }).on("line", (line) => {
    frame = JSON.parse(line);
    display();
  });
  // During a focus transition Rex can deliver an early key to the
  // terminal before WebKit has the keyboard. Do not forward pasted text.
  const input = process.stdin;
  if (input.isTTY) input.setRawMode(true);
  let pasting = false;
  input.setEncoding("utf8").on("data", (text: string) => {
    if (pasting || text.includes("\x1b[200~")) {
      pasting = !text.includes("\x1b[201~");
      return;
    }
    const mode = /^\x1b\[(91|92)~/.exec(text);
    if (mode) {
      pendingView = mode[1] === "91" ? "all" : "attention";
      publish({ view: pendingView });
      text = text.slice(mode[0].length);
    }
    const special: Record<string, string> = {
      "\x1b": "Escape",
      "\x1b[A": "ArrowUp",
      "\x1b[B": "ArrowDown",
      "\r": "Enter",
      "\x7f": "Backspace",
    };
    const key = special[text] || (/^[a-z0-9/]$/i.test(text) ? text : "");
    if (key) publish({ key });
  });

  return {
    listen(res: ServerResponse) {
      stream?.end();
      stream = res;
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      });
      res.write("retry: 400\n\n");
      clearTimeout(timer);
      publish({ view: pendingView });
      display();
      res.on("close", () => {
        if (stream === res) {
          stream = undefined;
          if (!socket.destroyed) startTimer();
        }
      });
    },
    action(input: unknown) {
      if (!input || typeof input !== "object") return false;
      const { type, id, on, height, allTabs, dpr, viewportW, viewportH } = input as Record<string, unknown>;
      if (
        type === "layout" &&
        typeof height === "number" &&
        Number.isFinite(height) &&
        typeof allTabs === "boolean"
      ) {
        pendingView = allTabs ? "all" : "attention";
        const extra: Record<string, number> = {};
        if (typeof dpr === "number" && Number.isFinite(dpr) && dpr >= 0.5 && dpr <= 6) extra.dpr = dpr;
        if (typeof viewportW === "number" && Number.isFinite(viewportW) && viewportW >= 0 && viewportW <= 20000)
          extra.viewportW = viewportW;
        if (typeof viewportH === "number" && Number.isFinite(viewportH) && viewportH >= 0 && viewportH <= 20000)
          extra.viewportH = viewportH;
        write({ type, height, allTabs, ...extra });
        return true;
      }
      if (type === "speak" && typeof on === "boolean") {
        write({ type, on });
        return true;
      }
      if (type === "focus" || type === "return" || type === "hide" || type === "back") {
        write({ type });
        return true;
      }
      const action = noticeAction(frame, type, id);
      if (!action || (pendingView === "all" && (type === "allow" || type === "deny"))) return false;
      write(action);
      return true;
    },
    picked() {
      write({ type: "picked" });
    },
    stop() {
      clearTimeout(timer);
      stream?.end();
      socket.destroy();
    },
  };
}
