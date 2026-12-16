import { oc } from "@orpc/contract";

export const deploymentsContract = oc.router({});

export type ContractType = typeof deploymentsContract;
