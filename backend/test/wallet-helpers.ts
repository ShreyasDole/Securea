// Wallet tests run on a private copy of the dataset (so the real backend/data is never touched) with the held-away data generated into it.
// test/bootstrap.ts has already loaded src/config.ts by the time a test file runs, so the data folder is switched by setting
// config.dataDir itself (loadAll and the document seeder read it when they run), not through the environment.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export async function prepareWalletDataDir(): Promise<string> {
  const src = path.resolve(import.meta.dirname, "..", "data");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "securea-walletdata-"));
  fs.cpSync(src, dir, { recursive: true });
  process.env.SECUREA_DATA_DIR = dir;
  const { config } = await import("../src/config.js");
  config.dataDir = dir;
  return dir;
}

export const removeDir = (dir: string) => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* a temp directory: the OS clears it */
  }
};
