import { createFileRoute } from "@tanstack/react-router";
import { FleetSection } from "@/components/deploys/fleet";

export const Route = createFileRoute("/_authenticated/_dashboard/deploys/fleet")({
  component: FleetPage,
});

function FleetPage() {
  return <FleetSection />;
}
