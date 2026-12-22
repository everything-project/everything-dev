import fs from "node:fs";

let fifo = false;
try {
  const stats = fs.fstatSync(3);
  fifo = stats.isFIFO() || stats.isSocket();
} catch {}
console.log(`death-pipe marker=${process.env.BOS_PARENT_PIPE ?? "unset"} fifo=${fifo}`);
process.exit(0);
