// A short-lived native Rex terminal block. No browser or global keyboard
// hook. The terminal routes keyboard input here only when it has focus.
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { type Action, type Display, type Notice, titles } from "./attention.ts";
import { clip, clipStyled, shown, widthOf } from "./terminal.ts";

type Hit = { x: number; end: number; y: number; action: Action };
type Row = { line: string; hit?: Action; buttons?: { label: string; action: Action }[] };
const esc = "\x1b[";
const paint = (style: string, text: string) => esc + style + "m" + text + esc + "0m";
const mint = "38;2;140;220;170",
  purple = "38;2;215;155;240",
  gold = "38;2;242;201;76";
const muted = "38;2;164;193;174",
  bar = "48;2;31;75;49";
const tone = (n: Notice) =>
  n.kind === "done" ? mint : n.kind === "error" ? "38;2;255;138;128" : n.kind === "bell" ? gold : purple;
const keycap = (key: string, active: boolean) =>
  paint(active ? "1;38;2;20;33;15;48;2;242;201;76" : "1;" + gold, key ? " " + key + " " : " ↵ ");
const line = (a: string, b: string, width: number) => a + " ".repeat(Math.max(1, width - shown(a) - shown(b))) + b;

function card(n: Notice, width: number, selected: boolean, focused: boolean): Row[] {
  const hit: Action = { type: "jump", id: n.id };
  const prefix = (selected && focused ? "›" : " ") + keycap(n.key, focused) + " ";
  const name = clip(n.session, Math.max(4, Math.floor(width / 3)));
  const title = clip(n.title, Math.max(1, width - 9 - widthOf(name)));
  const head = prefix + paint("1;" + mint, name) + " › " + paint("1", title);
  const clock = new Date(n.at).toTimeString().slice(0, 8);
  const label = " ● " + titles[n.kind];
  const app = clip(n.app, Math.max(0, width - label.length - 13));
  const meta = (app ? app + " · " : "") + clock;
  const rows: Row[] = [
    {
      line: paint(
        bar,
        (head + " ".repeat(Math.max(0, width - shown(head)))).replaceAll(esc + "0m", esc + "0m" + esc + bar + "m"),
      ),
      hit,
    },
    { line: line(paint("1;" + tone(n), label), paint(muted, meta), width), hit },
  ];
  if (n.text) rows.push({ line: " " + clip(n.text, width - 1), hit });
  if (n.reply) {
    const { command, cwd, yes, no, options } = n.reply;
    // A clipped command is never actionable. Show its destination and
    // let the person review the whole request in the original agent.
    if (options) {
      // Show both alternatives in full, or leave the choice in Claude.
      const fits =
        widthOf(n.text) < width && options.every((o) => widthOf(o.label) + widthOf(o.description) + 8 <= width);
      if (fits) {
        options.forEach((o, i) =>
          rows.push({
            line: "",
            buttons: [
              {
                label:
                  keycap(i === 0 ? yes : no, focused) +
                  " " +
                  paint("1", o.label) +
                  paint(muted, " · " + o.description),
                action: { type: i === 0 ? "allow" : "deny", id: n.id },
              },
            ],
          }),
        );
      } else rows.push({ line: paint(gold, " Review choices in tab ↗"), hit });
      return rows;
    }
    // Both strings have already passed the ASCII-only hook check.
    const room = Math.max(1, width - 3);
    const fits = width >= 32 && command.length <= room * 3 && cwd.length <= room * 3;
    for (const [prefix, value] of [
      [" $ ", command],
      ["   ", cwd],
    ]) {
      const pieces = fits ? Math.ceil(value.length / room) : 1;
      for (let i = 0; i < pieces; i++) {
        const text = (i ? "   " : prefix) + (fits ? value.slice(i * room, (i + 1) * room) : clip(value, room));
        rows.push({ line: prefix === "   " ? paint(muted, text) : text, hit });
      }
    }
    rows.push(
      fits
        ? {
            line: "",
            buttons: [
              { label: keycap(no, focused) + " Deny", action: { type: "deny", id: n.id } },
              {
                label: keycap(yes, focused) + paint("1;" + purple, " Allow once"),
                action: { type: "allow", id: n.id },
              },
            ],
          }
        : { line: paint(gold, " Review in tab ↗"), hit },
    );
  }
  return rows;
}

export function render(
  data: Display,
  columns: number,
  height: number,
  selected: number,
  find: string | null = null,
  firstVisible?: number,
) {
  const width = Math.max(1, columns - 2);
  const rows: string[] = [];
  const hits: Hit[] = [];
  const keys = new Map<string, Action>();
  const list = data.items.filter((n) => !find || (n.session + " " + n.title).toLowerCase().includes(find));
  const current = Math.max(
    0,
    list.findIndex((item) => item.id === selected),
  );
  const cards = list.map((n) => card(n, width, n.id === selected, data.focused));
  // Keep the viewport steady until the cursor actually crosses an edge.
  const anchor = list.findIndex((n) => n.id === firstVisible);
  let start = current,
    end = current,
    used = cards[current]?.length ?? 0;
  const budget = Math.max(0, height - 2);
  const canPrepend = () => start > 0 && used + cards[start - 1].length <= budget;
  while (start > anchor && canPrepend()) used += cards[--start].length;
  while (end + 1 < cards.length && used + cards[end + 1].length <= budget) used += cards[++end].length;
  while (canPrepend()) used += cards[--start].length;
  const overflow = list.length > end - start + 1;
  const range = overflow ? `${start + 1}–${end + 1}/${list.length}` : String(list.length);
  const close = " × ";
  const speak = width >= 45 ? `[${data.speak ? "x" : " "}] Speak ` : "";
  rows.push(line(paint("1;" + mint, " Tab Jump · Attention  " + range), paint(muted, speak + close), width));
  if (speak) {
    const end = width - close.length;
    hits.push({ x: end - speak.length + 1, end, y: 1, action: { type: "speak", on: !data.speak } });
  }
  hits.push({ x: width - 2, end: width, y: 1, action: { type: "hide" } });
  if (!list.length) rows.push(" No matching alerts");
  for (let i = start; i <= end && list[i]; i++) {
    const item = list[i];
    const visible = rows.length + cards[i].length < height;
    if (item.key && rows.length < height - 1) keys.set(item.key, { type: "jump", id: item.id });
    for (const row of cards[i]) {
      if (rows.length >= height - 1) break;
      let text = row.line;
      if (row.hit) hits.push({ x: 1, end: width, y: rows.length + 1, action: row.hit });
      if (visible && row.buttons && item.reply && find === null) {
        text = " ";
        for (const button of row.buttons) {
          const x = shown(text) + 1;
          text += button.label;
          keys.set(button.action.type === "allow" ? item.reply.yes : item.reply.no, button.action);
          hits.push({ x, end: shown(text), y: rows.length + 1, action: button.action });
          text += "   ";
        }
      }
      rows.push(text);
    }
  }
  while (rows.length < height - 1) rows.push("");
  // The track occupies its own column. It never overlaps a jump or reply.
  const track = overflow && budget >= 2 ? { x: width + 1, y: 2, length: budget } : null;
  if (track) {
    const size = Math.min(budget - 1, Math.max(1, Math.round((budget * (end - start + 1)) / list.length)));
    const top = Math.round(((budget - size) * start) / (list.length - (end - start + 1)));
    for (let i = 0; i < budget; i++) {
      const content = clipStyled(rows[i + 1], width);
      const thumb = i >= top && i < top + size;
      rows[i + 1] =
        content +
        " ".repeat(Math.max(0, width - shown(content))) +
        paint(thumb ? mint : "38;2;64;110;82", thumb ? "┃" : "│");
    }
  }
  rows.push(
    data.message
      ? paint(gold, " " + data.message)
      : find !== null
        ? " Find › " + find + "▏"
        : paint(
            muted,
            data.focused
              ? " j/k ↑↓ move · / find · 9 back · Esc return · x hide"
              : " ⌘J use keys · Click a row to jump",
          ),
  );
  return {
    keys,
    hits,
    list,
    current,
    firstVisible: list[start]?.id,
    track,
    text: rows
      .slice(0, height)
      .map(
        (r, i) =>
          esc + (i + 1) + ";1H" + clipStyled(r, track && i > 0 && i < height - 1 ? width + 1 : width) + esc + "K",
      )
      .join(""),
  };
}

export function movement(raw: string, find: string | null): number {
  const navigating = find === null || find.length === 2;
  if (raw === "\x1b[A" || raw === "\x10" || (navigating && raw.toLowerCase() === "k")) return -1;
  if (raw === "\x1b[B" || raw === "\x0e" || (navigating && raw.toLowerCase() === "j")) return 1;
  return 0;
}

function run() {
  const [path, token] = process.argv.slice(2);
  const socket = createConnection(path);
  const input = process.stdin,
    output = process.stdout;
  let data: Display = { items: [], focused: false },
    selected = 0,
    find: string | null = null;
  let frame = render(data, output.columns, output.rows, selected);
  let busy = false;
  function draw() {
    frame = render(data, output.columns || 55, output.rows || 12, selected, find, frame.firstVisible);
    output.write(frame.text);
  }
  function act(action?: Action) {
    if (!action || busy) return;
    busy = true;
    socket.write(JSON.stringify(action) + "\n");
  }
  function move(delta: number) {
    const count = frame.list.length;
    if (count) selected = frame.list[Math.max(0, Math.min(count - 1, frame.current + delta))].id;
    draw();
  }
  let down: Action | undefined;
  let dragging = false;
  function key(raw: string) {
    if (busy) return;
    const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([mM])$/.exec(raw);
    if (mouse) {
      const [, button, x, y, part] = mouse;
      if (button === "64" || button === "65") {
        move(button === "64" ? -1 : 1);
        return;
      }
      const t = frame.track;
      if (button === "0" && part === "M") {
        dragging = !!t && Number(x) === t.x && Number(y) >= t.y && Number(y) < t.y + t.length;
        down = undefined;
      }
      if (dragging && (button === "0" || button === "32")) {
        if (part === "m") dragging = false;
        if (t) {
          const pos = Math.round(((Number(y) - t.y) * (frame.list.length - 1)) / (t.length - 1));
          move(pos - frame.current);
        }
        return;
      }
      if (button !== "0") return;
      const hit = frame.hits.find((h) => h.y === Number(y) && h.x <= Number(x) && h.end >= Number(x))?.action;
      if (part === "M") down = hit;
      else {
        if (down && hit && down.type === hit.type && down.id === hit.id) act(hit);
        down = undefined;
      }
      return;
    }
    const delta = movement(raw, find);
    if (delta) return move(delta);
    if (raw === "\x03") return act({ type: "hide" });
    if (raw === "\x1b") {
      if (find !== null) {
        find = null;
        draw();
        return;
      }
      return act({ type: "return" });
    }
    if (raw === "\r" && frame.list.length) return act({ type: "jump", id: frame.list[frame.current].id });
    if (find !== null && (raw === "\x7f" || (find.length < 2 && /^[a-z0-9]$/i.test(raw)))) {
      find = raw === "\x7f" ? find.slice(0, -1) : find + raw.toLowerCase();
      draw();
      if (frame.list.length) selected = frame.list[0].id;
      if (find.length === 2 && frame.list.length === 1) return act({ type: "jump", id: selected });
      draw();
      return;
    }
    if (raw === "/") {
      find = "";
      draw();
      return;
    }
    if (raw === "9" && find === null) return act({ type: "back" });
    if (raw === "x") return act({ type: "hide" });
    if (raw === "\x7f" && frame.list.length) return act({ type: "dismiss", id: frame.list[frame.current].id });
    if (/^[a-z]$/i.test(raw)) act(frame.keys.get(raw.toLowerCase()));
  }
  function exit() {
    if (input.isTTY) input.setRawMode(false);
    output.write("\x1b[?1006l\x1b[?1002l\x1b[?2004l\x1b[?25h\x1b[?1049l");
    process.exit(0);
  }
  socket.on("error", exit).on("close", exit);
  for (const s of ["SIGINT", "SIGHUP", "SIGTERM"]) process.on(s, exit);
  socket.on("connect", () =>
    socket.write(JSON.stringify({ panel: token, blockId: process.env.REX_BLOCK }) + "\n"),
  );
  output.write(
    "\x1b]11;#0b2e1a\x07\x1b]10;#e4f1e8\x07\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[?1002h\x1b[?1006h\x1b[2J",
  );
  if (input.isTTY) input.setRawMode(true);
  createInterface({ input: socket }).on("line", (line) => {
    const next: Display = JSON.parse(line);
    if (!next.focused) find = null;
    const oldIndex = data.items.findIndex((n) => n.id === selected);
    if ((!data.focused && !next.focused) || oldIndex < 0) selected = next.items.at(-1)?.id ?? 0;
    else if (!next.items.some((n) => n.id === selected))
      selected = (next.items[oldIndex] ?? next.items.at(-1))?.id ?? 0;
    data = next;
    busy = false;
    draw();
  });
  output.on("resize", draw);
  // Bracketed paste and multi-character input must never answer a request.
  let paste = false;
  input.setEncoding("utf8").on("data", (chunk: string) => {
    if (paste || chunk.includes("\x1b[200~")) {
      paste = !chunk.includes("\x1b[201~");
      return;
    }
    if (chunk.startsWith("\x1b[<")) {
      for (const m of chunk.matchAll(/\x1b\[<\d+;\d+;\d+[Mm]/g)) key(m[0]);
    } else key(chunk);
  });
}
if (import.meta.main) run();
