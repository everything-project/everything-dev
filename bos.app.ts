import { API, App, Plugin, UI } from "everything-dev/descriptor";

/**
 * The everything.dev runtime — the framework's own app.
 * Authored fields only — production URLs and integrity are pipeline state.
 * Workspace secret lists are declared by the deploying runtime (the child
 * overrides own its secret surface); the base declares composition.
 */
export default App({
  name: "everything.dev",
  account: "dev.everything.near",
  domain: "everything.dev",
  title: "everything.dev",
  description:
    "Compose apps from micro-service plugins with their own UI and API. Extend the platform without forking, and publish signed, verifiable runtime config.",
  staging: { domain: "dev.everything.dev" },
  repository: "https://github.com/everything-project/everything-dev",
  ci: { railway: { service: "app" } },
  cdn: { origin: "https://cdn.everything.dev", upload: "https://upload.everything.dev" },
  host: { path: "host" },
  ui: UI({ path: "ui" }),
  api: API({
    path: "api",
    variables: {
      gatewayDomains: "everything.dev,dev.everything.dev",
      hosting: { reconciler: { substrate: "fly" } },
    },
    secrets: ["API_DATABASE_URL", "BETTER_AUTH_SECRET"],
  }),
  auth: Plugin("auth").path("plugins/auth", {
    name: "@everything-dev/auth-plugin",
    ui: { name: "auth-ui", path: "plugins/auth/ui" },
    secrets: [
      "AUTH_DATABASE_URL",
      "BETTER_AUTH_SECRET",
      "BETTER_AUTH_RATE_LIMIT_DISABLED",
      "GITHUB_CLIENT_SECRET",
      "GOOGLE_CLIENT_SECRET",
      "FASTNEAR_API_KEY",
      "TWILIO_ACCOUNT_SID",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_PHONE_NUMBER",
      "RESEND_API_KEY",
      "AUTH_BOOTSTRAP_ADMIN_API_KEY",
    ],
    variables: {
      organizationMembershipLimit: 1000,
      deviceLink: { clientId: "everything-dev-web" },
      passkey: { rpID: "everything.dev", rpName: "everything.dev" },
      socialProviders: { github: {}, google: {} },
      referral: { maskReferredUserEmail: true },
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      siwn: {
        recipients: {
          mainnet: "dev.everything.near",
          testnet: "dev.everything.testnet",
        },
        rpcUrl: "https://rpc.mainnet.near.org",
        readRpcUrl: "https://free.rpc.fastnear.com",
        permissions: {
          areas: ["node-operations", "finance", "things", "stake", "events"],
          statements: {
            organization: ["update", "delete"],
            member: ["create", "update", "delete"],
            invitation: ["create", "cancel"],
            team: ["create", "update", "delete"],
            ac: ["create", "read", "update", "delete"],
            apiKey: ["create", "read", "update", "delete"],
            email: ["read"],
          },
          roles: {
            owner: {
              organization: ["update", "delete"],
              member: ["create", "update", "delete"],
              invitation: ["create", "cancel"],
              team: ["create", "update", "delete"],
              ac: ["create", "read", "update", "delete"],
              apiKey: ["create", "read", "update", "delete"],
              email: ["read"],
            },
            admin: {
              organization: ["update"],
              member: ["create", "update", "delete"],
              invitation: ["create", "cancel"],
              team: ["create", "update", "delete"],
              ac: ["create", "read", "update", "delete"],
              apiKey: ["create", "read", "update", "delete"],
              email: ["read"],
            },
            member: {
              organization: [],
              member: [],
              invitation: [],
              team: [],
              ac: ["read"],
              apiKey: ["read"],
              email: [],
            },
          },
        },
        relayer: {
          mainnet: {
            whitelistedContracts: ["dev.everything.near"],
            maxGasPerTransaction: "300000000000000",
            maxDepositPerTransaction: "0",
          },
          testnet: {
            whitelistedContracts: ["dev.everything.testnet"],
            maxGasPerTransaction: "300000000000000",
            maxDepositPerTransaction: "0",
          },
        },
      },
    },
  }),
  plugins: {
    registry: Plugin("registry").path("plugins/registry", {
      variables: { registryNamespace: "dev.everything.near" },
      requires: ["auth"],
      ui: { name: "registry-ui", path: "plugins/registry/ui" },
    }),
    template: Plugin("template").path("plugins/_template", {
      name: "@every-plugin/template",
      secrets: ["TEMPLATE_DATABASE_URL"],
    }),
    proposals: Plugin("proposals").path("plugins/proposals", {
      secrets: ["PROPOSALS_DATABASE_URL"],
    }),
    votes: Plugin("votes").path("plugins/votes", {
      secrets: ["VOTES_DATABASE_URL"],
    }),
    ai: Plugin("ai").path("plugins/ai", {
      name: "@everything-dev/ai-plugin",
      variables: {
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
      },
      secrets: ["AI_API_KEY"],
      ui: { name: "ai-ui", path: "plugins/ai/ui" },
    }),
    docs: Plugin("docs").path("plugins/docs", {
      name: "@everything-dev/docs-plugin",
      ui: { name: "docs-ui", path: "plugins/docs/ui" },
    }),
    "agent-connect": Plugin("agent-connect").path("plugins/agent-connect", {
      name: "@everything-dev/agent-connect-plugin",
      variables: {
        apiBaseUrl: "https://api.agentsonintents.com",
      },
      secrets: [
        "NEAR_INTENTS_AGENT_API_KEY",
        "AGENT_CONNECT_ENCRYPTION_KEY",
        "AGENT_CONNECT_DATABASE_URL",
      ],
    }),
    "composition-map": Plugin("composition-map").path("plugins/composition-map", {
      name: "@everything-dev/composition-map-plugin",
      ui: { name: "composition-map-ui", path: "plugins/composition-map/ui" },
    }),
  },
});
