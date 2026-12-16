# Common mistakes

Loaded from [SKILL.md](../SKILL.md) when this comes up.

### HIGH Not setting parentHasFullAccess when parent needs recovery

Without `parentHasFullAccess: true`, the parent has no access to the subaccount. If the user loses their key, the subaccount is unrecoverable.

```typescript
// Wrong: no parent access
siwn({
  subAccount: { parentAccount: "myapp.near" },
});

// Correct: parent retains ownership
siwn({
  subAccount: {
    parentAccount: "myapp.near",
    parentHasFullAccess: true,
  },
});
```

### HIGH Missing secrets.parentKey when parent differs from relayer

The creation transaction must be signed by the parent account. If the parent account is different from the relayer, provide the parent key via `secrets`:

```typescript
// Wrong: relayer can't sign as parent
siwn({
  relayer: { accountId: "relayer.near", privateKey: "..." },
  subAccount: { parentAccount: "user.parent.near" },
});

// Correct: provide parent key
siwn({
  relayer: { accountId: "relayer.near", privateKey: "..." },
  secrets: { parentKey: process.env.PARENT_KEY },
  subAccount: { parentAccount: "user.parent.near" },
});
```

### MEDIUM Not checking availability before creation

Always check availability before attempting creation:

```typescript
// Wrong: create without checking
await authClient.near.createSubAccount({ subAccountName: "myapp", publicKey });

// Correct: check first
async function createNamedSubAccount() {
  const { data } = await authClient.near.checkSubAccountAvailability({
    subAccountName: "myapp",
  });
  if (!data.available) return;
  await authClient.near.createSubAccount({ subAccountName: "myapp", publicKey });
}
```

### MEDIUM Using relayer ephemeral mode without parentAccount

Ephemeral mode generates an implicit hex account that cannot own sub-accounts. Either set `subAccount.parentAccount` to a named account or use an explicit relayer.

### MEDIUM Forgetting to handle rollback cleanup in onCreated

If `onCreated` writes to your own database and throws, the plugin automatically deletes the on-chain account and its internal DB records. Your `onRollback` should clean up your own side effects:

```typescript
const lifecycleHooks = {
  onCreated: async (ctx) => {
    await myDb.create({ id: ctx.newAccountId });
  },
  onRollback: async (ctx) => {
    await myDb.delete({ id: ctx.newAccountId }).catch(() => {});
    // on-chain deleteAccount happens automatically
  },
}
```

### MEDIUM Assuming onRollback replaces on-chain cleanup

`onRollback` is for **consumer cleanup only**. The plugin always deletes the on-chain account and its internal DB records automatically when rollback is triggered. Do not call `deleteAccount` inside `onRollback`.

### LOW Using secrets.parentKey in subAccount config

`parentKey` is no longer a field on `SubAccountConfig`. It was moved to `secrets.parentKey` for security (kept out of config and encrypted storage):

```typescript
// Wrong: old API
subAccount: { parentKey: "ed25519:..." }

// Correct: new API
secrets: { parentKey: "ed25519:..." }
subAccount: { parentAccount: "myapp.near" }
```
