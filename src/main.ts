import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { loadConfig } from "./config.js";
import { tintClaude } from "./claude-tint.js";
import { excludeLocally } from "./git-exclude.js";
import { SETTINGS_REL_PATH, tintVscode } from "./vscode-tint.js";
import type { Config } from "./types.js";
import {
  branchAtWorktree,
  createWorktree,
  determineCreationMode,
  isInsideGitRepo,
  isWorktree,
  pathExists,
  resolveBase,
  resolvePaths,
  worktreeForBranch,
} from "./worktree.js";
import {
  copyEnvrc,
  copyVscodeDir,
  detectPackageManager,
  direnvAllow,
  ensureEnvrcExport,
  installDependencies,
  pushBranch,
  runClaudePrompt,
  runHook,
  type PackageManager,
  type StepResult,
} from "./post-create.js";
import {
  canCloneNodeModules,
  discardNmClone,
  finishNmClone,
  startNmClone,
  type NmClone,
} from "./nm-clone.js";

// Cap on how many worktrees run their post-create flow concurrently in batch
// mode. Each worktree already fans out up to four subprocesses internally, so
// this bounds the worst case (e.g. ~3 parallel `pnpm install`s) rather than
// spawning one per branch. See docs/adr/0004.
const BATCH_CONCURRENCY = 3;

// Per-branch logger. In batch mode `label` is the branch name, so the
// interleaved output of concurrent post-create steps stays attributable;
// in single-branch mode there is no prefix and output is unchanged.
interface Log {
  info(msg: string): void;
  /** Nothing failed, but the caller did not get what they asked for. */
  warn(msg: string): void;
  error(msg: string): void;
}

function makeLog(label?: string): Log {
  const prefix = label ? `[${label}] ` : "";
  return {
    info: (msg) => process.stderr.write(`[INFO] ${prefix}${msg}\n`),
    warn: (msg) => process.stderr.write(`[WARN] ${prefix}${msg}\n`),
    error: (msg) => process.stderr.write(`[ERROR] ${prefix}${msg}\n`),
  };
}

interface BranchContext {
  branch: string;
  mainWorktreePath: string;
  worktreePath: string;
  worktreeDirName: string;
  needsPush: boolean;
  // In-flight node_modules seeding (APFS clone of the main worktree's
  // node_modules), started before the fetch + checkout so it overlaps them.
  // Consumed by the pnpm-install step; undefined when seeding is unavailable.
  nmClone?: NmClone;
}

// Facts derived from the main worktree that are identical for every branch in
// a batch, so they're computed once up front rather than per branch.
interface Shared {
  config: Config;
  packageManager: PackageManager | null;
  turboCacheDir?: string;
}

type Prepared =
  | { status: "created"; ctx: BranchContext }
  | { status: "skipped"; path: string; reason: string }
  | { status: "failed"; reason: string };

async function main(): Promise<void> {
  const totalStart = Date.now();
  const program = new Command();
  program
    .name("mkwt")
    .description(
      "Create one or more git worktrees, copy local config, tint your editor and Claude Code, and install dependencies. Pass multiple branch names to create them all (batch mode).",
    )
    .argument("<branches...>", "branch name(s) to create or check out")
    .option(
      "-c, --current",
      "create from the current branch instead of origin/<default>",
      false,
    )
    .option(
      "--base <ref>",
      "create from this ref instead of origin/<default> — a branch, tag or commit, local or on origin. Cannot be combined with --current",
    )
    .option(
      "-n, --no-switch",
      "run post-create steps but don't cd into the worktree at the end",
    )
    .option(
      "-p, --prompt <prompt>",
      "once setup is done, start an interactive `claude` session in the new worktree seeded with this prompt (single branch only)",
    )
    .showHelpAfterError()
    .parse(process.argv);

  const branches = program.args;
  const opts = program.opts<{
    current: boolean;
    switch: boolean;
    prompt?: string;
    base?: string;
  }>();
  // commander's `--no-X` populates opts.X = false when present
  const noSwitch = opts.switch === false;
  const fromCurrent = opts.current;

  if (!isInsideGitRepo()) {
    console.error("Not inside a git repository.");
    process.exit(1);
  }

  // Both name a base, and silently preferring one would make the other a lie.
  if (opts.base !== undefined && fromCurrent) {
    makeLog().error(
      "--base and --current both choose a base; pass one. (--current means --base HEAD.)",
    );
    process.exit(1);
  }

  // Refused rather than fallen back from: the base decides what the eventual PR
  // is diffed against, so a quiet retreat to origin/<default> would open it
  // against the wrong branch.
  //
  // The resolved spelling is what gets used: `develop` and `origin/develop` are
  // different refs, and a fresh clone only has the second.
  let base: string | undefined;
  if (opts.base !== undefined) {
    const resolved = await resolveBase(opts.base);
    if (resolved === null) {
      makeLog().error(
        `--base ${opts.base} does not name a commit this repository can reach, even after fetching it.`,
      );
      process.exit(1);
    }
    if (resolved !== opts.base) {
      makeLog().info(`--base ${opts.base} resolved to ${resolved}.`);
    }
    base = resolved;
  }

  // Dedupe while preserving first-occurrence order, so an accidental repeat
  // (`mkwt a b a`) doesn't self-skip on the second pass.
  const seen = new Set<string>();
  const unique = branches.filter((b) => !seen.has(b) && seen.add(b));

  if (unique.length > 1) {
    // Batch is a provisioning operation: --prompt owns the terminal and can't
    // fan out, so reject it up front rather than silently ignoring it.
    if (opts.prompt) {
      makeLog().error(
        "--prompt cannot be combined with multiple branches (it starts a single interactive session).",
      );
      process.exit(1);
    }
    if (branches.length !== unique.length) {
      makeLog().info(
        `Collapsed ${branches.length - unique.length} duplicate branch name(s).`,
      );
    }
    await runBatch(unique, { fromCurrent, base }, totalStart);
    return;
  }

  // ── Single-branch path (behaviorally unchanged) ───────────────────────────
  const branch = unique[0];
  const log = makeLog();
  const prepared = await prepareBranch(branch, fromCurrent, log, base);

  if (prepared.status === "failed") {
    log.error(prepared.reason);
    process.exit(1);
  }

  if (prepared.status === "skipped") {
    if (!noSwitch) writeCdFile(prepared.path);
    if (opts.prompt) await runClaudePrompt(prepared.path, opts.prompt);
    return;
  }

  const shared = computeShared(prepared.ctx.mainWorktreePath, log);
  const results = await runPostCreate(prepared.ctx, shared, log);

  if (!noSwitch) writeCdFile(prepared.ctx.worktreePath);
  const totalMs = Date.now() - totalStart;
  log.info(`Total: ${(totalMs / 1000).toFixed(1)}s`);

  // Surface any post-create failures before Claude takes over the terminal,
  // but don't exit yet — the worktree is usable, so still launch the session.
  const hadFailures = reportFailures(results, log);

  if (opts.prompt) {
    await runClaudePrompt(prepared.ctx.worktreePath, opts.prompt);
  }

  if (hadFailures) process.exit(1);
}

// Phase 1 for one branch: resolve paths, handle the idempotent "already there"
// cases, then create the worktree. Pure of cd/prompt concerns so both the
// single-branch and batch paths can share it. Logs the same info lines as
// before; lets the caller decide what to do with each outcome.
async function prepareBranch(
  branch: string,
  fromCurrent: boolean,
  log: Log,
  base?: string,
): Promise<Prepared> {
  const { mainWorktreePath, worktreePath, worktreeDirName } =
    resolvePaths(branch);

  // Authoritative idempotency check: is the requested branch already checked
  // out in a worktree? Ask git, not the directory name — the worktree's dir
  // may have been created under a different name, or (more often) the branch
  // was renamed after creation. cd into the path git reports, never a path
  // recomputed from the branch name.
  const existingWorktree = worktreeForBranch(branch);
  if (existingWorktree) {
    log.info(
      `Branch '${branch}' is already checked out at: ${existingWorktree}`,
    );
    return {
      status: "skipped",
      path: existingWorktree,
      reason: `already checked out at ${existingWorktree}`,
    };
  }

  // The branch isn't checked out anywhere. If a directory already occupies the
  // path we'd create, it's a name collision — usually a worktree whose branch
  // was renamed away from its dir name. Don't cd into it (that lands the user
  // on the wrong branch, silently); report what's actually there and stop.
  if (pathExists(worktreePath)) {
    if (isWorktree(worktreePath)) {
      const actual = branchAtWorktree(worktreePath);
      const occupant = actual ? `branch '${actual}'` : "a detached HEAD";
      return {
        status: "failed",
        reason:
          `A worktree already occupies ${worktreePath},\n` +
          `        but it has ${occupant} checked out — not '${branch}'.\n` +
          `        Rename or remove that worktree, or pass the branch you meant.`,
      };
    }
    return {
      status: "failed",
      reason:
        `Directory already exists but is not a worktree: ${worktreePath}\n` +
        `        Remove or rename it first, then try again.`,
    };
  }

  // Kick off node_modules seeding before the fetch + checkout so the clone
  // (the slowest local step) overlaps them. Only repos with a lockfile get an
  // install, which is what makes a possibly-stale seed safe to use.
  let nmClone: NmClone | undefined;
  if (
    detectPackageManager(mainWorktreePath) !== null &&
    canCloneNodeModules(mainWorktreePath)
  ) {
    nmClone = startNmClone(mainWorktreePath, worktreePath);
    log.info("Seeding node_modules from main worktree (APFS clone)...");
  }

  const wtStart = Date.now();
  const { mode, defaultBranch } = await determineCreationMode({
    branch,
    fromCurrent,
    base,
  });
  // A branch that already exists is resumed rather than recreated, so a
  // requested base goes unused. Exit stays 0 — resuming is right, and failing
  // would break `mkwt --base X a-branch-I-already-have` for no good reason —
  // but a caller who named a base did not get it, and silence reads as though
  // they had. Say which base the worktree is actually on.
  if (base !== undefined && mode !== "base") {
    log.warn(
      `--base ${base} not used: ${branch} already exists ${mode === "existing" ? "locally" : "on origin"}, so it was checked out as it stands. Its base is whatever that branch already had.`,
    );
  }
  let needsPush = false;
  try {
    ({ needsPush } = createWorktree({
      branch,
      worktreePath,
      mode,
      defaultBranch,
      base,
    }));
  } catch (err) {
    if (nmClone) discardNmClone(nmClone);
    return {
      status: "failed",
      reason: `Failed to create worktree: ${err instanceof Error ? err.message : err}`,
    };
  }

  const wtMs = Date.now() - wtStart;
  log.info(
    `Worktree created at: ${worktreePath} (${(wtMs / 1000).toFixed(1)}s)`,
  );

  return {
    status: "created",
    ctx: {
      branch,
      mainWorktreePath,
      worktreePath,
      worktreeDirName,
      needsPush,
      nmClone,
    },
  };
}

// Compute the main-worktree-derived facts shared across every branch. Also
// sets process.env.TURBO_CACHE_DIR (once) so post-create installs reuse the
// main worktree's content-addressed turbo cache. Turbo repos only: elsewhere
// the export would just add noise to every worktree's .envrc.
function computeShared(mainWorktreePath: string, log: Log): Shared {
  const config = loadConfig();
  const packageManager = detectPackageManager(mainWorktreePath);
  const turboRepo = existsSync(join(mainWorktreePath, "turbo.json"));

  let turboCacheDir: string | undefined;
  if (!turboRepo) {
    // no turbo, nothing to share
  } else if (!process.env.TURBO_CACHE_DIR) {
    const sharedCache = join(mainWorktreePath, ".turbo", "cache");
    if (existsSync(sharedCache)) {
      process.env.TURBO_CACHE_DIR = sharedCache;
      turboCacheDir = sharedCache;
      log.info(`Reusing turbo cache: ${sharedCache}`);
    }
  } else {
    // Already exported (by the user or an earlier call) — still persist it to
    // each worktree's .envrc below.
    turboCacheDir = process.env.TURBO_CACHE_DIR;
  }

  return { config, packageManager, turboCacheDir };
}

// Phase 2 for one created worktree: copy config, tint, and run the parallel
// install/push/direnv steps. Returns the per-step results so the caller can
// report failures. Safe to run concurrently for different worktrees.
async function runPostCreate(
  ctx: BranchContext,
  shared: Shared,
  log: Log,
): Promise<StepResult[]> {
  excludeLocally(
    ctx.worktreePath,
    copyVscodeDir(ctx.mainWorktreePath, ctx.worktreePath),
  );
  copyEnvrc(ctx.mainWorktreePath, ctx.worktreePath);

  // Persist the shared turbo cache to this worktree's .envrc so future
  // `pnpm build` runs from the user's shell share the same cache.
  if (shared.turboCacheDir) {
    ensureEnvrcExport(
      ctx.worktreePath,
      "TURBO_CACHE_DIR",
      shared.turboCacheDir,
    );
  }

  tintClaude({
    worktreePath: ctx.worktreePath,
    worktreeDirName: ctx.worktreeDirName,
    palette: shared.config.palette,
  });

  // Run direnv allow + the dependency install + git push in parallel — none of
  // them depend on each other. The push only needs the local worktree to
  // exist (it does) and just creates the remote ref + sets upstream.
  const hasEnvrc = existsSync(join(ctx.worktreePath, ".envrc"));
  const parallel: Array<Promise<StepResult>> = [];
  if (hasEnvrc) {
    parallel.push(timed(log, "direnv allow", direnvAllow(ctx.worktreePath)));
  }
  if (ctx.needsPush) {
    parallel.push(
      timed(log, "git push", pushBranch(ctx.worktreePath, ctx.branch)),
    );
  }
  if (shared.packageManager) {
    parallel.push(
      timed(
        log,
        `${shared.packageManager} install`,
        seedAndInstall(ctx, shared.packageManager, log),
      ),
    );
  } else {
    log.info("No lockfile in the main worktree; skipping dependency install.");
  }
  const results = await Promise.all(parallel);

  const tint = timedSync(log, "vscode tint", () =>
    tintVscode({
      worktreePath: ctx.worktreePath,
      worktreeDirName: ctx.worktreeDirName,
      palette: shared.config.palette,
    }),
  );
  if (tint.status === "skipped") {
    log.info(`  vscode tint skipped: ${tint.reason}`);
  } else {
    excludeLocally(ctx.worktreePath, [SETTINGS_REL_PATH]);
  }

  // Hooks run last and in order, after the install, so they can rely on
  // node_modules and on each other. A failing hook does not stop the rest:
  // each is reported with its own retry line, like the built-in steps.
  for (const command of shared.config.postCreate) {
    results.push(
      await timed(
        log,
        `postCreate: ${command}`,
        runHook(command, {
          worktreePath: ctx.worktreePath,
          mainWorktreePath: ctx.mainWorktreePath,
          branch: ctx.branch,
        }),
      ),
    );
  }

  return results;
}

// Wait for the in-flight node_modules seed (if any), move it into the
// worktree, then install dependencies. On a seeded tree the install only
// reconciles drift between the seed and this branch's lockfile rather than
// linking every package. Falls back to a plain (full) install when seeding
// failed.
async function seedAndInstall(
  ctx: BranchContext,
  pm: PackageManager,
  log: Log,
): Promise<StepResult> {
  if (ctx.nmClone) {
    const start = Date.now();
    const moved = await finishNmClone(ctx.nmClone, ctx.worktreePath);
    const secs = ((Date.now() - start) / 1000).toFixed(1);
    if (moved === null) {
      log.info("  node_modules seed failed — running a full install instead");
    } else {
      log.info(`  node_modules seeded: ${moved} dirs (${secs}s waited)`);
    }
  }
  return installDependencies(ctx.worktreePath, pm);
}

interface BatchOutcome {
  branch: string;
  status: "created" | "skipped" | "failed";
  detail: string;
  stepFailures: number;
}

// Batch mode: serial worktree creation (no git-lock contention), then a
// concurrency-capped fan-out of the post-create flow. Best-effort — a failure
// on one branch never stops the others; everything is reported in a summary
// and mkwt exits non-zero only if any branch failed. See docs/adr/0004.
async function runBatch(
  branches: string[],
  opts: { fromCurrent: boolean; base?: string },
  totalStart: number,
): Promise<void> {
  // Phase 1: create every worktree sequentially.
  const created: BranchContext[] = [];
  const outcomes: BatchOutcome[] = [];
  let mainWorktreePath: string | undefined;

  for (const branch of branches) {
    const log = makeLog(branch);
    const prepared = await prepareBranch(
      branch,
      opts.fromCurrent,
      log,
      opts.base,
    );
    if (prepared.status === "created") {
      mainWorktreePath = prepared.ctx.mainWorktreePath;
      created.push(prepared.ctx);
      outcomes.push({
        branch,
        status: "created",
        detail: prepared.ctx.worktreePath,
        stepFailures: 0,
      });
    } else if (prepared.status === "skipped") {
      outcomes.push({
        branch,
        status: "skipped",
        detail: prepared.reason,
        stepFailures: 0,
      });
    } else {
      log.error(prepared.reason);
      outcomes.push({
        branch,
        status: "failed",
        detail: prepared.reason,
        stepFailures: 0,
      });
    }
  }

  // Phase 2: capped-parallel post-create across the created worktrees.
  if (created.length > 0 && mainWorktreePath) {
    const shared = computeShared(mainWorktreePath, makeLog());
    const byBranch = new Map(outcomes.map((o) => [o.branch, o]));
    await mapWithLimit(created, BATCH_CONCURRENCY, async (ctx) => {
      const log = makeLog(ctx.branch);
      const results = await runPostCreate(ctx, shared, log);
      reportFailures(results, log);
      byBranch.get(ctx.branch)!.stepFailures = results.filter(
        (r) => !r.ok,
      ).length;
    });
  }

  printBatchSummary(outcomes, totalStart);

  // Exit non-zero if any branch couldn't be created OR any post-create step
  // failed — matches single-branch behavior so `mkwt a b c && …` is safe.
  const hadFailures = outcomes.some(
    (o) => o.status === "failed" || o.stepFailures > 0,
  );
  if (hadFailures) process.exit(1);
}

function printBatchSummary(outcomes: BatchOutcome[], totalStart: number): void {
  const log = makeLog();
  const counts = { created: 0, skipped: 0, failed: 0 };
  for (const o of outcomes) counts[o.status]++;

  const totalMs = Date.now() - totalStart;
  log.info(
    `Batch complete in ${(totalMs / 1000).toFixed(1)}s: ` +
      `${counts.created} created, ${counts.skipped} skipped, ${counts.failed} failed`,
  );

  const branchWidth = Math.max(...outcomes.map((o) => o.branch.length));
  for (const o of outcomes) {
    const branch = o.branch.padEnd(branchWidth);
    const note =
      o.status === "created" && o.stepFailures > 0
        ? `  (${o.stepFailures} post-create step${o.stepFailures === 1 ? "" : "s"} failed)`
        : "";
    process.stderr.write(
      `  ${o.status.padEnd(7)}  ${branch}  → ${o.detail}${note}\n`,
    );
  }
}

// Runs `fn` over `items` with at most `limit` in flight at once.
async function mapWithLimit<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const idx = next++;
        await fn(items[idx]);
      }
    },
  );
  await Promise.all(workers);
}

async function timed(
  log: Log,
  label: string,
  promise: Promise<StepResult>,
): Promise<StepResult> {
  const start = Date.now();
  const result = await promise;
  const ms = Date.now() - start;
  log.info(
    `  ${label}: ${(ms / 1000).toFixed(1)}s${result.ok ? "" : " (failed)"}`,
  );
  return result;
}

function timedSync<T>(log: Log, label: string, fn: () => T): T {
  const start = Date.now();
  const result = fn();
  const ms = Date.now() - start;
  log.info(`  ${label}: ${(ms / 1000).toFixed(1)}s`);
  return result;
}

function writeCdFile(path: string): void {
  const cdFile = process.env.MKWT_CD_FILE;
  if (cdFile) writeFileSync(cdFile, path);
}

// Prints any failed post-create steps and returns whether there were any.
// The caller decides when to exit non-zero (so an interactive Claude
// session can still run first).
function reportFailures(results: StepResult[], log: Log): boolean {
  const failed = results.filter((r) => !r.ok);
  if (failed.length === 0) return false;
  for (const f of failed) {
    log.error(
      `post-create step '${f.name}' failed: ${f.error}` +
        (f.retryHint ? `\n        Retry: ${f.retryHint}` : ""),
    );
  }
  return true;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
