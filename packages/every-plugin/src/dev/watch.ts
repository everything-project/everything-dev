import fs from "node:fs";
import process from "node:process";

const DEATH_PIPE_FD = 3;

export const SUPERVISOR_PIPE_HANDSHAKE = "B";

export const supervisorPipeEnv = (): Record<string, string> => ({
  BOS_PARENT_PIPE: "1",
});

const supervisorPipeReady = (): boolean => {
  if (process.env.BOS_PARENT_PIPE !== "1") return false;
  try {
    const stats = fs.fstatSync(DEATH_PIPE_FD);
    return stats.isFIFO() || stats.isSocket();
  } catch {
    return false;
  }
};

export const watchParentPipe = (onParentDeath: () => void): { stop: () => void } => {
  if (!supervisorPipeReady()) return { stop: () => {} };
  let fired = false;
  let armed = false;
  const stream = fs.createReadStream(null as unknown as string, { fd: DEATH_PIPE_FD });
  const fire = () => {
    if (!armed || fired) return;
    fired = true;
    onParentDeath();
  };
  stream.on("data", (chunk: Buffer) => {
    if (armed) return;
    armed = chunk.length > 0 && chunk[0] === SUPERVISOR_PIPE_HANDSHAKE.charCodeAt(0);
    if (!armed) stream.destroy();
  });
  stream.on("error", () => {});
  stream.on("end", fire);
  stream.on("close", fire);
  return {
    stop: () => {
      fired = true;
      stream.destroy();
    },
  };
};
