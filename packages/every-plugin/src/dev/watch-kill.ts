interface KillableChild {
  pid?: number | undefined;
  kill: (signal?: NodeJS.Signals) => void;
  exitCode: number | null;
  killed: boolean;
  addListener: (event: "exit", listener: () => void) => unknown;
  removeListener: (event: "exit", listener: () => void) => unknown;
}

const waitForExit = (child: KillableChild, timeoutMs: number): Promise<boolean> =>
  new Promise((resolve) => {
    if (child.exitCode !== null) {
      resolve(true);
      return;
    }
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolve(false);
    }, timeoutMs);
    child.addListener("exit", onExit);
  });

export const killChildEscalating = async (
  child: KillableChild,
  terminateMs = 2000,
): Promise<void> => {
  if (child.exitCode !== null || child.killed) return;
  child.kill("SIGTERM");
  const exited = await waitForExit(child, terminateMs);
  if (!exited) child.kill("SIGKILL");
};

export interface WatchParentDeathOptions {
  intervalMs?: number;
  getPpid?: () => number;
  isParentAlive?: (pid: number) => boolean;
  onParentDeath?: () => void | Promise<void>;
}

const defaultParentAlive = (pid: number): boolean => {
  if (pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

export const watchParentDeath = (
  onParentDeath: () => void | Promise<void>,
  opts?: Omit<WatchParentDeathOptions, "onParentDeath">,
): { stop: () => void } => {
  const getPpid = opts?.getPpid ?? (() => process.ppid);
  const isParentAlive = opts?.isParentAlive ?? defaultParentAlive;
  const intervalMs = opts?.intervalMs ?? 200;
  const parentPid = getPpid();
  const timer = setInterval(() => {
    if (isParentAlive(parentPid)) return;
    clearInterval(timer);
    void onParentDeath();
  }, intervalMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
};
