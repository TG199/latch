import { Router } from "express";
import express from "express";
import type { NextFunction, Request, Response } from "express";

import type { Secrets } from "../crypto/bootstrap.js";
import { createHandleIngest } from "../controllers/ingest.controllers.js";
import { ApiError } from "../http/errors.js";
import { logger } from "../logger.js";

const rawBody = express.raw({ type: () => true, limit: "1mb" });

const ingestRaw = (req: Request, res: Response, next: NextFunction): void => {
  rawBody(req, res, (err?: unknown) => {
    if (err) {
      const type = (err as { type?: string } | null)?.type;
      if (type === "entity.too.large") {
        logger.warn("ingest rejected", { reason: "payload_too_large" });
        next(new ApiError(413, "PAYLOAD_TOO_LARGE", "payload too large"));
        return;
      }
      next(err);
      return;
    }
    next();
  });
};

export const createIngestRouter = (secrets: Secrets): Router => {
  const router = Router();
  router.post("/:ingestToken", ingestRaw, createHandleIngest(secrets));
  return router;
};
