import { watchParentPipe } from "../../src/dev/watch.ts";

watchParentPipe(() => {
  process.stdout.write("PARENT_DIED\n");
  process.exit(0);
});

setInterval(() => {}, 1000);
