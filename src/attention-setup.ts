#!/usr/bin/env node
// Install only on explicit request. Keep the trusted hook and listener
// outside the checkout so editing a project can't change a running hook.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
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
import {
  AGENTS,
  configPath,
  loadAttentionConfig,
  starterConfig,
  type AgentName,
  type AttentionConfig,
} from "./attention-config.ts";
import { stateDir } from "./attention-hook.ts";
import { setSpeaking, speaking } from "./attention-speech.ts";

const home = homedir();
const label = "local.rex-tabjump.attention";
const target = `gui/${process.getuid?.()}`;
const plist = join(home, "Library", "LaunchAgents", label + ".plist");
const installed = join(stateDir, "bin");
const adapter = join(installed, "attention-hook.ts");
// What the installed copy needs: every file in this folder but the tests.
// The listener also spawns and serves files beside it (the panels, the page,
// the Lua it hands to rex), which no import list would catch.
export function runtimeFiles(dir = import.meta.dirname): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith(".") && !entry.name.endsWith(".test.ts"))
    .map((entry) => entry.name)
    .sort();
}
const quoted = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
type Command = { type: string; command: string; timeout: number };
type Group = { matcher?: string; hooks: Command[] };
type Settings = { hooks?: Record<string, Group[]> };
type Agent = "codex" | "claude-code";
export type HookToggle = boolean | { permissions: boolean; questions?: boolean };

// Keep other hooks, their order and therefore their trust indices intact.
export function configure(settings: Settings, agent: Agent, node: string, toggle: HookToggle) {
  const hooks = settings.hooks ?? {};
  const permissions = typeof toggle === "boolean" ? toggle : toggle.permissions;
  const questions = typeof toggle === "boolean" ? toggle : Boolean(toggle.questions);
  const events = agent === "codex" ? ["PermissionRequest"] : ["PermissionRequest", "PreToolUse"];
  const command = `${quoted(node)} ${quoted(adapter)} ${agent}`;
  for (const event of events) {
    const enable = event === "PermissionRequest" ? permissions : questions;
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
  if (permissions || questions) settings.hooks = hooks;
}

export type HookPlan = Partial<Record<AgentName, { permissions: boolean; questions?: boolean }>>;

export function planHooks(config: AttentionConfig, configExists: boolean, argv: string[]): HookPlan {
  const plan: HookPlan = {};
  const statusOnly = argv.includes("--status-only");
  if (configExists) {
    for (const agent of AGENTS) {
      const a = config.agents[agent];
      const active = !statusOnly && a.mode === "hooks";
      plan[agent] =
        agent === "claude-code"
          ? { permissions: active && a.permissions, questions: active && a.questions }
          : { permissions: active && a.permissions };
    }
  } else if (statusOnly) {
    plan["claude-code"] = { permissions: false, questions: false };
    plan.codex = { permissions: false };
    plan.antigravity = { permissions: false };
  }
  const flags: [AgentName, string, string][] = [
    ["claude-code", "--claude", "--no-claude"],
    ["codex", "--codex", "--no-codex"],
    ["antigravity", "--antigravity", "--no-antigravity"],
  ];
  for (const [agent, on, off] of flags) {
    if (argv.includes(off)) {
      plan[agent] = agent === "claude-code" ? { permissions: false, questions: false } : { permissions: false };
    } else if (argv.includes(on)) {
      plan[agent] = agent === "claude-code" ? { permissions: true, questions: true } : { permissions: true };
    }
  }
  return plan;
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
function hooks(agent: Agent | "antigravity", node: string, toggle: HookToggle) {
  const enable = typeof toggle === "boolean" ? toggle : toggle.permissions || Boolean(toggle.questions);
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
  else configure(settings, agent, node, toggle);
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
  const cfgFile = configPath();
  if (cmd === "init") {
    const force = process.argv.includes("--force");
    if (existsSync(cfgFile) && !force) {
      throw new Error(`Config already exists at ${cfgFile} (pass --force to overwrite).`);
    }
    mkdirSync(dirname(cfgFile), { recursive: true });
    save(cfgFile, starterConfig(process.argv.includes("--status-only")), 0o644);
    console.log("Wrote Attention config to", cfgFile);
    console.log("Run `node attention-setup.ts install` to sync hooks and refresh the listener.");
    return;
  }
  if (process.platform !== "darwin") throw new Error("Attention requires macOS and Rex for Mac.");
  if (cmd === "speak") {
    const value = process.argv[3];
    if (value !== "on" && value !== "off") throw new Error("Use speak on or speak off");
    setSpeaking(value === "on");
    console.log("Spoken alerts are", value);
    return;
  }
  if (cmd === "status") {
    console.log(running().match(/state = [^\n]+/)?.[0] ?? "Not loaded");
    console.log("Spoken alerts:", speaking() ? "on" : "off");
    const hasConfig = existsSync(cfgFile);
    const cfg = loadAttentionConfig({ path: cfgFile, strict: hasConfig });
    console.log("Config:", hasConfig ? cfgFile : `${cfgFile} (not created; using defaults)`);
    console.log(
      "Modes:",
      AGENTS.map((a) => {
        const entry = cfg.agents[a];
        if (entry.mode !== "hooks") return `${a}=${entry.mode}`;
        const parts = [entry.permissions ? "permissions" : "", entry.questions ? "questions" : ""].filter(Boolean);
        return `${a}=hooks(${parts.join("+") || "none"},auto:${entry.autoMode})`;
      }).join("  "),
    );
    return;
  }
  if (cmd !== "install" && cmd !== "uninstall")
    throw new Error(
      "Use init [--status-only] [--force], install [--status-only] [--[no-]codex] [--[no-]claude] [--[no-]antigravity], speak on|off, status or uninstall",
    );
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
  const hasConfig = existsSync(cfgFile);
  const cfg = loadAttentionConfig({ path: cfgFile, strict: hasConfig });
  const plan = planHooks(cfg, hasConfig, process.argv.slice(3));
  const rexDir = dirname(execFileSync("/usr/bin/which", ["rex"], { encoding: "utf8" }).trim());
  mkdirSync(installed, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(plist), { recursive: true });
  if (existsSync(plist) && !readFileSync(plist, "utf8").includes(xml(join(installed, "attention-watch.ts"))))
    throw new Error("Existing launch agent belongs to another installation.");
  for (const file of runtimeFiles()) copyFileSync(join(import.meta.dirname, file), join(installed, file));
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
  for (const agent of AGENTS) {
    if (plan[agent]) hooks(agent, node, plan[agent]!);
  }
  console.log("Started", label, "and enabled login startup.");
  if (!hasConfig) console.log("Tip: run `node attention-setup.ts init` to create", cfgFile);
}
if (import.meta.main) main();
