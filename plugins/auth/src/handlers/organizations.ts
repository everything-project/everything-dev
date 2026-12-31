import type { Implementer } from "@orpc/server";
import { createAuthMiddleware } from "everything-dev/api";
import type { ContractType } from "../contract";
import type {
  AuthHandlerAuthedContext,
  AuthHandlerContext,
  RequireAuthMiddleware,
} from "../middleware";
import { RateLimiterTag } from "../service-types";
import { OrganizationsService } from "../services/organizations";
import { createHeaders } from "../utils";

export function createOrganizationHandlers(
  builder: Implementer<ContractType, AuthHandlerContext>,
  requireAuth: RequireAuthMiddleware,
) {
  const { requireAdmin } = createAuthMiddleware<AuthHandlerAuthedContext>(builder);
  return {
    listOrganizations: builder.listOrganizations.use(requireAuth).effect(function* ({ context }) {
      const organizations = yield* OrganizationsService;
      return yield* organizations.listOrganizations(
        createHeaders(context.reqHeaders),
        context.userId,
      );
    }),

    getPublicOrganization: builder.getPublicOrganization.effect(function* ({ input }) {
      const organizations = yield* OrganizationsService;
      return yield* organizations.getPublicOrganization(input);
    }),

    getFullOrganization: builder.getFullOrganization.use(requireAuth).effect(function* ({
      input,
      context,
    }) {
      const organizations = yield* OrganizationsService;
      return yield* organizations.getFullOrganization(
        {
          headers: createHeaders(context.reqHeaders),
          reqHeaders: context.reqHeaders,
          user: context.user,
        },
        input,
      );
    }),

    getOrganizationForAdmin: builder.getOrganizationForAdmin
      .use(requireAuth)
      .use(requireAdmin)
      .effect(function* ({ input }) {
        const organizations = yield* OrganizationsService;
        return yield* organizations.getOrganizationById(input.organizationId);
      }),

    getOrganization: builder.getOrganization.use(requireAuth).effect(function* ({
      input,
      context,
    }) {
      const organizations = yield* OrganizationsService;
      return yield* organizations.getOrganization(createHeaders(context.reqHeaders), {
        organizationId: input?.organizationId,
        organizationSlug: input?.organizationSlug,
      });
    }),

    createOrganization: builder.createOrganization.use(requireAuth).effect(function* ({
      input,
      context,
    }) {
      const limiter = yield* RateLimiterTag;
      yield* limiter.enforce("createOrganization", context.userId);
      const organizations = yield* OrganizationsService;
      return yield* organizations.createOrganization(createHeaders(context.reqHeaders), input);
    }),

    setActiveOrganization: builder.setActiveOrganization.use(requireAuth).effect(function* ({
      input,
      context,
    }) {
      const organizations = yield* OrganizationsService;
      yield* organizations.setActiveOrganization(
        createHeaders(context.reqHeaders),
        input.organizationId,
      );
      return { success: true };
    }),

    updateOrganization: builder.updateOrganization.use(requireAuth).effect(function* ({
      input,
      context,
    }) {
      const organizations = yield* OrganizationsService;
      return yield* organizations.updateOrganization(createHeaders(context.reqHeaders), input);
    }),

    leaveOrganization: builder.leaveOrganization.use(requireAuth).effect(function* ({
      input,
      context,
    }) {
      const organizations = yield* OrganizationsService;
      yield* organizations.leaveOrganization(
        createHeaders(context.reqHeaders),
        input.organizationId,
      );
      return { success: true };
    }),

    deleteOrganization: builder.deleteOrganization.use(requireAuth).effect(function* ({
      input,
      context,
    }) {
      const organizations = yield* OrganizationsService;
      yield* organizations.deleteOrganization(
        createHeaders(context.reqHeaders),
        input.organizationId,
      );
      return { success: true };
    }),

    checkSlug: builder.checkSlug.effect(function* ({ input }) {
      const organizations = yield* OrganizationsService;
      return yield* organizations.checkSlug(input.slug);
    }),

    hasPermission: builder.hasPermission.use(requireAuth).effect(function* ({ input, context }) {
      const organizations = yield* OrganizationsService;
      return yield* organizations.hasPermission(createHeaders(context.reqHeaders), input);
    }),

    linkDao: builder.linkDao.use(requireAuth).effect(function* ({ input, context }) {
      const organizations = yield* OrganizationsService;
      yield* organizations.linkDao(createHeaders(context.reqHeaders), input);
      return { success: true };
    }),

    unlinkDao: builder.unlinkDao.use(requireAuth).effect(function* ({ input, context }) {
      const organizations = yield* OrganizationsService;
      yield* organizations.unlinkDao(createHeaders(context.reqHeaders), input);
      return { success: true };
    }),

    getDao: builder.getDao.use(requireAuth).effect(function* ({ input, context }) {
      const organizations = yield* OrganizationsService;
      return yield* organizations.getDao(createHeaders(context.reqHeaders), input.organizationId);
    }),
  };
}
