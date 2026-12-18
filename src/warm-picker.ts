// One process per live Rex config. The config owns stdin, the native window
// owns a second private pipe. Neither pipe is available to the web page.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { tabKey } from "./hop.ts";
import { jump, loadRemoteTabs, loadTabs, readHistory, rename, rex, type Tab } from "./tabs.ts";

type Opening = {
  id: number;
  block: string;
  client: string;
  session?: string;
  local?: Promise<Tab[]>;
  remote?: Promise<Tab[]>;
  busy?: boolean;
};

type Reply = (code: number, data: object) => void;

export function warmPicker(helper: string, url: string, mark: (step: string) => void, geometry: object) {
  try {
    const cfg = readFileSync(join(process.env.HOME ?? "", ".rexweb/config.json"), "utf8");
    if (JSON.parse(cfg).engine === "chromium") {
      process.stdout.write("-", () => process.exit(0));
      return;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  const native = spawn(helper, [], { stdio: ["pipe", "pipe", "inherit"] });
  function stop() {
    native.stdin.end();
    process.exit(0);
  }
  native.on("error", stop);
  native.on("exit", stop);
  native.stdin.on("error", stop);
  process.stdout.on("error", stop);
  for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const) process.on(signal, stop);
  const send = (message: object) => native.stdin.write(JSON.stringify(message) + "\n");

  // A detached child can outlive a config reload. Only a live Lua instance
  // answers pings. Don't start WebKit or read tabs for a config check.
  let unanswered = 0;
  let started = false;
  let serial = 0;
  let active: Opening | undefined = { id: 0, block: "", client: "" };
  let showing = 0;
  function ping() {
    if (++unanswered > 2) return stop();
    process.stdout.write("?");
  }
  const input = createInterface({ input: process.stdin });
  input.on("close", stop);
  input.on("line", line => {
    if (line === "pong") {
      unanswered = 0;
      if (!started) {
        started = true;
        send({ ...geometry, load: url });
      }
      return;
    }
    const request = JSON.parse(line);
    if (!request.block || !request.client) return;
    const id = ++serial;
    active = { id, block: request.block, client: request.client, session: request.session };
    showing = performance.now();
    send({ show: id, block: request.block, history: readHistory() });
  });
  createInterface({ input: native.stdout }).on("line", line => {
    if (line === "ready") {
      active = undefined;
      process.stdout.write("+");
      mark("warm picker ready");
    } else if (line === "ordered " + active?.id || line === "focused " + active?.id) {
      mark(`warm ${line} in ${(performance.now() - showing).toFixed(2)}ms`);
    } else if (active && line === "failed " + active.id) {
      // No suitable native window. An explicit CLI origin bypasses the
      // shortcut and uses the original floating pane without recursing.
      const { session, block } = active;
      active = undefined;
      if (session) void rex(["do", "-s", session, "-b", block, "--origin", "cli", "tabjump_web_open"])
        .catch(() => mark("could not open fallback pane"));
    } else if (line === "hidden " + active?.id) {
      active = undefined;
    }
  });
  ping();
  setInterval(ping, 10000);

  // An opening owns its promises. A previous web request can complete
  // after Escape, after focus loss or even during the next opening.
  return async (route: string, id: string | null, data: unknown, reply: Reply) => {
    const view = active;
    const stale = () => reply(409, { error: "The picker has changed." });
    if (!view || id !== String(view.id)) return stale();
    if (route === "GET tabs") {
      view.local ??= loadTabs(view.block);
      const tabs = await view.local;
      if (view !== active) return stale();
      return reply(200, { tabs, history: readHistory() });
    }
    if (!view.id) return stale(); // preloading only reads local tabs
    if (route === "GET more") {
      view.remote ??= loadRemoteTabs().catch(() => []);
      const tabs = await view.remote;
      return view === active ? reply(200, { tabs }) : stale();
    }
    const hide = () => {
      if (view !== active) return;
      active = undefined;
      send({ hide: view.id });
    };
    if (route === "POST close") {
      hide();
      return reply(200, {});
    }
    if (route !== "POST jump" && route !== "POST rename") return reply(404, {});
    if (view.busy) return stale();
    view.busy = true;
    try {
      const fields = (data ?? {}) as Record<string, unknown>;
      // A cached row may have changed position. Resolve its identity only
      // against the new listing. Never send a caller-supplied ID to Rex.
      const local = await (view.local ??= loadTabs(view.block));
      const find = (tabs: Tab[]) => tabs.find(tab => tabKey(tab) === fields.key);
      const tab = find(local) ?? (view.remote && find(await view.remote));
      if (view !== active) return stale();
      if (!tab) return reply(409, { error: "That tab is no longer open." });
      if (route === "POST rename") {
        if (typeof fields.title !== "string") return reply(400, { error: "Missing title." });
        await rename(tab, fields.title);
      } else {
        await jump(tab, local.find(t => t.current), view.client);
        hide();
      }
      reply(200, {});
    } finally {
      view.busy = false;
    }
  };
}
