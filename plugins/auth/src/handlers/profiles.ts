import type { Implementer } from "@orpc/server";
import type { ContractType } from "../contract";
import type { AuthHandlerContext } from "../middleware";
import { ProfileService } from "../services/profiles";

export function createProfileHandlers(builder: Implementer<ContractType, AuthHandlerContext>) {
  return {
    getPublicProfile: builder.getPublicProfile.effect(function* ({ input }) {
      const profiles = yield* ProfileService;
      return yield* profiles.getPublicProfile(input.accountId);
    }),
  };
}
