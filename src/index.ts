import type { Server } from "node:http";

import { createApp } from "./app.js";
import { config } from "./config/env.js";
import { checkDatabase } from "./db/health.js";
import { pool } from "./db/pool.js";
import { logger } from "./logger.js";
import { createSecrets } from "./crypto/bootstrap.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;

let server: Server | undefined;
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
    if (server) {
      const srv = server;
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
        srv.closeIdleConnections();
      });
    }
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

const secrets = await createSecrets(config).catch((err) => {
  logger.error("invalid ENCRYPTION_KEY", { err });
  process.exit(1);
});

const app = createApp({
  checks: { database: checkDatabase },
  trustProxy: config.trustProxy,
  secrets,
});

if (!shuttingDown) {
  server = app.listen(config.port, (): void => {
    logger.info("server listening", { port: config.port });
  });
}
