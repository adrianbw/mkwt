# 0001 — Generic core with a `postCreate` hook list

**Status:** Accepted
**Date:** 2026-11-07

## Context

Most of mkwt's value is in what happens _after_ `git worktree add` succeeds:
copying local editor config, tinting the editor and Claude Code, installing
dependencies, pushing the branch. Some repos need more than that, such as a
code generator or a tool that installs its own config into each checkout.

mkwt could bake each repo's extra steps into the source, or keep the core
generic and let the user add steps.

## Decision

The core steps are generic and driven by what is on disk:

- The package manager comes from the main worktree's lockfile
  (`pnpm-lock.yaml`, `bun.lock`/`bun.lockb`, `yarn.lock`, `package-lock.json`).
  No lockfile, no install.
- The VSCode tint goes into `.vscode/settings.json`, but only when git does
  not track that file.
- The turbo cache is shared only when the main worktree has a `turbo.json`.

Anything repo-specific goes in an optional `postCreate` list of shell
commands in `~/.mkwtrc.json`. They run after the install, in order, through
`sh -c`, with `MKWT_WORKTREE`, `MKWT_MAIN_WORKTREE` and `MKWT_BRANCH` set.
A command that should only apply to some repos tests for it itself, e.g.
`[ -f turbo.json ] && pnpm build`.

## Consequences

- No plugin loader and no per-repo config files. One flat list, one place.
- A failing hook is reported with a retry line, like the built-in steps, and
  does not stop later hooks. See ADR 0003.
- Per-repo conditions live in shell, not in a config schema. If that gets
  unwieldy, a per-repo map in the config is the next step.

## Alternatives considered

- **Hard-code repo-specific steps.** Rejected: it ties the tool to one
  employer's repos.
- **Per-repo hook files checked into each repo.** Rejected for now: they
  would run code from whatever branch is checked out, and need a trust model.
