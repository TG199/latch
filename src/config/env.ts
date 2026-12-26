export type Env = Record<string, string | undefined>;

const fail = (message: string): never => {
  throw new Error(`Invalid configuration: ${message}`);
};

const present = (env: Env, name: string): string | undefined => {
  const raw = env[name];
  return raw === undefined || raw.trim() === "" ? undefined : raw;
};

const required = (env: Env, name: string): string =>
  present(env, name) ?? fail(`${name} is required but was not set`);

const asInt = (
  env: Env,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number => {
  const raw = present(env, name);

  if (raw === undefined) return fallback;

  const parsed = Number(raw);

  if (!Number.isInteger(parsed)) {
    return fail(`${name} must be an integer, received "${raw}"`);
  }

  if (parsed < min || parsed > max) {
    return fail(
      `${name} must be between ${min} and ${max}, received ${parsed}`,
    );
  }

  return parsed;
};

const asEnum = <T extends string>(
  env: Env,
  name: string,
  allowed: readonly T[],
  fallback: T,
): T => {
  const raw = present(env, name);

  if (raw === undefined) return fallback;

  const match = allowed.find((value) => value === raw);

  if (match !== undefined) return match;

  return fail(
    `${name} must be one of ${allowed.join(", ")}, received "${raw}"`,
  );
};

const NODE_ENVS = ["development", "test", "production"] as const;

const LOG_LEVELS = ["error", "warn", "info", "debug", "silent"] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export const loadConfig = (env: Env) => {
  const nodeEnv = asEnum(env, "NODE_ENV", NODE_ENVS, "development");
  const isProduction = nodeEnv === "production";

  return {
    nodeEnv,
    isProduction,
    port: asInt(env, "PORT", 5000, 1, 65535),
    databaseUrl: required(env, "DATABASE_URL"),
    logLevel: asEnum(
      env,
      "LOG_LEVEL",
      LOG_LEVELS,
      isProduction ? "info" : "debug",
    ),
    trustProxy: asInt(env, "TRUST_PROXY_HOPS", isProduction ? 1 : 0, 0, 10),
    redis: {
      url: isProduction
        ? required(env, "REDIS_URL")
        : (present(env, "REDIS_URL") ?? "redis://127.0.0.1:6379"),
    },
    encryption_key: required(env, "ENCRYPTION_KEY"),
    retentionDays: asInt(env, "RETENTION_DAYS", 30, 1, 365),
  } as const;
};

export type Config = ReturnType<typeof loadConfig>;

export const config: Config = loadConfig(process.env);
