#!/usr/bin/env python3
"""Stage copy-on-write clones of every node_modules dir in a worktree.

Usage: clone-node-modules.py <src-worktree> <staging-dir>

Walks <src-worktree> for node_modules directories (skipping hidden/build
dirs, never descending into node_modules itself) and clones each into the
same relative location under <staging-dir> using APFS clonefile(2). The
root node_modules is fanned out across a thread pool — its .pnpm dir holds
thousands of package dirs and the kernel walks each clone serially, so
per-subdir clones on many threads finish ~30% faster than one big clone.

Prints the relative path of each cloned dir to stdout. Exits 0 only if
every clone succeeded; the caller discards the staging dir otherwise.
Requires macOS + APFS (clonefile). Stdlib only.
"""

import ctypes
import ctypes.util
import os
import sys
from concurrent.futures import ThreadPoolExecutor

CLONE_NOFOLLOW = 0x0001  # clone the symlink itself, never its target
PRUNE = {".git", ".turbo", "dist", "tmp"}

libc = ctypes.CDLL(ctypes.util.find_library("c"), use_errno=True)


def clone(src: str, dst: str) -> None:
    if libc.clonefile(src.encode(), dst.encode(), CLONE_NOFOLLOW) != 0:
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err), src)


def clone_root_node_modules(src: str, dst: str, pool: ThreadPoolExecutor):
    """Clone the workspace-root node_modules with .pnpm fanned out."""
    os.mkdir(dst)
    futures = []
    for name in os.listdir(src):
        s, d = os.path.join(src, name), os.path.join(dst, name)
        if name == ".pnpm" and os.path.isdir(s) and not os.path.islink(s):
            os.mkdir(d)
            for sub in os.listdir(s):
                futures.append(
                    pool.submit(clone, os.path.join(s, sub), os.path.join(d, sub))
                )
        else:
            futures.append(pool.submit(clone, s, d))
    return futures


def find_node_modules(root: str):
    for dirpath, dirnames, _ in os.walk(root):
        if "node_modules" in dirnames:
            yield os.path.relpath(os.path.join(dirpath, "node_modules"), root)
            dirnames.remove("node_modules")
        dirnames[:] = [
            d for d in dirnames if d not in PRUNE and not d.startswith(".")
        ]


def main() -> int:
    src_root, dst_root = sys.argv[1], sys.argv[2]
    rels = list(find_node_modules(src_root))
    failures = 0
    with ThreadPoolExecutor(max_workers=min(16, os.cpu_count() or 4)) as pool:
        futures = []
        for rel in rels:
            src, dst = os.path.join(src_root, rel), os.path.join(dst_root, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            try:
                if rel == "node_modules":
                    futures += clone_root_node_modules(src, dst, pool)
                else:
                    futures.append(pool.submit(clone, src, dst))
            except OSError as err:
                print(f"clone failed: {err}", file=sys.stderr)
                failures += 1
        for future in futures:
            try:
                future.result()
            except OSError as err:
                print(f"clone failed: {err}", file=sys.stderr)
                failures += 1
    for rel in rels:
        print(rel)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
