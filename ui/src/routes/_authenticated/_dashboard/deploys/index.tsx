import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/_dashboard/deploys/")({
  beforeLoad: () => {
    throw redirect({
      to: "/deploys/stages",
      search: (prev) => ({ account: prev.account, gateway: prev.gateway }),
      replace: true,
    });
  },
});
