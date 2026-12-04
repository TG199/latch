import {
  getFromRedis,
  setInRedis,
  delFromRedis,
  isCacheReady,
} from "./client.js";

export type CacheStatus = "HIT" | "MISS" | "SKIP";

export const isCacheActive = (): boolean => isCacheReady();

export const cacheRead = async <T>(key: string): Promise<T | undefined> => {
  const raw = await getFromRedis(key);

  if (raw === null) return undefined;

  try {
    return JSON.parse(raw) as T;
  } catch {
    await delFromRedis(key);
    return undefined;
  }
};

export const cacheWrite = async (
  key: string,
  value: unknown,
  ttlSeconds: number,
): Promise<void> => {
  await setInRedis(key, JSON.stringify(value), ttlSeconds);
};
