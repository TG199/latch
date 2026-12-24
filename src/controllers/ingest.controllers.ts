import type { NextFunction, Request, Response } from "express";

import { query } from "../db/pool.js";
import { notFound } from "../http/errors.js";

interface SourceRow {
  id: string;
  project_id: string;
}

export const handleIngest = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const token = String(req.params.ingestToken ?? "");

    const body: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

    const result = await query<SourceRow>(
      `SELECT id, project_id
            FROM sources
            WHERE ingest_token = $1 AND is_active = true`,
      [token],
    );

    if (result.rows.length !== 1) {
      throw notFound("not found");
    }

    res.status(200).json({ received: true, bytes: body.length });
  } catch (err) {
    next(err);
  }
};
