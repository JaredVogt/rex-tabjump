#!/usr/bin/env node
// tabjump-web: the same tab jumper as tabjump.ts, drawn as a web page in a
// rexweb pane.
//
// Opened by the `tabjump_web_open` action in ../init.lua, as the program of a
// floating pane. It serves panel.html and the tab list on a local port, then
// asks RexWeb to draw that page over this pane. When the page asks to jump
// or close, it does so and exits, which closes the pane.

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, createReadStream, existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { attachAttention } from "./attention-web.ts";
import { warmPicker } from "./warm-picker.ts";
import {
  SELF_BLOCK,
  goBack,
  jump,
  loadRemoteTabs,
  loadTabs,
  panelSession,
  readHistory,
  rename,
  type Tab,
} from "./tabs.ts";

process.title = "rex-tabjump-web";

const PANE =
  process.env.TABJUMP_PANE ??
  join(process.env.HOME ?? "", "Applications/RexWeb.app/Contents/Resources/rexweb-pane");
const isAttention = process.argv[2] === "--attention";
const isWarm = process.argv[2] === "--warm";
const PAGE = join(import.meta.dirname, "panel.html");

// The page's background. The `background` option in init.lua arrives as
// TABJUMP_BACKGROUND: a file's absolute path, or "none". Its extension says
// what it is: a picture, a looping video, or a GLSL shader the page draws
// with WebGL. Without the option, the page looks in TABJUMP_ART_DIR, or else
// the checkout, the folder above this script: background.mp4 plays as a video, and a file named background with a
// picture's extension is used without one, or if the video won't play.
const ART_TYPES: Record<string, { kind: ArtKind; type: string }> = {
  gif: { kind: "picture", type: "image/gif" },
  png: { kind: "picture", type: "image/png" },
  jpg: { kind: "picture", type: "image/jpeg" },
  jpeg: { kind: "picture", type: "image/jpeg" },
  webp: { kind: "picture", type: "image/webp" },
  mp4: { kind: "video", type: "video/mp4" },
  m4v: { kind: "video", type: "video/mp4" },
  mov: { kind: "video", type: "video/quicktime" },
  frag: { kind: "shader", type: "text/plain; charset=utf-8" },
  glsl: { kind: "shader", type: "text/plain; charset=utf-8" },
};
type ArtKind = "picture" | "video" | "shader";
type ArtFile = { path: string; type: string; version: string };
const artwork = process.env.TABJUMP_ART_DIR;
const imageDir = artwork && existsSync(artwork) ? artwork : dirname(import.meta.dirname);
const configuredArt = process.env.TABJUMP_BACKGROUND ?? "";

async function artFile(path: string): Promise<[ArtKind, ArtFile] | undefined> {
  const known = ART_TYPES[path.split(".").pop()?.toLowerCase() ?? ""];
  const info = await stat(path).catch(() => null);
  if (known === undefined || info === null) return undefined;
  return [known.kind, { path, type: known.type, version: `${info.ino}-${info.size}-${info.mtimeMs}` }];
}

// Looked up afresh each time the page asks, so art added, removed or
// re-pointed (the files are often symlinks) shows on the next open, even in
// the warm picker, which stays running. The version changes with the file.
async function findArt(): Promise<Partial<Record<ArtKind, ArtFile>>> {
  if (configuredArt === "none") return {};
  if (configuredArt !== "") {
    const found = await artFile(configuredArt);
    return found === undefined ? {} : { [found[0]]: found[1] };
  }
  const names = await readdir(imageDir).catch((): string[] => []);
  const picture = names.find((name) => /^background\.(gif|png|jpe?g|webp)$/i.test(name));
  const video = names.find((name) => /^background\.mp4$/i.test(name));
  const art: Partial<Record<ArtKind, ArtFile>> = {};
  for (const name of [picture, video]) {
    const found = name === undefined ? undefined : await artFile(join(imageDir, name));
    if (found !== undefined) art[found[0]] = found[1];
  }
  return art;
}
const HOP = join(import.meta.dirname, "hop.ts");

// stripTypeScriptTypes is experimental and says so on stderr, which is this
// pane. Drop that one warning; every other warning prints as usual.
const printWarning = process.listeners("warning");
process.removeAllListeners("warning");
process.on("warning", (warning) => {
  if (warning.name === "ExperimentalWarning" && warning.message.includes("stripTypeScriptTypes")) return;
  for (const print of printWarning) print.call(process, warning);
});

// For measuring: with TABJUMP_TIMING set to a file, each step's time since
// this process started is appended to it. TABJUMP_FOCUS=false opens the panel
// without taking the keyboard.
const TIMING = process.env.TABJUMP_TIMING ?? "";
const FOCUS = process.env.TABJUMP_FOCUS !== "false";
const started = Date.now() - performance.now();
function mark(step: string): void {
  if (TIMING === "") return;
  appendFileSync(TIMING, `${Math.round(Date.now() - started)}ms ${step} (clock ${Date.now()})\n`);
}
mark("node running");

// Only a page that was handed this path can reach the server.
const token = randomBytes(16).toString("hex");
const session = isWarm ? "" : panelSession(SELF_BLOCK).catch(() => "");
// A passive alert must not contact other hosts or collect unrelated tabs.
// Only fetch them when the person actually opens All tabs.
let tabs: Promise<Tab[]>;
let remote: Promise<Tab[]>;
let arrived: Tab[] = [];
function loadPicker() {
  arrived = [];
  tabs = loadTabs();
  void tabs.then(
    () => mark("tabs read from rex"),
    () => {},
  );
  // Other hosts take a couple of seconds, so the page asks for their tabs
  // separately and adds them to the list once it is up.
  remote = loadRemoteTabs().catch((): Tab[] => []);
  const current = remote;
  void remote.then((found) => {
    if (current !== remote) return;
    arrived = found;
    mark("tabs read from other hosts");
  });
}
if (!isAttention && !isWarm) loadPicker();
// The list as the page has it: this machine's tabs, then the others once
// they have arrived. The page names a tab by its place in it.
const listed = async (): Promise<Tab[]> => [...(await tabs), ...arrived];

// The selection logic the page shares with the terminal panel, as JavaScript.
// Its only import is a type, which stripping removes.
const hopJs = readFile(HOP, "utf8").then((source) => stripTypeScriptTypes(source, { mode: "strip" }));
hopJs.catch(() => {}); // a failure is reported when the page asks for it

// The web view makes RexWeb the active app, and closing the panel doesn't
// hand the keyboard back. Bring Rex forward again so the tab you land on
// takes keys without a click.
const REX_APP = process.env.TABJUMP_REX_APP ?? "com.superlogical.rex";
function finish(code: number): void {
  const exit = () => process.exit(code);
  if (!FOCUS) return exit();
  execFile("/usr/bin/open", ["-b", REX_APP], { timeout: 1000 }, exit);
  setTimeout(exit, 1200).unref();
}

// ---- Talking to RexWeb ---------------------------------------------------

const REXWEB_DIR = join(process.env.HOME ?? "", ".rexweb");

// One call to RexWeb's local API; null when it didn't answer with JSON.
async function rexweb(route: string, data: object, ms: number): Promise<Record<string, unknown> | null> {
  try {
    const [secret, config] = await Promise.all([
      readFile(join(REXWEB_DIR, "token"), "utf8"),
      readFile(join(REXWEB_DIR, "config.json"), "utf8").then(
        (text): unknown => JSON.parse(text),
        () => ({}),
      ),
    ]);
    const settings = typeof config === "object" && config !== null ? (config as Record<string, unknown>) : {};
    if (settings.engine === "chromium") return null; // the pane holder knows that app
    const apiPort = typeof settings.port === "number" ? settings.port : 18802;
    // Not fetch: it adds the headers a browser sends, and RexWeb turns away
    // anything that looks like a web page calling it.
    const text = await new Promise<string>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: apiPort,
          path: route,
          method: "POST",
          timeout: ms,
          headers: { "content-type": "application/json", "x-rexweb-token": secret.trim() },
        },
        (res) => {
          let out = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            out += chunk;
          });
          res.on("end", () => resolve(out));
        },
      );
      req.on("timeout", () => req.destroy(new Error("timed out")));
      req.on("error", reject);
      req.end(JSON.stringify(data));
    });
    const answer: unknown = JSON.parse(text);
    return typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// rexweb's own pane holder, used only when RexWeb can't be reached directly
// (it isn't running yet, say): it starts the app and registers the pane.
let holder: ChildProcess | null = null;

let closing = false;
function shutdown(code: number): void {
  if (closing) return;
  closing = true;
  attention?.stop();
  server.close();
  // Rex comes forward only once the panel is gone, so RexWeb can't take the
  // keyboard back.
  if (holder === null) {
    void rexweb("/close", { id: SELF_BLOCK }, 800).then(() => finish(code));
  } else if (holder.exitCode === null) {
    holder.once("exit", () => finish(code));
    holder.kill("SIGTERM"); // its trap tells RexWeb to drop the panel
    setTimeout(() => finish(code), 1500).unref();
  } else {
    finish(code);
  }
}

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}

// A file, or the one byte range asked for: WebKit plays a video only from a
// server that answers range requests.
async function sendFile(req: IncomingMessage, res: ServerResponse, file: string, type: string): Promise<void> {
  const { size } = await stat(file);
  const headers = { "content-type": type, "cache-control": "no-store", "accept-ranges": "bytes" };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range === null || (range[1] === "" && range[2] === "")) {
    res.writeHead(200, { ...headers, "content-length": size });
    createReadStream(file).pipe(res);
    return;
  }
  // "bytes=-N" asks for the last N bytes; "bytes=N-" for everything from N.
  const start = range[1] === "" ? Math.max(0, size - Number(range[2])) : Number(range[1]);
  const end = range[1] === "" || range[2] === "" ? size - 1 : Math.min(Number(range[2]), size - 1);
  if (start > end) {
    res.writeHead(416, { ...headers, "content-range": `bytes */${size}` });
    res.end();
    return;
  }
  res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
  createReadStream(file, { start, end }).pipe(res);
}

async function body(req: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of req) text += String(chunk);
  return text === "" ? {} : JSON.parse(text);
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const prefix = `/${token}/`;
  const path = (req.url ?? "").split("?")[0];
  if (!path.startsWith(prefix)) return send(res, 404, "text/plain", "not found");
  if (
    req.headers.host !== "127.0.0.1:" + port ||
    (req.method === "POST" &&
      (req.headers.origin !== "http://127.0.0.1:" + port || req.headers["content-type"] !== "application/json"))
  ) {
    return send(res, 403, "text/plain", "invalid origin");
  }
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader(
    "content-security-policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  );
  const route = `${req.method} ${path.slice(prefix.length)}`;

  if (attention && route === "GET events") return attention.listen(res);
  if (attention && route === "POST attention") {
    const accepted = attention.action(await body(req));
    return send(
      res,
      accepted ? 200 : 409,
      "application/json",
      accepted ? "{}" : JSON.stringify({ error: "This alert has changed." }),
    );
  }
  if (attention && route === "GET attention-ui.js") {
    return send(res, 200, "text/javascript", await readFile(join(import.meta.dirname, "attention-ui.js"), "utf8"));
  }
  mark(`request ${route}`);
  if (route === "POST mark") {
    const input = await body(req);
    mark(`page: ${typeof input === "object" && input !== null && "step" in input ? String(input.step) : "?"}`);
    return send(res, 200, "application/json", "{}");
  }
  if (route === "GET ") {
    const html = await readFile(PAGE, "utf8");
    return send(
      res,
      200,
      "text/html; charset=utf-8",
      attention ? html.replace("<body>", '<body class="attention" data-live>') :
        isWarm ? html.replace("<body>", "<body data-warm>") : html,
    );
  }
  if (route === "GET art") {
    const { picture, video, shader } = await findArt();
    return send(
      res,
      200,
      "application/json",
      JSON.stringify({ picture: picture?.version, video: video?.version, shader: shader?.version }),
    );
  }
  const artRoutes: Record<string, ArtKind> = {
    "GET background": "picture",
    "GET background-video": "video",
    "GET background-shader": "shader",
  };
  if (Object.hasOwn(artRoutes, route)) {
    const file = (await findArt())[artRoutes[route]];
    if (file === undefined) return send(res, 404, "text/plain", "no background");
    return sendFile(req, res, file.path, file.type);
  }
  if (route === "GET hop.js") {
    return send(res, 200, "text/javascript", await hopJs);
  }
  if (warm) {
    const id = new URLSearchParams(req.url?.split("?")[1]).get("open");
    const data = req.method === "POST" ? await body(req) : undefined;
    return warm(route, id, data, (code, value) => send(res, code, "application/json", JSON.stringify(value)));
  }
  if (route === "GET tabs") {
    if (isAttention) loadPicker();
    return send(res, 200, "application/json", JSON.stringify({ tabs: await tabs, history: readHistory() }));
  }
  if (isAttention && !tabs) return send(res, 409, "application/json", "{}");
  if (route === "GET more") {
    return send(res, 200, "application/json", JSON.stringify({ tabs: await remote }));
  }
  if (route === "POST jump") {
    const input = await body(req);
    const index = typeof input === "object" && input !== null && "index" in input ? Number(input.index) : -1;
    const tab = (await listed())[index];
    if (tab === undefined) return send(res, 400, "application/json", JSON.stringify({ error: "no such tab" }));
    const all = await listed();
    await jump(
      tab,
      all.find((t) => t.current),
    );
    send(res, 200, "application/json", "{}");
    if (attention) return attention.picked();
    return shutdown(0);
  }
  if (route === "POST rename") {
    const input = await body(req);
    const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const tab = (await listed())[Number(fields.index ?? -1)];
    if (tab === undefined || typeof fields.title !== "string") {
      return send(res, 400, "application/json", JSON.stringify({ error: "no such tab" }));
    }
    await rename(tab, fields.title);
    return send(res, 200, "application/json", "{}");
  }
  if (route === "POST close") {
    // Closed without a jump: back to the tab it was opened from, if that
    // is on another host.
    await goBack().catch(() => {});
    send(res, 200, "application/json", "{}");
    return shutdown(0);
  }
  send(res, 404, "text/plain", "not found");
}

const attention = isAttention
  ? attachAttention(process.argv[3], process.argv[4], SELF_BLOCK, () => shutdown(0))
  : null;
const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) send(res, 500, "application/json", JSON.stringify({ error: message }));
  });
});

const port = await new Promise<number>((resolve) => {
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    resolve(typeof address === "object" && address !== null ? address.port : 0);
  });
});

const url = `http://127.0.0.1:${port}/${token}/${TIMING === "" ? "" : "?timing"}`;
const warm = isWarm ? warmPicker(process.argv[3], url, mark, JSON.parse(process.argv[4] ?? "{}")) : null;
if (!isWarm) await registerPane();

async function registerPane() {
  // Paint this pane the page's colour, so the wait for the web view isn't a flash.
  if (isAttention) process.stdout.write("\x1b[?2004h");
  process.stdout.write("\x1b]11;#0b2e1a\x07\x1b[?25l\x1b[2J\x1b[H");

  // Registering with RexWeb directly skips the pane holder's start-up, about a
  // tenth of a second.
  const sessionId = await session;
  // Never register an empty session. Let the pane holder resolve it if
  // the first lookup raced the creation of the new floating block.
  const registered = sessionId
    ? await rexweb("/register", { id: SELF_BLOCK, session: sessionId, url, focus: FOCUS, toolbar: false }, 1500)
    : null;
  if (typeof registered?.id === "string") {
    mark("registered with RexWeb");
    attention?.registered();
  } else {
    holder = spawn(PANE, [url], {
      stdio: "inherit",
      env: { ...process.env, REX_SESSION: sessionId, REXWEB_FOCUS: FOCUS ? "true" : "false", REXWEB_TOOLBAR: "false" },
    });
    mark("pane holder started");
    holder.on("error", (err) => {
      console.error(`tabjump-web: couldn't start rexweb (${err.message}). Is RexWeb installed?`);
      setTimeout(() => process.exit(1), 4000);
    });
    holder.on("exit", () => shutdown(0));
  }
  for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const) process.on(signal, () => shutdown(0));
}
