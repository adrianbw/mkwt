import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  applyEdits,
  modify,
  parse as parseJsonc,
  type ParseError,
} from "jsonc-parser";
import { resolveTint } from "./palette.js";

export const SETTINGS_REL_PATH = ".vscode/settings.json";

export type VscodeTintResult =
  { status: "tinted" } | { status: "skipped"; reason: string };

export function tintVscode(opts: {
  worktreePath: string;
  worktreeDirName: string;
  palette: string[];
}): VscodeTintResult {
  const { worktreePath, worktreeDirName, palette } = opts;

  // A tracked settings.json is shared team config: a tint there would show up
  // as a modification on every branch, and an exclude entry cannot hide that.
  if (isTracked(worktreePath, SETTINGS_REL_PATH)) {
    return {
      status: "skipped",
      reason: `${SETTINGS_REL_PATH} is tracked by git`,
    };
  }

  const path = join(worktreePath, SETTINGS_REL_PATH);
  const original = existsSync(path) ? readFileSync(path, "utf-8") : "{}\n";

  // Rewriting a file that does not parse would drop whatever the user had in
  // it, so leave it alone.
  const errors: ParseError[] = [];
  const parsed = parseJsonc(original, errors, { allowTrailingComma: true });
  if (errors.length > 0 || typeof parsed !== "object" || parsed === null) {
    return {
      status: "skipped",
      reason: `${SETTINGS_REL_PATH} is not valid JSON`,
    };
  }

  const { bg, fg, inactiveFg } = resolveTint(worktreeDirName, palette);
  const colors: Record<string, string> = {
    "activityBar.background": bg,
    "activityBar.foreground": fg,
    "activityBar.inactiveForeground": inactiveFg,
    "statusBar.background": bg,
    "statusBar.foreground": fg,
  };

  // Edits go through jsonc-parser's `modify` per key, so comments and any
  // colorCustomizations the user set themselves survive.
  let text = original;
  for (const [key, value] of Object.entries(colors)) {
    const edits = modify(text, ["workbench.colorCustomizations", key], value, {
      formattingOptions: { insertSpaces: true, tabSize: 2 },
    });
    text = applyEdits(text, edits);
  }

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text.endsWith("\n") ? text : `${text}\n`);
  return { status: "tinted" };
}

function isTracked(worktreePath: string, relPath: string): boolean {
  try {
    execFileSync(
      "git",
      ["-C", worktreePath, "ls-files", "--error-unmatch", "--", relPath],
      { stdio: "ignore" },
    );
    return true;
  } catch {
    return false;
  }
}
