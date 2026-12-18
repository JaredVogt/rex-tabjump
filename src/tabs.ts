// Shared by the terminal panel (tabjump.ts) and the web panel
// (tabjump-web.ts): reads every tab in every Rex session, labels them, and
// jumps to one.

import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { tabKey, type History } from "./hop.ts";

// Label letters. j and k are left out: they move the selection.
export const ALPHABET = "asdfghlqwertyuiopzxcvbnm";
const REX = process.env.REX_BIN_DIR ? join(process.env.REX_BIN_DIR, "rex") : "rex";
export const SELF_BLOCK = process.env.REX_BLOCK ?? "";
const CLIENT = process.env.TABJUMP_CLIENT ?? "";
const TERMINAL = "com.superlogical.terminal";
const REXWEB =
  process.env.TABJUMP_REXWEB ??
  join(process.env.HOME ?? "", "Applications/RexWeb.app/Contents/Resources/rexweb");
// Reads and switches tabs on other hosts; see the top of that file.
const REMOTE = join(import.meta.dirname, "remote.lua");
// Set when the panel was opened from a tab on another host: that tab's
// session, and the host as the app names it. Closing the panel without
// jumping goes back there.
const RETURN_SESSION = process.env.TABJUMP_RETURN ?? "";
const RETURN_HOST = process.env.TABJUMP_RETURN_HOST ?? "";
// The session on this machine the panel last saw you in, kept for init.lua:
// opened from a tab on another host, the panel appears in that session.
// Rex doesn't say which session you used last, so this is what the panel
// knows: where it was opened and where it took you. A session you went to
// some other way isn't noticed.
const LAST_LOCAL = join(
  process.env.XDG_STATE_HOME || join(process.env.HOME ?? "", ".local/state"),
  "rex-tabjump",
  "last-session",
);

function rememberLocal(sessionId: string): void {
  if (sessionId === "") return;
  try {
    mkdirSync(dirname(LAST_LOCAL), { recursive: true });
    writeFileSync(LAST_LOCAL, `${sessionId}\n`);
  } catch {
    // Only a convenience: without it init.lua picks a session itself.
  }
}

// The panel's last jump, for 9 to go back: see History in hop.ts.
const LAST_JUMP = join(dirname(LAST_LOCAL), "last-jump.json");

export function readHistory(): History {
  try {
    const found = obj(JSON.parse(readFileSync(LAST_JUMP, "utf8")));
    return { from: str(found.from), to: str(found.to) };
  } catch {
    return { from: "", to: "" };
  }
}

type Destination = Pick<Tab, "host" | "sessionId" | "windowId">;
function rememberJump(from: Destination | undefined, to: Destination & { current: boolean }): void {
  if (to.current) return; // staying put changes nothing
  try {
    mkdirSync(dirname(LAST_JUMP), { recursive: true });
    writeFileSync(LAST_JUMP, JSON.stringify({ from: from === undefined ? "" : tabKey(from), to: tabKey(to) }) + "\n");
  } catch {
    // Only a convenience: without it 9 has nowhere to go.
  }
}

export type Tab = {
  // The machine the tab is on, as `rex hosts` names it; "" for this one.
  host: string;
  sessionId: string;
  session: string;
  windowId: string;
  title: string;
  renamed: boolean; // the title is a name you gave the tab
  ownTitle: string; // the title it has, or would have, without one
  // What the program in the tab reports, in Rex's words: "working",
  // "blocked", "done" or "error". "failed" when it reports nothing and its last command failed; ""
  // when there is nothing to say.
  status: string;
  // What a blocked program needs from you: "permission", "question" or
  // "auth"; "" when it didn't say or isn't blocked.
  kind: string;
  message: string; // the sentence that came with the status, or ""
  app: string; // who reported it, such as "claude-code", or ""
  since: number; // when the status last changed, in ms since 1970; 0 if unknown
  program: string; // what is running in front: "claude", "zsh", "browser"; or ""
  exit: number; // the last command's exit code; 0 when it passed or isn't known
  cwd: string; // the folder the tab is in, with ~ for home; or ""
  branch: string; // that folder's git branch, or ""
  panes: number;
  floating: number; // how many of those panes float
  page: string; // the page in the tab's browser pane, or ""
  pageTabs: number; // how many tabs that browser pane holds
  pageLoading: boolean;
  active: boolean; // the tab its session shows when you switch to the session
  clients: string[]; // the apps that have the tab's session open, by name
  current: boolean;
  label: string;
  // The pane to focus on arrival, when the tab's own choice would be a
  // rexweb browser pane; empty to leave the choice to Rex.
  focusBlock: string;
  // The warm picker has no block of its own. The shortcut's block locates
  // the current tab even when it isn't that tab's first pane.
  blockIds?: string[];
};

// ---- Reading Rex ---------------------------------------------------------

export function rex(args: string[], timeout = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(REX, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve(stdout);
    });
  });
}

type Json = Record<string, unknown>;

function obj(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
}
function list(value: unknown): Json[] {
  return Array.isArray(value) ? value.map(obj) : [];
}
function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

async function rexJson(args: string[]): Promise<Json> {
  return obj(JSON.parse(await rex(args)));
}

// Current Rex versions provide REX_BLOCK but may omit REX_SESSION.
// The block ID also follows a tab moved between sessions.
export async function panelSession(blockId: string, run = rex): Promise<string> {
  if (!blockId) throw new Error("Missing Rex panel block ID");
  const view = obj(JSON.parse(await run(["session", "inspect", blockId, "--json"])));
  const session = str(view.session_id);
  if (!session) throw new Error("Cannot locate the panel's Rex session");
  return session;
}

export async function blockCall(sessionId: string, blockId: string, method: string): Promise<Json> {
  try {
    return await rexJson(["block", "call", "-s", sessionId, "-b", blockId, method]);
  } catch {
    return {};
  }
}

type Page = { title: string; tabs: number; loading: boolean };

// Every rexweb browser pane and the page it shows, by block ID; none if
// rexweb isn't there.
function webPanes(): Promise<Map<string, Page>> {
  return new Promise((resolve) => {
    execFile(REXWEB, ["ls", "--json"], { timeout: 3000 }, (err, stdout) => {
      const panes = new Map<string, Page>();
      if (err) return resolve(panes);
      try {
        for (const p of list(obj(JSON.parse(stdout)).panels)) {
          panes.set(str(p.id), {
            title: str(p.title) || str(p.url),
            tabs: typeof p.tabs === "number" ? p.tabs : 1,
            loading: p.loading === true,
          });
        }
      } catch {
        // Leave whatever was read.
      }
      resolve(panes);
    });
  });
}

// The names of the apps that have each session open, by session ID, from a
// server's list of clients.
function clientsBySession(clients: Json[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const client of clients) {
    const info = obj(client.info);
    if (str(info.kind) !== "app" || str(client.connection_state) !== "connected") continue;
    const name = str(info.label) || str(info.name) || str(info.platform);
    if (name === "") continue;
    for (const id of Array.isArray(client.session_ids) ? client.session_ids : []) {
      const names = out.get(str(id)) ?? [];
      if (!names.includes(name)) names.push(name);
      out.set(str(id), names);
    }
  }
  return out;
}

// The name of the app that opened the panel, to find it again on another
// host, where it is a different client.
async function appLabel(clientId: string): Promise<string> {
  const found = await rexJson(["client", "ls", "--json"]).catch((): Json => ({}));
  const mine = list(found.clients).find((client) => str(client.client_id) === clientId);
  return str(obj(mine?.info).label);
}

// The git branch of a folder, or "" when it isn't in a repository. One git
// call per folder, however many tabs are in it.
function branchOf(dir: string, branches: Map<string, Promise<string>>): Promise<string> {
  let branch = branches.get(dir);
  if (branch === undefined) {
    branch = new Promise((resolve) => {
      execFile("git", ["-C", dir, "symbolic-ref", "--short", "-q", "HEAD"], { timeout: 800 }, (err, stdout) =>
        resolve(err ? "" : stdout.trim()),
      );
    });
    branches.set(dir, branch);
  }
  return branch;
}

// A command's exit code, however Rex spells it; 0 when there isn't one.
function exitCode(value: unknown): number {
  if (typeof value === "number") return value;
  const record = obj(value);
  for (const key of ["code", "exit_code", "status"]) {
    if (typeof record[key] === "number") return record[key];
  }
  return 0;
}

type Shared = {
  host: string; // "" for this machine
  web: Map<string, Page>;
  clients: Map<string, string[]>;
  hostId: string;
  branches: Map<string, Promise<string>>;
  origin?: string;
  // Asks a terminal for its title, status or process.
  read: (sessionId: string, blockId: string, method: string) => Promise<Json>;
};

async function loadWindow(
  sessionId: string,
  session: string,
  activeWindowId: string,
  win: Json,
  { host, web, clients, hostId, read, branches, origin }: Shared,
): Promise<Tab> {
  const layers = list(win.layers);
  const blocks = layers.flatMap((layer) => list(layer.blocks));
  const exclude = origin === undefined ? SELF_BLOCK : "";
  const others = blocks.filter((b) => str(b.block_id) !== exclude);
  // The tab you are on: the one holding this panel. Opened from a tab on
  // another host, the panel sits in a session here that you weren't in, so
  // then it is the tab that host's session is showing.
  const current =
    origin !== undefined ? others.some(b => b.block_id === origin) : RETURN_SESSION === ""
      ? host === "" && SELF_BLOCK !== "" && others.length !== blocks.length
      : sessionId === RETURN_SESSION && str(win.window_id) === activeWindowId;

  // The block that names the tab: the focused one, unless that's this panel.
  const focusedId = str(win.focused_block_id);
  const tiled = layers
    .filter((layer) => str(layer.kind) === "tiled")
    .flatMap((layer) => list(layer.blocks))
    .filter((b) => str(b.block_id) !== exclude);
  const block = others.find((b) => str(b.block_id) === focusedId) ?? tiled[0] ?? others[0];

  // Rex focuses the pane the tab last had focused. A browser pane there would
  // hand the keyboard to RexWeb, so pick the first pane that isn't one: tiled
  // panes in layout order, then floating ones.
  const focused = blocks.find((b) => str(b.block_id) === focusedId);
  const plain = [...tiled, ...others].find((b) => !web.has(str(b.block_id)));
  const focusBlock =
    focused !== undefined && web.has(focusedId) && plain !== undefined ? str(plain.block_id) : "";

  let title = "";
  let status = "";
  let kind = "";
  let message = "";
  let app = "";
  let since = 0;
  let program = "";
  let exit = 0;
  let cwd = "";
  let branch = "";
  if (block !== undefined && str(block.creator_name) === TERMINAL) {
    const named = str(block.block_id);
    // A browser pane names the tab but has nothing to report, so the status,
    // program and folder come from the tab's first ordinary pane.
    const source = web.has(named) && plain !== undefined ? plain : block;
    const id = str(source.block_id);
    const [t, s, p] = await Promise.all([
      read(sessionId, named, "title"),
      read(sessionId, id, "program_status"),
      read(sessionId, id, "process"),
    ]);
    title = str(t.title);
    const record = obj(list(s.records)[0]);
    status = str(record.state);
    kind = status === "blocked" ? str(record.kind) : "";
    message = str(record.msg);
    app = str(record.effective_app) || str(record.app);
    since = Date.parse(str(record.updated_at)) || 0;

    const front = obj(p.foreground);
    // argv0 is what was typed ("claude", "-zsh", a path to node); the
    // process name can be something else, such as "claude.exe".
    program = web.has(id) ? "browser" : (str(front.argv0).split("/").pop() ?? "").replace(/^-/, "") || str(front.name);
    exit = exitCode(p.last_exit);
    const dir = str(front.cwd);
    if (dir !== "" && !web.has(id)) {
      const home = str(p.home);
      cwd = home !== "" && (dir === home || dir.startsWith(home + "/")) ? "~" + dir.slice(home.length) : dir;
      // git runs on this machine, so only for a folder that is on it.
      if (host === "" && (hostId === "" || str(source.host_id) === hostId)) branch = await branchOf(dir, branches);
    }
  }
  if (status === "idle") status = "";
  if (status === "" && exit !== 0) status = "failed";

  const floating = layers
    .filter((layer) => str(layer.kind) !== "tiled")
    .flatMap((layer) => list(layer.blocks))
    .filter((b) => str(b.block_id) !== exclude).length;
  const page = others.map((b) => web.get(str(b.block_id))).find((found) => found !== undefined);

  const windowLabel = str(win.label);
  const renamed = windowLabel !== "" && !/^Window [0-9a-f]{8}$/.test(windowLabel);
  const blockLabel = block === undefined ? "" : str(block.label);
  return {
    host,
    sessionId,
    session,
    windowId: str(win.window_id),
    title: (renamed ? windowLabel : title || blockLabel || windowLabel) || "(untitled)",
    renamed,
    ownTitle: title || blockLabel || (renamed ? "" : windowLabel) || "(untitled)",
    status,
    kind,
    message,
    app,
    since,
    program,
    exit,
    cwd,
    branch,
    panes: others.length,
    floating,
    page: page?.title ?? "",
    pageTabs: page?.tabs ?? 0,
    pageLoading: page?.loading ?? false,
    active: str(win.window_id) === activeWindowId,
    clients: clients.get(sessionId) ?? [],
    current,
    label: "",
    focusBlock,
    ...(origin === undefined ? {} : { blockIds: others.map(b => str(b.block_id)) }),
  };
}

// A host's sessions, its terminals' title, status and process, and its
// clients, read over a single connection by remote.lua; host "" is this
// machine. One `rex do` in place of a `rex` command per tab and pane.
async function listHost(host: string): Promise<Json> {
  const args = JSON.stringify({ mode: "list", host });
  return obj(JSON.parse(await rex(["do", REMOTE, "--args", args], host === "" ? 5000 : 10000)));
}

// The tabs in a listing from listHost(), session by session.
function hostTabs(host: string, found: Json, web: Map<string, Page>, hostId: string, origin?: string): Promise<Tab[][]> {
  const blocks = obj(found.blocks);
  const shared: Shared = {
    host,
    web,
    clients: clientsBySession(list(found.clients)),
    hostId,
    branches: new Map(),
    origin,
    read: async (_sessionId, blockId, method) => obj(obj(blocks[blockId])[method]),
  };
  return Promise.all(
    list(found.sessions).map((s) => {
      const id = str(s.session_id);
      const view = obj(s.view);
      const label = str(s.label) || id.slice(-6);
      // Another host's name goes with the session's, to tell it from one here.
      const name = host === "" ? label : `${label} @${host}`;
      return Promise.all(
        list(view.windows).map((w) => loadWindow(id, name, str(view.active_window_id), w, shared)),
      );
    }),
  );
}

export async function loadTabs(origin?: string): Promise<Tab[]> {
  const [found, web, who] = await Promise.all([
    listHost(""),
    webPanes(),
    rexJson(["whoami", "--json"]).catch((): Json => ({})),
  ]);
  const perSession = await hostTabs("", found, web, str(who.host_id), origin);
  if (RETURN_SESSION === "" && (origin ?? SELF_BLOCK)) {
    const current = perSession.flat().find(tab => tab.current);
    if (current) rememberLocal(current.sessionId);
  }

  // Labels: first letter picks the session, second the tab within it. When
  // that doesn't fit, fall back to plain sequential pairs.
  const fits =
    perSession.length <= ALPHABET.length && perSession.every((t) => t.length <= ALPHABET.length);
  let n = 0;
  perSession.forEach((tabs, si) => {
    tabs.forEach((tab, ti) => {
      tab.label = fits
        ? ALPHABET[si] + ALPHABET[ti]
        : ALPHABET[Math.floor(n / ALPHABET.length) % ALPHABET.length] + ALPHABET[n % ALPHABET.length];
      n++;
    });
  });
  return perSession.flat();
}

// One other host's tabs.
async function loadHost(host: string): Promise<Tab[]> {
  return (await hostTabs(host, await listHost(host), new Map(), "")).flat();
}

// The tabs on every other host this machine knows, which take a couple of
// seconds to arrive. A host that doesn't answer has none.
export async function loadRemoteTabs(): Promise<Tab[]> {
  const known = await rexJson(["hosts", "--json"]).catch((): Json => ({}));
  const hosts = list(known.hosts)
    .map((entry) => str(obj(entry.host).label))
    .filter((label) => label !== "");
  const perHost = await Promise.all(hosts.map((host) => loadHost(host).catch((): Tab[] => [])));
  return perHost.flat();
}

// The `rex` arguments that have the app show a session on another host.
// `host` may be "" or a name this machine doesn't use for it; remote.lua
// then looks for the session.
async function selectArgs(host: string, sessionId: string, windowId: string, client = CLIENT): Promise<string[]> {
  const args: Record<string, string> = { mode: "select", host, session_id: sessionId, app: await appLabel(client) };
  if (windowId !== "") args.window_id = windowId;
  return ["do", REMOTE, "--args", JSON.stringify(args)];
}

/**
 * Goes back to the tab the panel was opened from, when that tab is on
 * another host and the panel is closing without a jump. It doesn't wait:
 * the switch takes a couple of seconds, and outlives this process.
 */
export async function goBack(): Promise<void> {
  if (RETURN_SESSION === "") return;
  const args = await selectArgs(RETURN_HOST, RETURN_SESSION, "");
  spawn(REX, args, { detached: true, stdio: "ignore" }).unref();
}

// Performs one of the app's actions, in the app that opened the panel.
export async function appDo(...args: string[]): Promise<void> {
  return clientDo(CLIENT, ...args);
}

async function clientDo(client: string, ...args: string[]): Promise<void> {
  if (client === "") return void (await rex(["do", ...args]));
  try {
    await rex(["do", ...args, "-C", client]);
  } catch {
    // The client that opened the panel is gone (a one-off CLI call, say);
    // let Rex pick the app.
    await rex(["do", ...args]);
  }
}

// Attention uses the pane that reported the event, even when another split
// was last focused. Keep the regular picker's "9" history in sync.
export async function jumpToPane(client: string, from: Destination, target: Destination, block: string): Promise<void> {
  await rex(["-C", client, "do", "session.select", `session_id=${target.sessionId}`, `window_id=${target.windowId}`]);
  rememberLocal(target.sessionId);
  rememberJump(from, { ...target, current: false });
  await rex(["block", "focus", "-s", target.sessionId, block]);
}

/** Shows `tab`. `from` is the tab the panel was opened over, if known. */
export async function jump(tab: Tab, from?: Tab, client = CLIENT): Promise<void> {
  if (tab.host !== "") {
    await rex(await selectArgs(tab.host, tab.sessionId, tab.windowId, client), 15000);
    return rememberJump(from, tab);
  }
  if (!tab.current) await clientDo(client, "session.select", `session_id=${tab.sessionId}`, `window_id=${tab.windowId}`);
  rememberLocal(tab.sessionId);
  rememberJump(from, tab);
  // After the switch, not before: on showing a tab the app focuses the pane
  // it last had focused there, which would undo a focus set first.
  if (tab.focusBlock !== "") {
    await rex(["block", "focus", "-s", tab.sessionId, tab.focusBlock]).catch(() => {});
  }
}

// Names a tab, or with "" gives it back the name it would have on its own.
export async function rename(tab: Tab, title: string): Promise<void> {
  // After "--", so a name that starts with a dash isn't read as a flag.
  const server = tab.host === "" ? [] : ["-S", tab.host];
  await rex([...server, "window", "rename", "-s", tab.sessionId, "--", tab.windowId, title], 15000);
}
