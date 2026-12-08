export function quietSpawnEnv(): NodeJS.ProcessEnv {
  return { ...process.env, BOS_NO_BANNER: "1" };
}
