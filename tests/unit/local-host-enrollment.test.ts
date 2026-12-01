import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runStandaloneCli } from "../../src/app/standalone-cli.js";
import { HostTokenStore } from "../../src/auth/host-token-store.js";
import { ensureManagedStateLayout, managedStatePaths } from "../../src/owner/managed-state.js";
import { writeInstallationMetadata } from "../../src/standalone/installation-metadata.js";

it("enrolls only against initialized local state without network, Owner secret, or bearer on stdout", async () => {
  const root = await mkdtemp(join(tmpdir(), "slnctrz-local-enrollment-"));
  let store: HostTokenStore | undefined;
  try {
    const paths = managedStatePaths(root);
    await ensureManagedStateLayout(paths);
    await writeInstallationMetadata(paths.installationMetadataFile, {
      installMode: "user",
      installRoot: join(root, "install"),
      stateRoot: root,
      configRoot: join(root, "config"),
      serviceMode: "foreground",
      serviceName: "test",
      releaseChannel: "stable",
      host: "127.0.0.1",
      port: 3100,
      authorityMode: "restricted",
      initialPath: root
    });
    const credentialFile = join(root, "agent.credential");
    const lines: string[] = [];
    const enroll = () =>
      runStandaloneCli(
        ["host-token", "register", "--label", "agent", "--credential-file", credentialFile],
        {
          environment: { SLNCTRZ_STATE_ROOT: root },
          output: { write: (message) => lines.push(message) },
          fetch: () => {
            throw new Error("Local enrollment must not use HTTP");
          }
        }
      );
    await expect(enroll()).rejects.toThrow("host_token_store_not_initialized");
    store = new HostTokenStore(paths.hostTokensDatabaseFile);
    await expect(enroll()).resolves.toBe(true);
    const token = (await readFile(credentialFile, "utf8")).trim();
    expect(token).toMatch(/^hst_[a-zA-Z0-9_-]{43}$/u);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(token);
    expect(store.authenticate(token)?.label).toBe("agent");
    expect(store.audit()[0]).toMatchObject({ event: "issued", actor: "local_cli" });
    if (process.platform !== "win32") expect((await stat(credentialFile)).mode & 0o777).toBe(0o600);
    await expect(enroll()).rejects.toMatchObject({ code: "EEXIST" });
    expect(store.list()).toHaveLength(1);
  } finally {
    store?.close();
    await rm(root, { recursive: true, force: true });
  }
});
