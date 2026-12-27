import type { NextFunction, Request, Response } from "express";

import { logger } from "../logger.js";
import { ApiError, toErrorBody } from "./errors.js";
import type { ErrorBody } from "./errors.js";
import { isDbInfraError } from "../db/errors.js";

export const errorHandler = (
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof ApiError) {
    res.status(err.status).json(toErrorBody(err));
    return;
  }
  if (isDbInfraError(err)) {
    logger.error("database unavailable", { err });
    const body: ErrorBody = {
      status: 503,
      code: "DATABASE_ERROR",
      message: "service unavailable",
    };
    res.status(503).json({
      status: 503,
      code: "DATABASE_ERROR",
      message: "service unavailable",
    });
    return;
  }

  logger.error("unhandled error", { err });

  const body: ErrorBody = {
    status: 500,
    code: "INTERNAL_ERROR",
    message: "internal server error",
  };
  res.status(500).json(body);
};
