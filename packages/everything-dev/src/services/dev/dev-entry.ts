import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export interface DirectSpawn {
  readonly command: string;
  readonly args: string[];
}

const BIN_WALK_DEPTH = 5;

const readPackageJson = (localPath: string): { scripts?: Record<string, string> } | null => {
  try {
    const raw = readFileSync(path.join(localPath, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { scripts?: Record<string, string> };
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
};

const hasShellSemantics = (token: string): boolean =>
  /[|&;<>`*?$"'\\]/.test(token) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);

const tokenizeScript = (script: string): string[] | null => {
  const tokens = script.trim().split(/\s+/);
  if (tokens[0] === "" || tokens.some(hasShellSemantics)) return null;
  return tokens;
};

export const binDirsFor = (localPath: string): string[] => {
  const dirs: string[] = [];
  let dir = path.resolve(localPath);
  for (let depth = 0; depth <= BIN_WALK_DEPTH; depth += 1) {
    const binDir = path.join(dir, "node_modules", ".bin");
    if (existsSync(binDir)) dirs.push(binDir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dirs;
};

const binCandidates = (localPath: string, bin: string): string[] =>
  binDirsFor(localPath)
    .map((dir) => path.join(dir, bin))
    .filter((entry) => existsSync(entry));

const headSpawn = (localPath: string, head: string, rest: string[]): DirectSpawn | null => {
  if (head === "node") return { command: process.execPath, args: rest };
  if (head.includes("/")) {
    const target = path.resolve(localPath, head);
    return existsSync(target) ? { command: target, args: rest } : null;
  }
  const bin = binCandidates(localPath, head)[0];
  return bin ? { command: bin, args: rest } : null;
};

const scriptSpawn = (localPath: string, scriptName: string): DirectSpawn | null => {
  const script = readPackageJson(localPath)?.scripts?.[scriptName];
  if (typeof script !== "string") return null;
  const tokens = tokenizeScript(script);
  if (!tokens) return null;
  return headSpawn(localPath, tokens[0], tokens.slice(1));
};

export const resolveDirectSpawn = (
  localPath: string,
  command: string,
  args: readonly string[],
): DirectSpawn | null => {
  if (command !== "pnpm") return null;
  if (args.length === 2 && args[0] === "run" && typeof args[1] === "string") {
    return scriptSpawn(localPath, args[1]);
  }
  if (args.length >= 2 && args[0] === "exec" && typeof args[1] === "string") {
    const bin = binCandidates(localPath, args[1])[0];
    return bin ? { command: bin, args: [...args.slice(2)] } : null;
  }
  return null;
};
