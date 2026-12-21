// Read alerts aloud with the Mac's own voice. The listener decides what is
// an alert. This only says which tab wants you, never the program's message,
// which can hold commands or paths.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Kind, Notice } from "./attention.ts";
import { stateDir } from "./attention-hook.ts";

// On while this file exists. It isn't in attention.json because creating that
// file from a checkbox would change which hooks the next install enables.
export const speakFile = join(stateDir, "speak");
export const speaking = (path = speakFile): boolean => existsSync(path);
export function setSpeaking(on: boolean, path = speakFile): void {
  if (!on) return rmSync(path, { force: true });
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, "", { mode: 0o600 });
}

const phrases: Record<Kind, string> = {
  permission: "needs permission",
  question: "has a question",
  auth: "needs you to sign in",
  blocked: "is waiting for you",
  done: "is done",
  error: "has an error",
  bell: "rang the bell",
};

// Drop spinners and symbols. Brackets go too: say treats [[...]] as commands.
function words(text: string): string {
  return text
    .replace(/[^\p{L}\p{M}\p{N}\s.,:'’&+#/_-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}

export function sentence(n: Pick<Notice, "title" | "session" | "kind">): string {
  const title = words(n.title) || "A tab";
  const session = words(n.session);
  // An unnamed session is shown as the end of its ID, which is noise aloud.
  const place = !session || session === title || /^[0-9a-f]{6}$/.test(session) ? "" : ` in ${session}`;
  return `${title}${place} ${phrases[n.kind]}.`;
}

let voice: ChildProcess | undefined;
function say(text: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/say", [], { stdio: ["pipe", "ignore", "ignore"], timeout: 20000 });
    voice = child;
    child.on("error", () => {
      console.error("Attention: could not run say.");
      resolve();
    });
    child.on("close", () => resolve());
    child.stdin.on("error", () => {});
    child.stdin.end(text);
  });
}
export function hush(): void {
  voice?.kill();
}

// One pane can report the same moment as a bell, a status and a hook. Wait
// for them to settle, then say whatever that pane's alert has become. An
// alert already dealt with by the time its turn comes is not read out.
export class Speaker {
  private waiting = new Set<string>();
  private last = new Map<string, { kind: Kind; at: number }>();
  private line = Promise.resolve();
  private find: (blockId: string) => Notice | undefined;
  private enabled: () => boolean;
  private speak: (text: string) => Promise<void>;
  private settle: number;

  constructor(
    find: (blockId: string) => Notice | undefined,
    enabled: () => boolean = speaking,
    speak: (text: string) => Promise<void> = say,
    settle = 700,
  ) {
    this.find = find;
    this.enabled = enabled;
    this.speak = speak;
    this.settle = settle;
  }

  announce(blockId: string): void {
    if (this.waiting.has(blockId) || !this.enabled()) return;
    this.waiting.add(blockId);
    setTimeout(() => {
      this.line = this.line.then(async () => {
        this.waiting.delete(blockId);
        const item = this.find(blockId);
        if (!item || !this.enabled()) return;
        const before = this.last.get(blockId);
        // A hook can replace the status that announced the same request.
        if (before?.kind === item.kind && Math.abs(item.at - before.at) < 5000) return;
        this.last.set(blockId, { kind: item.kind, at: item.at });
        await this.speak(sentence(item));
      });
    }, this.settle);
  }

  forget(blockId: string): void {
    this.last.delete(blockId);
  }
}
