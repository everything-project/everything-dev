const kebabFlag = (name: string): string =>
  `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

export interface RemixInitOptions {
  extendsRef: string;
  account?: string;
  domain?: string;
  directory?: string;
  level?: "simple" | "advanced";
  plugins?: string[];
  compose?: string[];
  overrides?: string[];
  noInstall?: boolean;
}

export function buildRemixInitCommand(opts: RemixInitOptions): string {
  const parts = ["bos", "init"];
  if (opts.domain) parts.push(opts.domain);
  parts.push(kebabFlag("extends"), opts.extendsRef);
  if (opts.account) parts.push(kebabFlag("account"), opts.account);
  if (opts.directory) parts.push(kebabFlag("directory"), opts.directory);
  if (opts.level) parts.push(kebabFlag("level"), opts.level);
  for (const plugin of opts.plugins ?? []) parts.push(kebabFlag("plugins"), plugin);
  for (const compose of opts.compose ?? []) parts.push(kebabFlag("compose"), compose);
  for (const override of opts.overrides ?? []) parts.push(kebabFlag("overrides"), override);
  parts.push(kebabFlag("noInteractive"));
  if (opts.noInstall) parts.push(kebabFlag("noInstall"));
  return parts.join(" ");
}

export interface RemixImportOptions {
  workspace: string;
  from?: string;
  dryRun?: boolean;
  yes?: boolean;
  noInstall?: boolean;
}

export function buildRemixImportCommand(opts: RemixImportOptions): string {
  const parts = ["bos", "import", opts.workspace];
  if (opts.from) parts.push(kebabFlag("from"), opts.from);
  if (opts.yes) parts.push(kebabFlag("yes"));
  if (opts.dryRun) parts.push(kebabFlag("dryRun"));
  if (opts.noInstall) parts.push(kebabFlag("noInstall"));
  return parts.join(" ");
}

export interface RemixDescriptorPlugin {
  key: string;
  sourceRef: string;
}

export interface RemixDescriptorOptions {
  extendsRef: string;
  account: string;
  domain: string;
  title?: string;
  level?: "simple" | "advanced";
  plugins?: RemixDescriptorPlugin[];
}

export function buildRemixAppDescriptor(opts: RemixDescriptorOptions): string {
  const body: string[] = [
    `  extends: "${opts.extendsRef}",`,
    `  account: "${opts.account}",`,
    `  domain: "${opts.domain}",`,
  ];
  if (opts.title) body.push(`  title: "${opts.title}",`);
  if (opts.level) body.push(`  starter: "${opts.level}",`);
  if (opts.plugins && opts.plugins.length > 0) {
    const entries = opts.plugins
      .map((plugin) => `    ${plugin.key}: { extends: "${plugin.sourceRef}" },`)
      .join("\n");
    body.push(`  plugins: {\n${entries}\n  },`);
  }
  return `import { App } from "everything-dev/descriptor";

export default App({
${body.join("\n")},
});
`;
}
