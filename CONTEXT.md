# Glossary

## Worktree

A git working directory checked out for a specific branch, stored adjacent
to the main clone at `<parent>/<repo>-worktrees/<branch>`. Slashes in branch
names are flattened to `_` for the directory name (e.g. branch
`feat/x` → directory `feat_x`).

## Main worktree

The original clone. Identified as the first entry of
`git worktree list --porcelain`. Treated as the source of truth for
`.vscode/`, `.envrc`, package-manager detection, and turbo detection — even when the user invokes
mkwt from inside a non-main worktree.

## Package manager

The tool used for the dependency install, picked from the first lockfile
found in the main worktree: `pnpm-lock.yaml` → pnpm, `bun.lock` or
`bun.lockb` → bun, `yarn.lock` → yarn, `package-lock.json` → npm. No
lockfile means no install and no node_modules seeding.

## postCreate hook

A shell command from the `postCreate` array in `~/.mkwtrc.json`. Runs in
the new worktree through `sh -c`, after the dependency install, one at a
time in list order. Gets `MKWT_WORKTREE`, `MKWT_MAIN_WORKTREE` and
`MKWT_BRANCH` in its environment. See docs/adr/0001.

## Palette pick

The hex color assigned to a worktree, computed as
`palette[sha1(worktreeDirName) % palette.length]`. Stable across runs for
the same worktree name. Used as the background for both the VSCode chrome
(`activityBar.background`, `statusBar.background`) and the Claude Code
status line.

## Tint

A trio `{ bg, fg, inactiveFg }` derived from a palette pick:

- `bg` — the palette color
- `fg` — `#1a1a1a` or `#ffffff`, picked by perceptual luminance of `bg`
- `inactiveFg` — `fg` blended 50% toward `bg`, used for inactive icons

## CD-wrapper function

The `mkwt()` shell function installed into `~/.zshrc` / `~/.bashrc` by
`install.sh`. Wraps the binary, exports a tempfile path via
`$MKWT_CD_FILE`, and `cd`s the parent shell to whatever path the binary
writes into that file, then runs `direnv allow` there if it has an
`.envrc` and `direnv` is installed. Re-running `install.sh` replaces an
existing block in place. Without this wrapper a TS subprocess can't
change the user's working directory.

## node_modules seeding

Copy-on-write clones (`clonefile(2)`, macOS/APFS only) of every
node_modules dir in the main worktree, staged into
`<worktreePath>.nm-staging-<pid>` while git fetches and checks out, then
renamed into the new worktree before the install runs. The install
reconciles the seed against the branch's lockfile, so the seed is an
optimization, never a source of truth — any failure (non-macOS, no
python3, `MKWT_NO_NM_CLONE=1`, clone error) falls back to a plain full
install. See docs/adr/0005.

## Post-create steps

Actions performed after `git worktree add` succeeds, in order:

1. Copy `.vscode/*` (no-clobber) and `.envrc` from the main worktree,
   then add any copied file git would report as untracked to the repo's
   local exclude
2. Tint Claude Code (write `.claude/settings.local.json` with a
   colored `statusLine.command` that delegates to the user-level one)
3. In parallel: `direnv allow`, `git push` when needed, and the
   dependency install (move the seeded node_modules into place, then
   `<package manager> install`)
4. Tint VSCode by editing `workbench.colorCustomizations` in
   `.vscode/settings.json`, unless git tracks that file or it does not
   parse
5. Run each postCreate hook in order

The VSCode tint edits the file in place with jsonc-parser, so comments
and unrelated settings survive. A tracked `settings.json` is shared
config; a tint there would show as a change on every branch, so it is
skipped. The local exclude lives in the common git dir — git
resolves `info/exclude` there even from a linked worktree — so a single
entry covers the main worktree and every linked one, and nothing is
committed.

`settings.local.json` outranks `~/.claude/settings.json`, so a bare
tint would replace a user-level status line rather than sit alongside
it. The generated command therefore reads `statusLine.command` out of
the user-level settings at render time and pipes it the same stdin
payload. Resolving at render time rather than baking the command in
keeps long-lived worktrees in step with later edits to that setting.

Always runs on creation. The idempotent "already exists" path skips
them (re-running the install every time the user reissues `mkwt`
on an existing worktree would be wasteful).

## --no-switch (`-n`)

Flag that suppresses only the `cd`-to-worktree behavior at the end of
the run. The worktree is created and every post-create step still
runs; the user's shell cwd is unchanged when mkwt exits.

## Creation mode

How the worktree's branch is materialized, chosen in this priority order:

1. **existing** — a local branch of that name already exists. We check it
   out as-is (`git worktree add <path> <branch>`, no `-b`), preserving any
   unpushed commits. Wins over every other mode. Only pushed if `origin`
   lacks the branch; if it already has it, the remote is left untouched.
2. **remote** — no local branch, but `origin/<branch>` exists. Checked out
   tracking the remote.
3. **base** — `--base <ref>` was passed and neither local nor remote branch
   exists. Branched off that ref, tracking nothing. A ref that resolves to
   nothing (even after a fetch) is an error, never a fallback: the base
   decides what the eventual PR is diffed against.

   `resolveBase` returns the spelling that resolved, because `develop` and
   `origin/develop` are different refs and a fresh clone only has the second.
   `git fetch origin <name>` writes FETCH_HEAD and opportunistically updates
   `refs/remotes/origin/<name>`, but never creates a local `<name>` — so a
   branch living only on origin is reachable as `origin/<name>` and by no
   shorter spelling. A value starting with `-` is refused before any git
   call: `git fetch origin --upload-pack=<cmd>` runs the command against a
   filesystem remote however the argument is quoted.

4. **current** — `--current` was passed and neither local nor remote branch
   exists. Branched off the current `HEAD`.
5. **default** — fallback. Branched off `origin/<default-branch>`.

`--base` beats `--current` (both name a base, so passing both is an error),
and both lose to an existing local or remote branch — resuming work must not
silently restart it somewhere else. When a base goes unused for that reason
mkwt warns and still exits 0: resuming is the right outcome, so failing would
break `mkwt --base X a-branch-I-already-have` for no good reason.

The priority order lives in `chooseCreationMode`, and the git commands each
mode runs in `worktreeAddCommands`. Both are pure and both are tested; the
functions around them only supply the answers to "does this ref exist".

If the branch is _already checked out in another worktree_, no new worktree
is created at all: mkwt cds into the existing one (whose directory name may
differ from the branch, e.g. after a rename).

## Batch mode

Invoking mkwt with more than one branch name in a single call. Each branch
gets its own worktree, created via the same per-branch flow as a single
invocation. Batch is a _provisioning_ operation, not a navigation one:
because a shell can only `cd` into one directory and an interactive
`claude` session owns the terminal, the two single-target tail behaviors
are disabled in batch:

- The `cd`-into-worktree step is suppressed (as if `--no-switch` were
  forced on).
- `--prompt` is rejected up front — combining it with multiple branches is
  an error, not a silent no-op.

Branches are processed best-effort and independently: a failure on one
does not stop the others. Each branch lands in one **batch outcome**
bucket, reported in an end-of-run summary:

- **created** — a new worktree was made. May carry a sub-note if an
  individual post-create step failed.
- **skipped** — nothing to do: the worktree already existed, or the branch
  was already checked out in another worktree. Not an error.
- **failed** — the worktree could not be created (invalid ref, path
  occupied by a non-worktree directory, git error).

mkwt exits non-zero if any branch is in the **failed** bucket _or_ any
**created** branch had a post-create step fail (matching single-branch
behavior, so `mkwt a b c && …` is safe). **skipped** counts as success.
The `created` vs `failed` distinction is about whether the worktree got
made; a created-but-with-failed-steps branch is still reported as
**created** (with a sub-note) — it just also flips the exit code.

## --current (`-c`)

Flag that, when the target branch does _not_ already exist locally or on
`origin`, branches the new worktree off the user's current `HEAD`
instead of `origin/<default-branch>`. Has no effect if the branch already
exists locally (checked out as-is) or on the remote (always checked out).
