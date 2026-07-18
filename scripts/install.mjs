import { cpSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

const PLUGIN = "siyuan-finder-plugin";
const root = resolve(import.meta.dirname, "..");
const dataCandidates = [resolve(homedir(), "siyuan/data"), resolve(homedir(), "SiYuan/data")];
const dataDir = process.env.SIYUAN_DATA_DIR || dataCandidates.find(existsSync) || dataCandidates[0];
const backupRoot = resolve(homedir(), `AI-Space/.tmp/${PLUGIN}/install-backups`);
const target = resolve(dataDir, `plugins/${PLUGIN}`);

mkdirSync(backupRoot, { recursive: true });
mkdirSync(resolve(target, ".."), { recursive: true });

if (existsSync(target)) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  renameSync(target, resolve(backupRoot, `${PLUGIN}-${stamp}`));
}

cpSync(resolve(root, "dist"), target, { recursive: true });
console.log(`已安装 ${PLUGIN} 到 ${target}`);
