import type { Request, Response } from "express";

export type HealthChecks = {
  database: () => Promise<boolean>;
};

type ReadinessBody = {
  status: "ready" | "not_ready";
  uptime: number;
  checks: {
    database: "up" | "down";
  };
};

export const getLiveness = (_req: Request, res: Response): void => {
  res.json({ status: "ok", uptime: process.uptime() });
};

export const createReadinessHandler =
  (checks: HealthChecks) =>
  async (_req: Request, res: Response<ReadinessBody>): Promise<void> => {
    const databaseUp = await checks.database().catch(() => false);

    res.status(databaseUp ? 200 : 503).json({
      status: databaseUp ? "ready" : "not_ready",
      uptime: process.uptime(),
      checks: { database: databaseUp ? "up" : "down" },
    });
  };
