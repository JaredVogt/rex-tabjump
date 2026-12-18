// How many columns a character takes: two for CJK and emoji, none for the
// marks and joiners that attach to the character before them.
const WIDE: [number, number][] = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1faff],
  [0x20000, 0x3fffd],
];
export function charWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code < 0x300) return 1;
  if (/^[\p{Mn}\p{Me}\p{Cf}]$/u.test(ch)) return 0;
  if (/^\p{Emoji_Presentation}$/u.test(ch)) return 2;
  return WIDE.some(([from, to]) => code >= from && code <= to) ? 2 : 1;
}

export function widthOf(text: string): number {
  let width = 0;
  for (const ch of text) width += charWidth(ch);
  return width;
}

// Cuts plain text to `width` columns, ending in "…" when something is lost.
export function clip(text: string, width: number): string {
  if (widthOf(text) <= width) return text;
  let out = "";
  let used = 0;
  for (const ch of text) {
    const w = charWidth(ch);
    if (used + w > width - 1) break;
    out += ch;
    used += w;
  }
  return width >= 1 ? out + "…" : "";
}

// The end of `text` that fits in `width` columns.
export function tail(text: string, width: number): string {
  const chars = Array.from(text);
  let from = chars.length;
  for (let used = 0; from > 0; from--) {
    used += charWidth(chars[from - 1]);
    if (used > width) break;
  }
  return chars.slice(from).join("");
}

// How many columns of `text` show on screen, escape codes aside.
export function shown(text: string): number {
  return widthOf(text.replace(/\x1b\[[0-9;]*m/g, ""));
}

// Cuts styled text to `width` columns, keeping its escape codes whole. A
// line longer than the pane would wrap and push the rows below it down.
export function clipStyled(text: string, width: number): string {
  if (shown(text) <= width) return text;
  let out = "";
  let used = 0;
  for (const part of text.split(/(\x1b\[[0-9;]*m)/)) {
    if (part.startsWith("\x1b")) {
      out += part;
      continue;
    }
    for (const ch of part) {
      const w = charWidth(ch);
      if (used + w > width - 1) return width >= 1 ? `${out}\x1b[0m…` : "";
      out += ch;
      used += w;
    }
  }
  return out;
}
