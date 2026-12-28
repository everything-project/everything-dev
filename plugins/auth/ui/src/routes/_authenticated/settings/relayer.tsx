import { createFileRoute } from "@tanstack/react-router";
import { RelayerTab } from "./-relayer-tab";

export const Route = createFileRoute("/_authenticated/settings/relayer")({
  head: () => ({
    meta: [
      { title: "Relayer · Settings" },
      {
        name: "description",
        content: "Gasless relay health: the relayer account and its balance.",
      },
    ],
  }),
  component: RelayerSettings,
});

function RelayerSettings() {
  return <RelayerTab />;
}
