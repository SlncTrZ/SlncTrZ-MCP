import { open, unlink } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { ensureWindowsPrivateAcl } from "../shared/windows-private-acl.js";
import { HostTokenStore, type HostTokenMetadata } from "./host-token-store.js";

/** OS access to the initialized private database is the enrollment authorization. */
export async function enrollLocalHostToken(
  databaseFile: string,
  label: string,
  credentialFile: string
): Promise<HostTokenMetadata> {
  if (!isAbsolute(credentialFile)) throw new Error("Credential file must be an absolute path");
  const store = new HostTokenStore(databaseFile, { requireExisting: true });
  try {
    const file = await open(credentialFile, "wx", 0o600);
    let issued: HostTokenMetadata | undefined;
    try {
      try {
        ensureWindowsPrivateAcl(credentialFile, "file");
        const result = store.issue(label, undefined, "local_cli");
        issued = result.metadata;
        await file.writeFile(`${result.token}\n`, "utf8");
        await file.sync();
      } finally {
        await file.close();
      }
      return issued;
    } catch (error) {
      try {
        if (issued !== undefined && !store.revoke(issued.tokenId)) {
          throw new Error("Enrollment credential cleanup could not be verified");
        }
      } finally {
        await unlink(credentialFile);
      }
      throw error;
    }
  } finally {
    store.close();
  }
}
