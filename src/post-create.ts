import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  copyFileSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";

export interface StepResult {
  name: string;
  ok: boolean;
  error?: string;
  retryHint?: string;
}

export type PackageManager = "pnpm" | "npm" | "yarn" | "bun";

// First match wins, so a repo carrying two lockfiles installs with the one
// listed first here.
const LOCKFILES: Array<[string, PackageManager]> = [
  ["pnpm-lock.yaml", "pnpm"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];

// Read from the main worktree's lockfile. No lockfile means no install step,
// and so no node_modules seeding either: the install is what reconciles a
// possibly-stale seed.
export function detectPackageManager(repoRoot: string): PackageManager | null {
  for (const [file, pm] of LOCKFILES) {
    if (existsSync(join(repoRoot, file))) return pm;
  }
  return null;
}

// Returns the repo-relative paths it created, for the caller to keep out of
// `git status`.
export function copyVscodeDir(from: string, to: string): string[] {
  const src = join(from, ".vscode");
  if (!existsSync(src)) return [];
  const dst = join(to, ".vscode");
  mkdirSync(dst, { recursive: true });
  const copied: string[] = [];
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const dstFile = join(dst, entry.name);
    if (existsSync(dstFile)) continue; // no-clobber, matches `cp -n`
    copyFileSync(join(src, entry.name), dstFile);
    copied.push(`.vscode/${entry.name}`);
  }
  return copied;
}

export function copyEnvrc(from: string, to: string): void {
  const src = join(from, ".envrc");
  if (!existsSync(src)) return;
  copyFileSync(src, join(to, ".envrc"));
}

// Appends an `export VAR="value"` line to the worktree's .envrc, but only
// if the variable isn't already exported there (idempotent on re-runs and
// respects existing user configuration).
export function ensureEnvrcExport(
  worktreePath: string,
  name: string,
  value: string,
): void {
  const envrcPath = join(worktreePath, ".envrc");
  if (!existsSync(envrcPath)) return;
  const current = readFileSync(envrcPath, "utf-8");
  const exportRegex = new RegExp(`^\\s*export\\s+${name}=`, "m");
  if (exportRegex.test(current)) return;
  const prefix = current.endsWith("\n") ? "" : "\n";
  appendFileSync(envrcPath, `${prefix}export ${name}="${value}"\n`);
}

export async function direnvAllow(cwd: string): Promise<StepResult> {
  return run({
    name: "direnv allow",
    cmd: "direnv",
    args: ["allow", cwd],
    retryHint: `direnv allow ${cwd}`,
  });
}

export async function pushBranch(
  worktreePath: string,
  branch: string,
): Promise<StepResult> {
  return run({
    name: "git push",
    cmd: "git",
    args: ["-C", worktreePath, "push", "-u", "origin", branch],
    retryHint: `git -C ${worktreePath} push -u origin ${branch}`,
  });
}

export async function installDependencies(
  cwd: string,
  pm: PackageManager,
): Promise<StepResult> {
  return run({
    name: `${pm} install`,
    cmd: pm,
    args: ["install"],
    cwd,
    retryHint: `cd ${cwd} && ${pm} install`,
  });
}

// Runs one user-configured `postCreate` command through `sh -c`, so pipes,
// `&&` and conditionals work. The MKWT_* variables let one global command list
// behave differently per repo or branch.
export async function runHook(
  command: string,
  env: { worktreePath: string; mainWorktreePath: string; branch: string },
): Promise<StepResult> {
  return run({
    name: `postCreate: ${command}`,
    cmd: "sh",
    args: ["-c", command],
    cwd: env.worktreePath,
    env: {
      MKWT_WORKTREE: env.worktreePath,
      MKWT_MAIN_WORKTREE: env.mainWorktreePath,
      MKWT_BRANCH: env.branch,
    },
    retryHint: `cd ${env.worktreePath} && ${command}`,
  });
}

// Starts an interactive `claude` session in the freshly-set-up worktree,
// seeded with the given prompt as the first message. Stdio is fully
// inherited so Claude takes over the terminal; control returns to mkwt
// (and then the cd-wrapper) once the user exits the session.
export async function runClaudePrompt(
  cwd: string,
  prompt: string,
): Promise<StepResult> {
  return run({
    name: "claude prompt",
    cmd: "claude",
    args: [prompt],
    cwd,
    interactive: true,
    retryHint: `cd ${cwd} && claude ${JSON.stringify(prompt)}`,
  });
}

interface RunOpts {
  name: string;
  cmd: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  retryHint?: string;
  // Inherit stdin too, for interactive child processes that need to take
  // over the terminal (e.g. an interactive `claude` session).
  interactive?: boolean;
}

function run(opts: RunOpts): Promise<StepResult> {
  return new Promise((resolve) => {
    const child = spawn(opts.cmd, opts.args, {
      cwd: opts.cwd,
      stdio: opts.interactive ? "inherit" : ["ignore", "inherit", "inherit"],
      env: opts.env ? { ...process.env, ...opts.env } : undefined,
    });
    child.on("error", (err) => {
      resolve({
        name: opts.name,
        ok: false,
        error: err.message,
        retryHint: opts.retryHint,
      });
    });
    child.on("exit", (code) => {
      if (code === 0) {
        resolve({ name: opts.name, ok: true });
      } else {
        resolve({
          name: opts.name,
          ok: false,
          error: `exited with code ${code}`,
          retryHint: opts.retryHint,
        });
      }
    });
  });
}
