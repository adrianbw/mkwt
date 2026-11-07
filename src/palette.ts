import { createHash } from "node:crypto";
import { colord, extend } from "colord";
import mixPlugin from "colord/plugins/mix";

extend([mixPlugin]);

export interface PalettePick {
  bg: string;
  fg: string;
  inactiveFg: string;
}

export function pickColor(name: string, palette: string[]): string {
  if (palette.length === 0) throw new Error("Palette is empty");
  const hash = createHash("sha1").update(name).digest();
  const idx = hash.readUInt32BE(0) % palette.length;
  return palette[idx];
}

export function resolveTint(name: string, palette: string[]): PalettePick {
  const bg = pickColor(name, palette);
  const fg = colord(bg).isLight() ? "#1a1a1a" : "#ffffff";
  const inactiveFg = colord(fg).mix(bg, 0.5).toHex();
  return { bg, fg, inactiveFg };
}
