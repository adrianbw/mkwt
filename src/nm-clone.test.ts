import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { finishNmClone, startNmClone, type NmClone } from "./nm-clone.js";

// startNmClone shells out to python3 + clonefile(2), so these are real
// integration tests and only run on macOS (APFS). The staging dir is
// discarded via a detached `rm -rf`, so assertions on its removal poll.
const darwinOnly = describe.skipIf(process.platform !== "darwin");

async function eventually(check: () => boolean, ms = 3000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return check();
}

darwinOnly("startNmClone + finishNmClone", () => {
  let root: string;
  let main: string;
  let worktree: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "mkwt-nm-clone-"));
    main = join(root, "repo");
    worktree = join(root, "repo-worktrees", "feature");

    // Fake main worktree: a root node_modules with a .pnpm store, a symlink
    // package entry, a plain file, plus one package-level node_modules.
    mkdirSync(join(main, "node_modules", ".pnpm", "pkg-a", "node_modules"), {
      recursive: true,
    });
    writeFileSync(
      join(main, "node_modules", ".pnpm", "pkg-a", "node_modules", "index.js"),
      "module.exports = 1;\n",
    );
    symlinkSync(
      join(".pnpm", "pkg-a", "node_modules"),
      join(main, "node_modules", "pkg-a"),
    );
    writeFileSync(join(main, "node_modules", ".modules.yaml"), "store: x\n");
    mkdirSync(join(main, "packages", "lib1", "node_modules"), {
      recursive: true,
    });
    writeFileSync(
      join(main, "packages", "lib1", "node_modules", "marker.txt"),
      "lib1\n",
    );
    // A package that won't exist in the new worktree (removed on the branch).
    mkdirSync(join(main, "packages", "gone", "node_modules"), {
      recursive: true,
    });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("stages every node_modules dir and moves it into the worktree", async () => {
    const clone = startNmClone(main, worktree);
    // Simulate `git worktree add` finishing while the clone runs: the
    // worktree exists with packages/lib1 but without packages/gone.
    mkdirSync(join(worktree, "packages", "lib1"), { recursive: true });

    const moved = await finishNmClone(clone, worktree);

    expect(moved).toBe(2); // root + packages/lib1; packages/gone skipped
    expect(
      readFileSync(join(worktree, "node_modules", ".modules.yaml"), "utf-8"),
    ).toBe("store: x\n");
    expect(
      readFileSync(
        join(worktree, "packages", "lib1", "node_modules", "marker.txt"),
        "utf-8",
      ),
    ).toBe("lib1\n");
    expect(
      lstatSync(join(worktree, "node_modules", "pkg-a")).isSymbolicLink(),
    ).toBe(true);
    expect(existsSync(join(worktree, "packages", "gone"))).toBe(false);
    expect(await eventually(() => !existsSync(clone.tmpDir))).toBe(true);
  });

  it("returns null and discards staging when the clone fails", async () => {
    const clone: NmClone = {
      staged: Promise.resolve(null),
      tmpDir: join(root, "repo-worktrees", "feature.nm-staging-1"),
    };
    mkdirSync(clone.tmpDir, { recursive: true });
    mkdirSync(worktree, { recursive: true });

    expect(await finishNmClone(clone, worktree)).toBeNull();
    expect(existsSync(join(worktree, "node_modules"))).toBe(false);
    expect(await eventually(() => !existsSync(clone.tmpDir))).toBe(true);
  });

  it("never overwrites a node_modules that already exists in the worktree", async () => {
    const clone = startNmClone(main, worktree);
    mkdirSync(join(worktree, "node_modules"), { recursive: true });
    writeFileSync(join(worktree, "node_modules", "keep.txt"), "keep\n");

    const moved = await finishNmClone(clone, worktree);

    expect(moved).toBe(0);
    expect(
      readFileSync(join(worktree, "node_modules", "keep.txt"), "utf-8"),
    ).toBe("keep\n");
  });

  it("reaps a stale staging dir from a dead pid on the next run", async () => {
    const stale = `${worktree}.nm-staging-999999`;
    mkdirSync(stale, { recursive: true });

    const clone = startNmClone(main, worktree);
    mkdirSync(worktree, { recursive: true });
    await finishNmClone(clone, worktree);

    expect(await eventually(() => !existsSync(stale))).toBe(true);
  });
});
