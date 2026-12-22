import { describe, expect, it } from "vitest";
import {
  accountBindingNote,
  classifyDelegateLeg,
  type DelegateLegShape,
} from "../../src/handlers/keys";

const SITE = "https://everything.dev";

const RELAYER_FACTS = {
  accountId: "abc1234567890abc.near",
  mode: "ephemeral",
  balance: "20000000000000000000000",
  network: "mainnet",
} as const;

function leg(overrides: Partial<DelegateLegShape> = {}): DelegateLegShape {
  return {
    pendingKeyPair: { publicKey: "pk", privateKey: "sk" },
    approvalAccountId: "dev.everything.near",
    outcome: undefined,
    account: "dev.everything.near",
    network: "mainnet",
    contract: "dev.everything.near",
    startedMs: 0,
    siteUrl: SITE,
    ...overrides,
  };
}

describe("classifyDelegateLeg — the approval's delegate-key leg (#1736, #1841)", () => {
  it("stores the minted key when the approval added it (no outcome reported)", () => {
    const result = classifyDelegateLeg(leg());
    expect(result.delegateKey).toEqual({
      publicKey: "pk",
      privateKey: "sk",
      accountId: "dev.everything.near",
      network: "mainnet",
      contract: "dev.everything.near",
      mintedAt: new Date(0).toISOString(),
    });
    expect(result.delegateNote).toBeNull();
    expect(result.delegateRemediation).toBeNull();
  });

  it("returns nothing when no delegate leg was offered (fresh child, custody, reused key)", () => {
    const result = classifyDelegateLeg(leg({ pendingKeyPair: null }));
    expect(result.delegateKey).toBeNull();
    expect(result.delegateNote).toBeNull();
    expect(result.delegateRemediation).toBeNull();
  });

  it("a reported same-account failure takes the remediation branch with relayer facts", () => {
    const result = classifyDelegateLeg(
      leg({
        outcome: { status: "failed", reason: "relayer underfunded", relayer: RELAYER_FACTS },
      }),
    );
    expect(result.delegateKey).toBeNull();
    expect(result.delegateNote).toContain("relayer underfunded");
    expect(result.delegateRemediation?.[0]).toContain("Reason: relayer underfunded");
    expect(result.delegateRemediation?.some((step) => step.includes("abc1234567890abc.near"))).toBe(
      true,
    );
  });

  it("a reported failure without relayer facts names the authored-config surface (#1838)", () => {
    const result = classifyDelegateLeg(
      leg({ outcome: { status: "failed", detail: "the wallet rejected the key" } }),
    );
    expect(result.delegateRemediation?.[1]).toContain("siwn.relayer");
  });

  it("a skipped leg (signed in as a different account) stays a non-failing note", () => {
    const result = classifyDelegateLeg(
      leg({ approvalAccountId: "other.near", outcome: { status: "skipped" } }),
    );
    expect(result.delegateKey).toBeNull();
    expect(result.delegateRemediation).toBeNull();
    expect(result.delegateNote).toContain("signed in as other.near");
    expect(result.delegateNote).toContain("dev.everything.near");
  });

  it("a skipped leg (no wallet connected) names the missing wallet", () => {
    const result = classifyDelegateLeg(
      leg({ approvalAccountId: null, outcome: { status: "skipped" } }),
    );
    expect(result.delegateNote).toContain("no NEAR wallet was connected");
    expect(result.delegateRemediation).toBeNull();
  });
});

describe("accountBindingNote — the bind leg says which way it went (#1841)", () => {
  const base = {
    account: "",
    hasConfig: true,
    approvalAccountId: "dev.everything.near",
    boundAccount: null,
    bindError: null,
    delegateLegOffered: false,
  };

  it("says nothing when the account was already configured", () => {
    expect(accountBindingNote({ ...base, account: "dev.everything.near" })).toBeNull();
  });

  it("says nothing when the approval carried no NEAR account", () => {
    expect(accountBindingNote({ ...base, approvalAccountId: null })).toBeNull();
  });

  it("a failed bind surfaces the error instead of vanishing", () => {
    const note = accountBindingNote({ ...base, bindError: "read-only filesystem" });
    expect(note).toContain("Account binding failed: read-only filesystem");
    expect(note).toContain("Set account in bos.app.ts");
  });

  it("a login from a directory with no authored config says the account was not bound", () => {
    const note = accountBindingNote({ ...base, hasConfig: false });
    expect(note).toContain("no authored config resolved in this directory");
    expect(note).toContain("Run bos login from the project root");
  });

  it("a fresh child's bound account says the delegate leg needs a re-run", () => {
    const note = accountBindingNote({
      ...base,
      boundAccount: "dev.everything.near",
      delegateLegOffered: false,
    });
    expect(note).toContain("the account was bound during this login");
    expect(note).toContain("re-run bos login");
  });
});
