import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { colord } from "colord";
import type { Config } from "./types.js";

const DEFAULT_PALETTE = [
  "#e8b4b8",
  "#a3de86",
  "#7eb8da",
  "#f7dc6f",
  "#bb8fce",
  "#85c1e9",
  "#f8b739",
  "#82e0aa",
  "#f5b7b1",
  "#aed6f1",
  "#f9e79f",
  "#d7bde2",
];

function isHexColor(c: unknown): c is string {
  return typeof c === "string" && c.startsWith("#") && colord(c).isValid();
}

export function loadConfig(
  configPath: string = join(homedir(), ".mkwtrc.json"),
): Config {
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf-8");
  } catch {
    return { palette: DEFAULT_PALETTE, postCreate: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Failed to parse ${configPath}: ${err instanceof Error ? err.message : err}`,
    );
  }

  const palette = extractPalette(parsed);
  return {
    palette: palette ?? DEFAULT_PALETTE,
    postCreate: extractPostCreate(parsed),
  };
}

function extractPostCreate(parsed: unknown): string[] {
  if (!parsed || typeof parsed !== "object") return [];
  const candidate = (parsed as { postCreate?: unknown }).postCreate;
  if (candidate === undefined) return [];
  if (
    !Array.isArray(candidate) ||
    !candidate.every((c) => typeof c === "string" && c.trim() !== "")
  ) {
    throw new Error(
      `Invalid postCreate: expected an array of non-empty shell command strings`,
    );
  }
  return candidate;
}

function extractPalette(parsed: unknown): string[] | null {
  if (!parsed || typeof parsed !== "object") return null;
  const candidate = (parsed as { palette?: unknown }).palette;
  if (!Array.isArray(candidate) || candidate.length === 0) return null;
  const colors = candidate.filter(isHexColor);
  if (colors.length !== candidate.length) {
    throw new Error(
      `Invalid palette entry: expected hex strings like "#aabbcc"`,
    );
  }
  return colors;
}

export const __defaultsForTests = { DEFAULT_PALETTE };
