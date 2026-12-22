import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type ModulePackageStatus =
  | { readonly status: "emitted"; readonly contractHash: string; readonly dir: string }
  | { readonly status: "skipped"; readonly reason: string };

const MODULE_DIR = path.join("dist", "module");
const CONTRACT_ENTRY = path.join("src", "contract.ts");

const pascalOf = (pluginId: string): string =>
  pluginId
    .split(/[-_]/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

const pluginIdOf = (cwd: string): string => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf-8")) as {
      name?: string;
    };
    const name = pkg.name ?? "";
    const unscoped = name.includes("/") ? name.split("/")[1]! : name;
    return unscoped.replace(/-plugin$/, "") || "module";
  } catch {
    return "module";
  }
};

const loaderSource = (contractUrl: string): string => `
import { contractJsonOf } from "every-plugin/contract-json";
const module = await import(${JSON.stringify(contractUrl)});
const contract = module.contract ?? module.default;
if (!contract) throw new Error("src/contract.ts exports no contract (expected named 'contract' or default)");
const { json, hash } = contractJsonOf(contract);
const errorCodes = {};
const visit = (router, prefix) => {
  for (const [key, value] of Object.entries(router)) {
    const next = [...prefix, key];
    if (value !== null && typeof value === "object" && "~orpc" in value) {
      errorCodes[next.join(".")] = Object.keys(value["~orpc"].errorMap ?? {});
    } else if (value !== null && typeof value === "object") {
      visit(value, next);
    }
  }
};
visit(contract, []);
process.stdout.write(JSON.stringify({ contractJson: json, contractHash: hash, errorCodes }));
`;

const loadContractJson = async (
  cwd: string,
): Promise<{
  contractJson: string;
  contractHash: string;
  errorCodes: Record<string, string[]>;
}> => {
  const contractUrl = `file://${path.join(cwd, CONTRACT_ENTRY)}`;
  const loaderFile = path.join(cwd, "dist", "module", "loader.mjs");
  fs.mkdirSync(path.dirname(loaderFile), { recursive: true });
  fs.writeFileSync(loaderFile, loaderSource(contractUrl));

  const run = async (node: string): Promise<string> => {
    const { NODE_OPTIONS: _isolated, ...cleanEnv } = process.env;
    const { stdout } = await execFileAsync(node, [loaderFile], {
      cwd,
      env: cleanEnv,
    });
    const line = stdout.split("\n").find((candidate) => candidate.startsWith("{"));
    if (!line) throw new Error("the contract loader printed no JSON");
    return line;
  };

  let stdout: string;
  try {
    stdout = await run(process.execPath);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") {
      stdout = await run("node");
    } else {
      throw error;
    }
  }
  return JSON.parse(stdout);
};

const indexDtsOf = (options: {
  pluginId: string;
  contractHash: string;
  procedures: Record<string, string[]>;
}): string => {
  const pascal = pascalOf(options.pluginId);
  const errorLines = Object.entries(options.procedures)
    .flatMap(([procedure, codes]) =>
      codes.map(
        (code) =>
          `    | { readonly _tag: "${code}"; readonly procedure: "${procedure}"; readonly message?: string }`,
      ),
    )
    .join("\n");
  return `import type { Effect } from "effect";
import type { ModuleTag } from "every-plugin/standalone";
import type { ContractRouterClient } from "@orpc/contract";
import type { ContractType } from "../types/contract.d.ts";

type Client = ContractRouterClient<typeof ContractType>;

export type ${pascal}ProcedureError =
${errorLines.length > 0 ? errorLines : "    | { readonly _tag: string; readonly message?: string }"};

type LiftMethod<T> = T extends (...args: infer A) => Promise<infer R>
  ? (...args: A) => Effect.Effect<Awaited<R>, ${pascal}ProcedureError>
  : never;

export type ${pascal}Service = {
  readonly [K in keyof Client]: LiftMethod<Client[K]>;
};

export declare const contractHash: "${options.contractHash}";
export declare const tagId: string;
export declare const ${pascal}Tag: ModuleTag<${pascal}Service>;
`;
};

export async function emitModulePackage(cwd: string = process.cwd()): Promise<ModulePackageStatus> {
  const entry = path.join(cwd, CONTRACT_ENTRY);
  if (!fs.existsSync(entry)) {
    return { status: "skipped", reason: "no src/contract.ts — not a backend module workspace" };
  }

  let loaded: Awaited<ReturnType<typeof loadContractJson>>;
  try {
    loaded = await loadContractJson(cwd);
  } catch (error) {
    const detail =
      (error as { stderr?: string; message?: string }).stderr ??
      (error as { message?: string }).message ??
      String(error);
    return { status: "skipped", reason: `contract load failed — ${detail}` };
  }

  const pluginId = pluginIdOf(cwd);
  const dir = path.join(cwd, MODULE_DIR);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "contract.json"), loaded.contractJson);
  fs.writeFileSync(
    path.join(dir, "index.d.ts"),
    indexDtsOf({
      pluginId,
      contractHash: loaded.contractHash,
      procedures: loaded.errorCodes,
    }),
  );

  return { status: "emitted", contractHash: loaded.contractHash, dir: MODULE_DIR };
}
