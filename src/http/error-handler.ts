import type { NextFunction, Request, Response } from "express";

import { logger } from "../logger.js";
import { ApiError, toErrorBody } from "./errors.js";
import type { ErrorBody } from "./errors.js";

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

  logger.error("unhandled error", { err });

  const body: ErrorBody = {
    status: 500,
    code: "INTERNAL_ERROR",
    message: "internal server error",
  };
  res.status(500).json(body);
};
