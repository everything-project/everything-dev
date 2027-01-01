(`--deploy` and `--packages` are retired here — `bos deploy` runs the full train; its execution tier derives from the authored config.)

```bash
bos publish                          # republish the current authored config
bos publish --dry-run                # preview what would be published
bos publish --network testnet        # publish to testnet registry
```
