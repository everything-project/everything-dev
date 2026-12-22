import { watchParentPipe } from "../../../every-plugin/src/dev/watch.ts";

watchParentPipe(() => {
  process.exit(0);
});

process.stdout.write("READY\n");
setTimeout(() => process.exit(2), 15_000);
