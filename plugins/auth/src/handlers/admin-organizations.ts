import type { Implementer } from "@orpc/server";
import { createAuthMiddleware } from "everything-dev/api";
import type { ContractType } from "../contract";
import type {
  AuthHandlerAuthedContext,
  AuthHandlerContext,
  RequireAuthMiddleware,
} from "../middleware";
import { AdminOrganizationsService } from "../services/admin-organizations";

export function createAdminOrganizationHandlers(
  builder: Implementer<ContractType, AuthHandlerContext>,
  requireAuth: RequireAuthMiddleware,
) {
  const { requireAdmin } = createAuthMiddleware<AuthHandlerAuthedContext>(builder);
  return {
    adminListOrganizations: builder.adminListOrganizations
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.listOrganizations(input);
      }),

    adminGetOrganizationFull: builder.adminGetOrganizationFull
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.getOrganizationFull(input.organizationId);
      }),

    adminCreateOrganizationForUser: builder.adminCreateOrganizationForUser
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.createOrganizationForUser(input);
      }),

    adminUpdateOrganization: builder.adminUpdateOrganization
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.updateOrganization(input);
      }),

    adminDeleteOrganization: builder.adminDeleteOrganization
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.deleteOrganization(input.organizationId);
      }),

    adminAddMember: builder.adminAddMember
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.addMember(input);
      }),

    adminRemoveMember: builder.adminRemoveMember
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.removeMember(input);
      }),

    adminUpdateMemberRole: builder.adminUpdateMemberRole
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.updateMemberRole(input);
      }),

    adminCreateTeam: builder.adminCreateTeam
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.createTeam(input);
      }),

    adminUpdateTeam: builder.adminUpdateTeam
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.updateTeam(input);
      }),

    adminDeleteTeam: builder.adminDeleteTeam
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.deleteTeam(input.teamId);
      }),

    adminListTeamMembers: builder.adminListTeamMembers
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.listTeamMembers(input.teamId);
      }),

    adminAddTeamMember: builder.adminAddTeamMember
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.addTeamMember(input);
      }),

    adminRemoveTeamMember: builder.adminRemoveTeamMember
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const admin = yield* AdminOrganizationsService;
        return yield* admin.removeTeamMember(input);
      }),
  };
}
