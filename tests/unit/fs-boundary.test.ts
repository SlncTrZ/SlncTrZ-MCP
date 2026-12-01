import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse, resolve } from "node:path";
import {
  isContainedPath,
  resolveBoundaryRoot,
  resolveExistingBoundaryPath,
  type BoundaryError
} from "../../src/kernel/fs-boundary.js";

const cleanup: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "slnctrz-boundary-"));
  cleanup.push(dir);
  return dir;
}

afterEach(async () => {
  for (const path of cleanup.splice(0)) {
    await rm(path, { recursive: true, force: true });
  }
});

describe("filesystem boundary", () => {
  it("resolves an existing contained path", async () => {
    const root = await makeTempDir();
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "index.ts"), "export {};", "utf8");

    const result = await resolveExistingBoundaryPath(root, "src/index.ts");
    expect(result.relativePath).toBe("src/index.ts");
  });

  it("handles native filesystem roots without accepting sibling prefixes or traversal", async () => {
    const tempRoot = await makeTempDir();
    const filesystemRoot = parse(tempRoot).root;
    const descendant = join(filesystemRoot, "slnctrz-contained", "child");
    expect(isContainedPath(filesystemRoot, descendant)).toBe(true);

    const allowed = join(filesystemRoot, "slnctrz-contained");
    expect(isContainedPath(allowed, join(allowed, "child"))).toBe(true);
    expect(isContainedPath(allowed, `${allowed}-sibling`)).toBe(false);
    expect(isContainedPath(allowed, resolve(allowed, "..", "outside"))).toBe(false);
  });

  it("rejects lexical and symlink escape", async () => {
    const root = await makeTempDir();
    const outside = await makeTempDir();
    await writeFile(join(outside, "outside.txt"), "outside", "utf8");

    await expect(resolveExistingBoundaryPath(root, "../outside.txt")).rejects.toMatchObject({
      code: "permission_denied"
    } satisfies Partial<BoundaryError>);

    try {
      await symlink(join(outside, "outside.txt"), join(root, "link.txt"));
    } catch {
      return;
    }
    await expect(resolveExistingBoundaryPath(root, "link.txt")).rejects.toMatchObject({
      code: "permission_denied"
    } satisfies Partial<BoundaryError>);
  });

  it("denies protected paths even inside an allowed root", async () => {
    const root = await makeTempDir();
    await mkdir(join(root, ".git"));
    await writeFile(join(root, ".git", "config"), "protected", "utf8");
    await writeFile(join(root, ".env.local"), "protected", "utf8");

    await expect(resolveExistingBoundaryPath(root, ".git/config")).rejects.toMatchObject({
      code: "permission_denied"
    } satisfies Partial<BoundaryError>);
    await expect(resolveExistingBoundaryPath(root, ".env.local")).rejects.toMatchObject({
      code: "permission_denied"
    } satisfies Partial<BoundaryError>);
  });

  it("rejects a configured root inside a protected directory", async () => {
    const parent = await makeTempDir();
    const root = join(parent, ".ssh");
    await mkdir(root);

    await expect(resolveBoundaryRoot(root)).rejects.toMatchObject({
      code: "permission_denied"
    } satisfies Partial<BoundaryError>);
  });

  it("preserves existing Owner-granted product paths while protecting SAC and Host Token state", async () => {
    const root = await makeTempDir();
    await mkdir(join(root, "secrets"), { recursive: true });
    await writeFile(join(root, "secrets", "owner-passphrase"), "synthetic", "utf8");
    await writeFile(join(root, "client.env"), "SYNTHETIC=value", "utf8");
    await mkdir(join(root, "SlncTrZ_Agents_Chat"));
    await writeFile(join(root, "SlncTrZ_Agents_Chat", "mailboxes.sqlite3"), "synthetic");
    await writeFile(join(root, "secrets", "host-tokens.sqlite3"), "synthetic");
    for (const privatePath of [
      "SlncTrZ_Agents_Chat/mailboxes.sqlite3",
      "secrets/host-tokens.sqlite3"
    ]) {
      await expect(resolveExistingBoundaryPath(root, privatePath)).rejects.toMatchObject({
        code: "permission_denied"
      } satisfies Partial<BoundaryError>);
    }

    // Windows temp paths may use an 8.3 alias; the boundary returns the canonical path.
    await expect(resolveBoundaryRoot(root)).resolves.toBe(await realpath(root));
    await expect(
      resolveExistingBoundaryPath(root, "secrets/owner-passphrase")
    ).resolves.toMatchObject({
      relativePath: "secrets/owner-passphrase"
    });
    await expect(resolveExistingBoundaryPath(root, "client.env")).resolves.toMatchObject({
      relativePath: "client.env"
    });
  });

  it("rejects NUL bytes and UNC network-share path forms", async () => {
    const root = await makeTempDir();
    // UNC network share + NUL fail closed at the boundary on every platform.
    for (const candidate of ["\\\\server\\share", "a\0b"]) {
      await expect(resolveExistingBoundaryPath(root, candidate)).rejects.toMatchObject({
        code: "invalid_path"
      } satisfies Partial<BoundaryError>);
    }
  });
});
