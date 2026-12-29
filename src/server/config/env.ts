import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expandHomeDir } from "./repos-dir.js";

export const DEFAULT_DB_PATH = "./data/vesper.db";

export function resolveUserConfigDir(): string {
  const xdgConfigHome = process.env.XDG_CONFIG_HOME?.trim();
  if (xdgConfigHome) {
    return path.join(expandHomeDir(xdgConfigHome), "vesper");
  }
  return path.join(os.homedir(), ".config", "vesper");
}

export function resolveUserDataDir(): string {
  const xdgDataHome = process.env.XDG_DATA_HOME?.trim();
  if (xdgDataHome) {
    return path.join(expandHomeDir(xdgDataHome), "vesper");
  }
  return path.join(os.homedir(), ".local", "share", "vesper");
}

/**
 * Resolves the SQLite database path, expanding leading `~/` and preserving `:memory:`.
 */
export function resolveDbPath(explicitPath?: string): string {
  const candidate = explicitPath?.trim() || process.env.VESPER_DB_PATH?.trim() || DEFAULT_DB_PATH;
  if (candidate === ":memory:") {
    return ":memory:";
  }
  return path.resolve(expandHomeDir(candidate));
}

export interface LoadVesperEnvOptions {
  cwd?: string;
  userConfigDir?: string;
}

/**
 * Loads env files in precedence order (existing process.env always wins):
 * 1. VESPER_ENV_FILE (if set)
 * 2. <cwd>/.env
 * 3. <XDG_CONFIG_HOME|~/.config>/vesper/env
 */
export function loadVesperEnv(options: LoadVesperEnvOptions = {}): string[] {
  if (typeof process.loadEnvFile !== "function") {
    return [];
  }

  const cwd = options.cwd ?? process.cwd();
  const userConfigDir = options.userConfigDir ?? resolveUserConfigDir();
  const candidates: string[] = [];

  const explicitEnvFile = process.env.VESPER_ENV_FILE?.trim();
  if (explicitEnvFile) {
    candidates.push(path.resolve(expandHomeDir(explicitEnvFile)));
  }
  candidates.push(path.resolve(cwd, ".env"));
  candidates.push(path.resolve(userConfigDir, "env"));

  const seen = new Set<string>();
  const loaded: string[] = [];
  for (const filePath of candidates) {
    if (seen.has(filePath)) continue;
    seen.add(filePath);
    if (!fs.existsSync(filePath)) continue;
    try {
      process.loadEnvFile(filePath);
      loaded.push(filePath);
    } catch {
      // Ignore unreadable env file and continue with remaining sources.
    }
  }
  return loaded;
}
