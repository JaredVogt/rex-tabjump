// The event stream supplies facts, never buttons. Only the socket of a
// pending PermissionRequest can attach a reply to a notice.
import { HINT_KEYS } from "./hop.ts";

export type Source = { sessionId: string; windowId: string; blockId: string; session: string; title: string };
export type Kind = "permission" | "question" | "auth" | "blocked" | "done" | "error" | "bell";
export type Signal = { kind: Kind; app: string; text: string; at: number };
export type Request = { command: string; cwd: string; options?: { label: string; description: string }[] };
export type Notice = Source &
  Signal & {
    id: number;
    key: string;
    reply?: Request & { yes: string; no: string };
  };
export type Action =
  | { type: "jump" | "allow" | "deny" | "dismiss" | "return" | "hide" | "back"; id?: number }
  | { type: "speak"; on: boolean; id?: undefined };
export type Display = { items: Notice[]; focused: boolean; speak?: boolean; message?: string };

// Labels, titles and OSC text can contain terminal control sequences.
export function clean(text: unknown): string {
  return typeof text === "string"
    ? text
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
        .trim()
        .slice(0, 2048)
    : "";
}

type RecordData = { state?: string; app?: string; effective_app?: string; kind?: string; msg?: string };
type EventData = { id?: string; ids?: string[]; record?: RecordData };
export type RexEvent = {
  type: string;
  payload?: {
    session_id?: string;
    event?: {
      type: string;
      payload?: { block_id?: string; creator_name?: string; name?: string; payload?: EventData };
    };
  };
};

// Only the root program owns the pane's status. Child completion must
// not erase an outstanding approval, or produce a second completion.
type Change = { sessionId: string; blockId: string; signal: Signal | null; closed?: boolean };
export function eventChange(msg: RexEvent, at = Date.now()): Change | undefined {
  const sid = msg.payload?.session_id;
  const event = msg.payload?.event;
  const b = event?.payload;
  if (msg.type !== "session_event" || !sid || !b?.block_id) return;
  const where = { sessionId: sid, blockId: b.block_id };
  if (event?.type === "block_closed") return { ...where, closed: true, signal: null };
  if (event?.type !== "block_event" || b.creator_name !== "com.superlogical.terminal") return;
  if (b.name === "bell") return { ...where, signal: { kind: "bell" as const, app: "", text: "", at } };
  if (b.name === "program_status_removed" && b.payload?.ids?.includes("")) return { ...where, signal: null };
  if (b.name !== "program_status_changed" || b.payload?.id) return;
  const r = b.payload?.record;
  if (!r) return;
  if (r.state === "working" || r.state === "idle" || r.state === "clear") return { ...where, signal: null };
  if (r.state !== "blocked" && r.state !== "error" && r.state !== "done") return;
  const kind: Kind =
    r.state === "blocked" && (r.kind === "permission" || r.kind === "question" || r.kind === "auth")
      ? r.kind
      : r.state;
  return { ...where, signal: { kind, text: clean(r.msg), app: clean(r.effective_app || r.app), at } };
}

export function sameTab(a: Pick<Source, "sessionId" | "windowId">, b: Pick<Source, "sessionId" | "windowId">) {
  return a.sessionId === b.sessionId && a.windowId === b.windowId;
}

const allows = "yuioptr";
const denies = "nmbvcfz";
// Navigation, dismissal and reply keys are never tab hints.
const jumps = [...HINT_KEYS].filter((k) => !("jkx" + allows + denies).includes(k));

export class Inbox {
  items: Notice[] = [];
  private next = 1;

  remove(id: number): void {
    this.items = this.items.filter((n) => n.id !== id);
  }

  // At most one ordinary status per pane. Keep pending replies distinct,
  // and prefer a program's explanation over the bell that accompanies it.
  update(source: Source, signal: Signal, request?: Request): Notice | undefined {
    const old = this.items.find((n) => n.blockId === source.blockId);
    if (old?.reply) return;
    if (old && !request) {
      if (
        signal.kind === "bell" &&
        (signal.at - old.at < 1500 || ["blocked", "permission", "auth", "question"].includes(old.kind))
      )
        return;
      if (signal.kind !== "bell" && old.kind === signal.kind && old.text === signal.text && old.app === signal.app)
        return;
    }
    if (old) this.remove(old.id);
    // Bound an unattended stream. Don't evict a waiting hook.
    if (this.items.length >= 64) {
      const oldest = this.items.find((n) => !n.reply);
      if (!oldest) return;
      this.remove(oldest.id);
    }
    const key = old?.key || jumps.find((k) => !this.items.some((n) => n.key === k)) || "";
    const item: Notice = { ...source, ...signal, key, id: this.next++ };
    if (request) {
      const i = [...allows].findIndex((k) => !this.items.some((n) => n.reply?.yes === k));
      if (i === -1) return;
      item.reply = { ...request, yes: allows[i], no: denies[i] };
    }
    this.items.push(item);
    return item;
  }
}

export const titles: Record<Kind, string> = {
  permission: "Needs permission",
  question: "Has a question",
  auth: "Sign in",
  blocked: "Waiting",
  done: "Done",
  error: "Error",
  bell: "Terminal bell",
};
