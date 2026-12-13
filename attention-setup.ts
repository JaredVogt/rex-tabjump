#!/usr/bin/env node
// Install only on explicit request. Keep the trusted hook and listener
// outside the checkout so editing a project can't change a running hook.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  renameSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { stateDir } from "./attention-hook.ts";

const home = homedir();
const label = "local.rex-tabjump.attention";
const target = `gui/${process.getuid?.()}`;
const plist = join(home, "Library", "LaunchAgents", label + ".plist");
const installed = join(stateDir, "bin");
const adapter = join(installed, "attention-hook.ts");
const quoted = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
type Command = { type: string; command: string; timeout: number };
type Group = { matcher?: string; hooks: Command[] };
type Settings = { hooks?: Record<string, Group[]> };
type Agent = "codex" | "claude-code";

// Keep other hooks, their order and therefore their trust indices intact.
export function configure(settings: Settings, agent: Agent, node: string, enable: boolean) {
  const hooks = settings.hooks ?? {};
  const events = agent === "codex" ? ["PermissionRequest"] : ["PermissionRequest", "PreToolUse"];
  const command = `${quoted(node)} ${quoted(adapter)} ${agent}`;
  for (const event of events) {
    const groups = hooks[event] ?? [];
    const matcher = event === "PermissionRequest" ? "^Bash$" : "^AskUserQuestion$";
    const index = groups.findIndex(
      (g) =>
        g.matcher === matcher &&
        g.hooks.length === 1 &&
        g.hooks[0].command?.endsWith(` ${quoted(adapter)} ${agent}`),
    );
    if (enable) {
      const next = { matcher, hooks: [{ type: "command", command, timeout: 35 }] };
      if (index >= 0) groups[index] = next;
      else groups.push(next);
      hooks[event] = groups;
    } else if (index >= 0) {
      groups.splice(index, 1);
      if (!groups.length) delete hooks[event];
    }
  }
  if (enable) settings.hooks = hooks;
}

export function configureAntigravity(settings: Record<string, unknown>, node: string, enable: boolean) {
  const name = "rex-tabjump-attention";
  const command = quoted(node) + " " + quoted(adapter) + " antigravity";
  const prior = settings[name] as { PreToolUse?: Group[] } | undefined;
  if (prior && !prior.PreToolUse?.[0]?.hooks?.[0]?.command?.endsWith(quoted(adapter) + " antigravity")) {
    throw new Error("Existing Antigravity hook belongs to another installation.");
  }
  if (enable)
    settings[name] = {
      PreToolUse: [{ matcher: "run_command", hooks: [{ type: "command", command, timeout: 35 }] }],
    };
  else delete settings[name];
}

function save(path: string, data: string, mode = 0o600) {
  const tmp = path + ".tabjump-" + process.pid;
  writeFileSync(tmp, data, { flag: "wx", mode });
  renameSync(tmp, path);
}
function hooks(agent: Agent | "antigravity", node: string, enable: boolean) {
  const dest =
    agent === "antigravity"
      ? join(home, ".gemini", "config", "hooks.json")
      : agent === "codex"
        ? join(home, ".codex", "hooks.json")
        : join(home, ".claude", "settings.json");
  if (!existsSync(dest) && !enable) return;
  const path = existsSync(dest) ? realpathSync(dest) : dest;
  const original = existsSync(path) ? readFileSync(path, "utf8") : "{}";
  const settings = JSON.parse(original);
  const before = JSON.stringify(settings);
  if (agent === "antigravity") configureAntigravity(settings, node, enable);
  else configure(settings, agent, node, enable);
  if (JSON.stringify(settings) === before) return;
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) {
    if (readFileSync(path, "utf8") !== original) throw new Error("Settings changed. Try again.");
    const backup = join(stateDir, agent + "-" + Date.now() + ".bak");
    save(backup, original);
    console.log("Original settings saved in", backup);
  }
  save(path, JSON.stringify(settings, null, 2) + "\n", existsSync(path) ? statSync(path).mode & 0o777 : 0o600);
  console.log(enable ? "Configured" : "Removed", agent, "hooks in", path);
}

function xml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
export function agentFile(node: string, rexDir: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    <string>${xml(node)}</string>
    <string>${xml(join(installed, "attention-watch.ts"))}</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>REX_BIN_DIR</key><string>${xml(rexDir)}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardErrorPath</key><string>${xml(join(stateDir, "listener.log"))}</string>
</dict></plist>
`;
}
function launch(...args: string[]) {
  return execFileSync("/bin/launchctl", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
function running() {
  try {
    return launch("print", target + "/" + label);
  } catch {
    return "";
  }
}
function main() {
  const cmd = process.argv[2];
  if (process.platform !== "darwin") throw new Error("Attention requires macOS and Rex for Mac.");
  if (cmd === "status") {
    console.log(running().match(/state = [^\n]+/)?.[0] ?? "Not loaded");
    return;
  }
  if (cmd !== "install" && cmd !== "uninstall")
    throw new Error("Use install [--codex] [--claude] [--antigravity], status or uninstall");
  const node =
    ["/opt/homebrew/bin/node", "/usr/local/bin/node"].find(
      (p) => existsSync(p) && realpathSync(p) === process.execPath,
    ) ?? process.execPath;
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  if (cmd === "uninstall") {
    for (const a of ["claude-code", "codex", "antigravity"] as const) hooks(a, node, false);
    if (running()) launch("bootout", target + "/" + label);
    if (existsSync(plist) && readFileSync(plist, "utf8").includes(xml(join(installed, "attention-watch.ts"))))
      rmSync(plist);
    console.log("Stopped Attention and removed its login item. Settings backups remain in", stateDir);
    return;
  }
  const rexDir = dirname(execFileSync("/usr/bin/which", ["rex"], { encoding: "utf8" }).trim());
  const files = [
    "attention-watch.ts",
    "attention-panel.ts",
    "attention.ts",
    "attention-origin.lua",
    "attention-hook.ts",
    "terminal.ts",
    "tabs.ts",
    "hop.ts",
  ];
  mkdirSync(installed, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(plist), { recursive: true });
  if (existsSync(plist) && !readFileSync(plist, "utf8").includes(xml(join(installed, "attention-watch.ts"))))
    throw new Error("Existing launch agent belongs to another installation.");
  for (const file of files) copyFileSync(join(import.meta.dirname, file), join(installed, file));
  save(join(installed, "package.json"), '{"type":"module"}\n');
  const definition = agentFile(node, rexDir);
  const unchanged = existsSync(plist) && readFileSync(plist, "utf8") === definition;
  if (!unchanged) save(plist, definition);
  execFileSync("/usr/bin/plutil", ["-lint", plist]);
  const loaded = running();
  if (loaded && unchanged) {
    launch("kickstart", "-k", target + "/" + label);
  } else {
    if (loaded) launch("bootout", target + "/" + label);
    // launchd can acknowledge bootout before releasing the label.
    for (let attempt = 0; ; attempt++) {
      try {
        launch("bootstrap", target, plist);
        break;
      } catch (err) {
        if (attempt >= 5) throw err;
        execFileSync("/bin/sleep", ["0.3"]);
      }
    }
  }
  if (process.argv.includes("--claude")) hooks("claude-code", node, true);
  if (process.argv.includes("--codex")) hooks("codex", node, true);
  if (process.argv.includes("--antigravity")) hooks("antigravity", node, true);
  console.log("Started", label, "and enabled login startup.");
}
if (import.meta.main) main();
