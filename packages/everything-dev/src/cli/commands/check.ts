import type { CheckResult } from "../../contract";
import { colors, icons } from "../../utils/theme";
import type { CommandContext, ResultRenderer } from "./context";

export const checkRenderers: Record<string, ResultRenderer> = {
  check: async (raw, ctx: CommandContext) => {
    const result = raw as CheckResult;
    if ((ctx.input as { json?: boolean }).json === true) {
      console.log(JSON.stringify(result));
      process.exit(result.status === "ok" ? 0 : 1);
      return;
    }
    console.log();
    if (result.status === "error") {
      console.error(colors.error(`${icons.err} ${result.error ?? "bos check failed"}`));
      process.exit(1);
    }
    for (const gate of result.gates) {
      const mark = gate.status === "ok" ? colors.green(icons.ok) : colors.error(icons.err);
      console.log(`  ${mark} ${gate.gate.padEnd(12)} ${colors.dim(gate.status)}`);
      for (const line of gate.detail ?? []) {
        console.log(`      ${colors.yellow(line)}`);
      }
    }
    const red = result.gates.filter((gate) => gate.status !== "ok").length;
    if (result.status === "red") {
      console.error(colors.error(`${icons.err} check.red ${red} gate${red === 1 ? "" : "s"} red`));
      process.exit(1);
    }
    console.log(`${colors.green(icons.ok)} check.ok ${result.gates.length} gates green`);
    console.log();
  },
};
