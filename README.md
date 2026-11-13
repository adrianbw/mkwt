# mkwt

Create a new git worktree, copy local config (`.vscode/`, `.envrc`), tint your editor and Claude Code with a per-worktree color, install dependencies with whichever package manager the repo's lockfile names, and run any extra setup commands you configure.

On macOS the new worktree's `node_modules` is seeded from the main worktree via APFS copy-on-write clones (`clonefile(2)`), so the install only reconciles drift instead of linking thousands of packages. On a large pnpm monorepo that took a fresh worktree from ~46s to ~20s. Set `MKWT_NO_NM_CLONE=1` to disable. Details in [`docs/adr/0005-clonefile-node-modules-seeding.md`](./docs/adr/0005-clonefile-node-modules-seeding.md).

## Install

```sh
git clone git@github.com:adrianbw/mkwt.git
cd mkwt
./install.sh
```

This installs dependencies with `pnpm`, symlinks `bin/mkwt` into `~/.local/bin/`, and adds a small shell function to `~/.zshrc` / `~/.bashrc` that wraps the binary so it can `cd` your parent shell. Make sure `~/.local/bin` is on your `PATH`. Requires [pnpm](https://pnpm.io/installation) (or corepack), Node.js, and `git`.

## Usage

```sh
mkwt <branch-name> [more-branches...] [--base <ref>] [--current|-c] [--no-switch|-n] [--prompt|-p <prompt>]
```

| Flag                           | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| _none_                         | If `<branch>` exists on `origin`, check it out. Otherwise create it from `origin/<default-branch>` (detected via `git remote show origin`, fallback `main`).                                                                                                                                                                                                                                                                |
| `--base <ref>`                 | Create from this ref rather than `origin/<default>` — a branch, tag or commit. For scripted use: a branch stacked on a parent, or a repo whose trunk isn't the default branch. A name that exists only on origin is reached as `origin/<name>`, and mkwt says so. A ref that resolves to nothing is an error, never a fallback. Loses to a branch that already exists, with a warning. Cannot be combined with `--current`. |
| `--current` / `-c`             | Create from the current branch instead of `origin/<default>`. Only used when the branch doesn't already exist on the remote.                                                                                                                                                                                                                                                                                                |
| `--no-switch` / `-n`           | Run everything — post-create steps included — but don't `cd` your shell into the new worktree at the end. For "set this up but leave me where I am".                                                                                                                                                                                                                                                                        |
| `--prompt` / `-p` _\<prompt\>_ | Once setup finishes, start an interactive `claude` session in the new worktree seeded with this prompt. Control returns to your shell (which `cd`s you in) when you exit the session.                                                                                                                                                                                                                                       |

Worktrees are created at `<repo-parent>/<repo-name>-worktrees/<branch>` (slashes in branch names are flattened to `_`).

### Batch mode

Pass more than one branch name to create them all in a single invocation:

```sh
mkwt feat/a feat/b feat/c
```

Batch is a _provisioning_ operation, not a navigation one, so two single-target behaviors are disabled:

- The `cd`-into-worktree step is suppressed (as if `--no-switch` were forced on) — a shell can only land in one directory.
- `--prompt` is rejected up front — an interactive `claude` session owns the terminal and can't fan out.

Worktrees are created sequentially (no git-lock contention), then the post-create flow fans out across them with a concurrency cap of **3** so a big batch doesn't spawn one install per branch. Per-branch log lines are prefixed (`[feat/a] …`) since output interleaves. Duplicate branch names are collapsed.

Processing is **best-effort**: a failure on one branch never stops the others. At the end mkwt prints a summary bucketing each branch as **created**, **skipped** (already existed / already checked out), or **failed** (couldn't be created), and exits non-zero if any branch failed to create _or_ any post-create step failed. Rationale in [`docs/adr/0004-batch-two-phase-capped-fanout.md`](./docs/adr/0004-batch-two-phase-capped-fanout.md).

## What it does

1. Resolves the **main worktree** (first entry in `git worktree list --porcelain`) — paths come from there, not the current worktree.
2. Computes the new worktree path: `<parent>/<repo>-worktrees/<branch>`.
3. If that path already exists and is a worktree, just `cd` into it. **Idempotent.**
4. Cleans up a stale local branch with the same name (one with no worktree).
5. If the main worktree has a lockfile and you are on macOS: starts **seeding `node_modules`** from the main worktree into a staging dir (APFS `clonefile(2)`, copy-on-write), overlapping the fetch + checkout below. The install in step 9 reconciles the seed against the branch's lockfile, so a stale seed is safe.
6. Picks a creation path (the target branch and `origin/<default>` are fetched in parallel — one round-trip of latency, not two; checkout runs on all cores via `checkout.workers=0`):
   - Remote branch exists → check it out and set upstream.
   - `--base <ref>` → branch off that ref, push, set upstream.
   - `--current` → branch off `HEAD`, push, set upstream.
   - Default → branch off `origin/<default>`, push, set upstream.
7. Copies `.vscode/*` and `.envrc` from the main worktree into the new one (no-clobber). Copied files that git would report as untracked are added to the repo's local exclude (`.git/info/exclude`), so a new worktree starts clean; tracked and already-ignored files are left alone.
8. Tints Claude Code: writes `.claude/settings.local.json` with a `statusLine.command` that prints an ANSI-colored block, then hands off to the `statusLine.command` in your `~/.claude/settings.json` (same stdin payload), so a global status line keeps rendering after the block. Requires `jq`; without it, or with no global status line, you get the block alone. The file is **deep-merged** with any existing content, so your `permissions`/`hooks` stay intact. Color is `palette[sha1(branch) % palette.length]`; fg is auto-picked for contrast.
9. In parallel: runs `direnv allow`, pushes the branch if needed, and installs dependencies. The package manager comes from the main worktree's lockfile (`pnpm-lock.yaml` → pnpm, `bun.lock`/`bun.lockb` → bun, `yarn.lock` → yarn, `package-lock.json` → npm); the seeded `node_modules` is moved into place first. No lockfile, no install. In a repo with a `turbo.json`, the main worktree's `.turbo/cache` is shared through `TURBO_CACHE_DIR` and that export is added to the worktree's `.envrc`.
10. Tints **VSCode**: sets the activity-bar and status-bar colors under `workbench.colorCustomizations` in `.vscode/settings.json`, using the same palette pick. The edit keeps comments and other settings. It is skipped when git tracks `settings.json` (shared team config) or when the file does not parse. A newly created `settings.json` goes into the local exclude.
11. Runs your **`postCreate`** commands (see Config), in order.
12. Writes the worktree path to `$MKWT_CD_FILE` so the installed shell function can `cd` you in. The function then runs `direnv allow` if the worktree has an `.envrc`. Re-run `./install.sh` to update the function in an existing `~/.zshrc` / `~/.bashrc`.

If `git worktree add` fails, the command exits non-zero and nothing is left behind. If a **post-create** step fails, the worktree is preserved and the command exits non-zero with a `[ERROR] step X failed — Retry: <cmd>` message; recovery is manual (rerun the step). The rationale is in [`docs/adr/0003-no-postcreate-rollback.md`](./docs/adr/0003-no-postcreate-rollback.md).

## Config

Optional `~/.mkwtrc.json`:

```json
{
  "palette": ["#e8b4b8", "#a3de86", "#7eb8da", "#f7dc6f", "#bb8fce"],
  "postCreate": [
    "[ -f turbo.json ] && pnpm build",
    "cp \"$MKWT_MAIN_WORKTREE/.env.local\" . 2>/dev/null || true"
  ]
}
```

- `palette`: missing or empty → built-in 12-color default palette.
- `postCreate`: shell commands run in the new worktree after the install, one at a time, through `sh -c`. Each gets `MKWT_WORKTREE`, `MKWT_MAIN_WORKTREE` and `MKWT_BRANCH` in its environment. A failing command is reported with a retry line and does not stop the rest. They run only when mkwt creates a worktree, not when it `cd`s into an existing one. Rationale in [`docs/adr/0001-generic-core-with-postcreate-hooks.md`](./docs/adr/0001-generic-core-with-postcreate-hooks.md).

### Recipe: pull Vercel env vars into new worktrees

Vercel's `.vercel/` folder is gitignored, so a new worktree isn't linked to the Vercel project and has no `.env.local`. [`examples/vercel-env-pull.sh`](./examples/vercel-env-pull.sh) fixes both, but only for repos that are linked in your main checkout.

Setup: copy the script to `~/.config/mkwt/vercel-env-pull.sh` and add it to `~/.mkwtrc.json`:

```json
{
  "postCreate": ["bash \"$HOME/.config/mkwt/vercel-env-pull.sh\""]
}
```

For every `.vercel/` folder in the main checkout (up to 4 levels deep, skipping `node_modules` and `.git`), it copies only `project.json` and `repo.json` into the same place in the new worktree. It leaves `cache/`, `output/` and old `.env.*.local` files behind. Then it runs `vc env pull --yes`, which writes the `development` env vars to `.env.local`:

- **`project.json`** (from `vc link`): one pull in that folder.
- **`repo.json`** (from `vc link --repo`): one pull in each project's `directory`, because the CLI picks the project from the folder it runs in. A project folder that doesn't exist on the new branch is skipped with a message.

A repo that isn't linked to Vercel is left alone and the hook exits 0. If a pull fails (for example you're logged out of `vc`), the other pulls still run and the hook exits 1, so mkwt reports its usual retry line. It needs `vc` and `jq` on your `PATH`.

Caveats: `vc env pull` can add `.env.local` to the repo's `.gitignore`, which shows up as an uncommitted change if the file isn't already ignored. The `repo.json` path has only been tested with a stand-in `vc`, not against real Vercel.

## How the launcher works

`bin/mkwt` is a tiny bash wrapper that resolves the symlink chain back to the cloned repo, then `exec`s `tsx` on `src/main.ts`. No build step. See [`git-worktree-clean`](https://github.com/adrianbw/git-worktree-clean)'s README for a deeper explanation — the launcher pattern is identical.

## Why `MKWT_CD_FILE`?

A subprocess can't `cd` its parent shell. The installed shell function creates a tempfile, exports its path as `MKWT_CD_FILE`, runs the binary, then reads the file and `cd`s into whatever path the binary wrote. `--no-switch` simply skips writing the file. ADR: [`docs/adr/0002-cd-via-tempfile-and-shell-function.md`](./docs/adr/0002-cd-via-tempfile-and-shell-function.md).

## Glossary

See [`CONTEXT.md`](./CONTEXT.md).

## Tests

```sh
pnpm test
```

Unit tests cover the pure modules (`palette`, `config`, `json-merge`) and the file-writing steps against temp dirs. Integration is by smoke-testing the binary in real worktrees.

## Requirements

- Node.js 20+
- pnpm (or corepack), to install mkwt itself
- git
- Optional: `direnv` (skipped if missing), `jq` (for the Claude status-line hand-off)
- Optional: `python3` on macOS — used for the node_modules clone-seeding; without it (or on other platforms) mkwt silently falls back to a full install
