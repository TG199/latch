const fail = (message: string): never => {
  throw new Error(`Invalid configuration: ${message}`);
};

const required = (name: string): string => {
  const value = process.env[name];

  if (value === undefined || value.trim() === "") {
    return fail(`${name} is required but was not set`);
  }

  return value;
};

const asInt = (name: string, fallback: number): number => {
  const raw = process.env[name];

  if (raw === undefined || raw.trim() === "") return fallback;

  const parsed = Number(raw);

  if (!Number.isInteger(parsed)) {
    return fail(`${name} must be an integer, received "${raw}"`);
  }

  if (parsed < 1 || parsed > 10000)
    return fail(`{parsed} must be greater than 0 or less than 10000`);

  return parsed;
};

const LOG_LEVELS = ["error", "warn", "info", "debug", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const asLogLevel = (name: string, fallback: LogLevel): LogLevel => {
  const raw = process.env[name];

  if (raw === undefined || raw.trim() === "") return fallback;

  if ((LOG_LEVELS as readonly string[]).includes(raw)) return raw as LogLevel;

  return fail(
    `${name} must be one of ${LOG_LEVELS.join(", ")}, received "${raw}"`,
  );
};

const nodeEnv = process.env.NODE_ENV ?? "development";
const isProduction = nodeEnv === "production";

const trustProxy = asInt("TRUST_PROXY_HOPS", isProduction ? 1 : 0);

export const config = {
  nodeEnv,
  isProduction,
  port: asInt("PORT", 5000),
  databaseUrl: required("DATABASE_URL"),
  logLevel: asLogLevel("LOG_LEVEL", isProduction ? "info" : "debug"),
  trustProxy,
  redis: {
    url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379",
  },
} as const;
