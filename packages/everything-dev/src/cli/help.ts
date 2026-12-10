import type { CommandDescriptor } from "./catalog";
import { advancedCatalog, commandCatalog, frontDoorCatalog, frontDoorOrder } from "./catalog";
import { flagHelpLines } from "./flags";

/** One line per front-door command — the loop, aligned. */
function frontDoorLines(): string[] {
  const names = frontDoorCatalog.map((command) => command.commandPath.join(" "));
  const width = Math.max(...names.map((name) => name.length));
  return frontDoorCatalog.map((command, index) => {
    const name = `  bos ${names[index]}`.padEnd(width + 7);
    const longRunning = command.meta.longRunning ? " (long running)" : "";
    return `${name}${command.meta.frontDoor ?? command.summary}${longRunning}`;
  });
}

export function printHelp() {
  process.stdout.write(`everything.dev — five commands run the loop\n\n`);
  for (const line of frontDoorLines()) process.stdout.write(`${line}\n`);

  process.stdout.write(`\nAdvanced — every other command (bos <command> --help for flags):\n\n`);
  for (const command of advancedCatalog) {
    process.stdout.write(`  bos ${command.commandPath.join(" ")}`);
    process.stdout.write(command.meta.longRunning ? " (long running)" : "");
    process.stdout.write(`\n    ${command.summary}\n`);
  }

  process.stdout.write(
    `\n${commandCatalog.length} commands; 'everything-dev' and 'bos' are the same CLI.\n`,
  );
}

/** Per-command help — flags derive from the contract schemas (the one flag
 * source), command text from the contract's command meta. */
export function printCommandHelp(descriptor: CommandDescriptor) {
  process.stdout.write(`bos ${descriptor.commandPath.join(" ")}\n`);
  process.stdout.write(`  ${descriptor.summary}\n`);
  if (descriptor.meta.longRunning) process.stdout.write("  (long running)\n");
  if (frontDoorOrder.includes(descriptor.key as (typeof frontDoorOrder)[number])) {
    process.stdout.write(
      "  one of the five loop commands: init → plugin add → dev → check → deploy\n",
    );
  }
  const flags = flagHelpLines(descriptor);
  if (flags.length > 0) {
    process.stdout.write(`\nflags:\n`);
    for (const line of flags) process.stdout.write(`${line}\n`);
  }
  process.stdout.write(`\n'everything-dev' and 'bos' are the same CLI.\n`);
}
