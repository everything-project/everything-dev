import process from "node:process";
import { MISSING_CONFIG_MESSAGE } from "../../config";
import { printConfigView } from "../render/config";
import type { ResultRenderer } from "./context";

export const configRenderers: Record<string, ResultRenderer> = {
  config: async (result, _ctx) => {
    if (!result.config) {
      console.error(MISSING_CONFIG_MESSAGE);
      process.exit(1);
    }

    printConfigView(result.config);
    process.stdout.write(`${JSON.stringify(result.config, null, 2)}\n`);
    return;
  },
};
