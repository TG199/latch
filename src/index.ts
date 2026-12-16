import type { Server } from "node:http";

import { createApp } from "./app.js";
import { config } from "./config/env.js";
import { checkDatabase } from "./db/health.js";
import { pool } from "./db/pool.js";
import { logger } from "./logger.js";
import { createSecrets } from "./crypto/bootstrap.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;
const secrets = await createSecrets(config);
const app = createApp({
  checks: { database: checkDatabase },
  trustProxy: config.trustProxy,
});

const server: Server = app.listen(config.port, (): void => {
  logger.info("server listening", { port: config.port });
});

let shuttingDown = false;

const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info("shutdown started", { signal });

  const forceExit = setTimeout(() => {
    logger.error("shutdown timed out, forcing exit", {
      signal,
      timeoutMs: SHUTDOWN_TIMEOUT_MS,
    });
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  try {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections();
    });

    await pool.end();

    logger.info("shutdown complete", { signal });
    process.exit(0);
  } catch (err) {
    logger.error("shutdown failed", { signal, err });
    process.exit(1);
  }
};

process.on("SIGTERM", (): void => void shutdown("SIGTERM"));
process.on("SIGINT", (): void => void shutdown("SIGINT"));
