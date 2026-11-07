import { join } from "node:path";
import { colord } from "colord";
import { mergeJsonFile } from "./json-merge.js";
import { resolveTint } from "./palette.js";

export function tintClaude(opts: {
  worktreePath: string;
  worktreeDirName: string;
  palette: string[];
}): void {
  const { worktreePath, worktreeDirName, palette } = opts;
  const { bg, fg } = resolveTint(worktreeDirName, palette);

  const command = buildStatusLineCommand({
    bg,
    fg,
    label: worktreeDirName,
  });

  const settingsPath = join(worktreePath, ".claude", "settings.local.json");
  mergeJsonFile(settingsPath, {
    statusLine: {
      type: "command",
      command,
      padding: 0,
    },
  });
}

const QUERY = `'.statusLine.command // empty'`;

const stripJsonc = [
  `sed 's|^[[:space:]]*//.*||' "$s" 2>/dev/null`,
  `tr '\\n' ' '`,
  `sed -E 's|,[[:space:]]*([]}])|\\1|g'`,
].join(" | ");

export function buildStatusLineCommand(opts: {
  bg: string;
  fg: string;
  label: string;
}): string {
  const { r: br, g: bg2, b: bb } = colord(opts.bg).toRgb();
  const { r: fr, g: fg2, b: fb } = colord(opts.fg).toRgb();
  // ANSI truecolor: ESC [38;2;R;G;Bm  → fg, ESC [48;2;R;G;Bm → bg
  // shellEscape the label in case it has single quotes
  const safeLabel = opts.label.replace(/'/g, `'\\''`);
  const block =
    `printf ` +
    `'\\033[48;2;${br};${bg2};${bb}m\\033[38;2;${fr};${fg2};${fb}m${safeLabel}\\033[0m'`;

  // `.claude/settings.local.json` outranks `~/.claude/settings.json`, so the
  // block would be the whole status line unless it hands off to whatever the
  // user configured globally. Claude Code delivers the payload on stdin, which
  // reads once — hold it so the handoff can replay it.
  return [
    `input=$(cat)`,
    block,
    `s=$HOME/.claude/settings.json`,
    // A settings file jq refuses is retried with whole-line `//` comments and
    // trailing commas taken out, matching the JSONC that `readJsonIfExists`
    // accepts. The strip is a fallback rather than the path, so a file jq can
    // already read is never rewritten by a regex.
    `next=$(jq -r ${QUERY} "$s" 2>/dev/null) || next=$(${stripJsonc} | jq -r ${QUERY} 2>/dev/null)`,
    // The block has already been printed by the time the handoff runs, so a
    // failing global status line must not fail the whole command.
    `if [ -n "$next" ]; then printf ' '; printf '%s' "$input" | sh -c "$next" || true; fi`,
  ].join("; ");
}
