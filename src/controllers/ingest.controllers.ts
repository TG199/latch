import type { NextFunction, Request, Response } from "express";

import type { Secrets } from "../crypto/bootstrap.js";
import { verifyHmacSha256Hex } from "../crypto/hmac.js";
import { query } from "../db/pool.js";
import { notFound, unauthorized } from "../http/errors.js";

const GENERIC_SIGNATURE_HEADER = "x-webhook-signature";
interface SourceRow {
  id: string;
  project_id: string;
  provider: string;
  signing_secret: Buffer | null;
}

export const createHandleIngest =
  (secrets: Secrets) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = String(req.params.ingestToken ?? "");

      const body: Buffer = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.alloc(0);

      const result = await query<SourceRow>(
        `SELECT id, project_id, provider, signing_secret
            FROM sources
            WHERE ingest_token = $1 AND is_active = true`,
        [token],
      );

      if (result.rows.length !== 1) {
        throw notFound("not found");
      }

      const source = result.rows[0]!;

      if (source.signing_secret !== null) {
        if (source.provider !== "generic") {
          throw unauthorized("invalid signature");
        }

        const signatureHeader = req.get(GENERIC_SIGNATURE_HEADER);
        if (!signatureHeader) {
          throw unauthorized("invalid signature");
        }

        const secret = await secrets.decrypt(
          new Uint8Array(source.signing_secret),
        );

        if (!verifyHmacSha256Hex(secret, body, signatureHeader)) {
          throw unauthorized("invalid signature");
        }
      }

      res.status(200).json({ received: true, bytes: body.length });
    } catch (err) {
      next(err);
    }
  };
