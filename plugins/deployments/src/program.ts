import { run } from "every-plugin/program";
import unit from "./index";

void run(
  unit,
  {
    pluginId: "deployments",
    variables: {
      substrate: process.env.SUBSTRATE === "fly" ? "fly" : "docker",
      region: process.env.FLY_REGION,
      data: "pglite" as const,
      neonOrgId: process.env.NEON_ORG_ID,
    },
    secrets: {},
  },
  { port: Number(process.env.UNIT_PORT ?? 4620) },
);
