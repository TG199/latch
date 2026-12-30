import type { NextFunction, Request, Response } from "express";

import { config } from "../config/env.js";
import type { Secrets } from "../crypto/bootstrap.js";
import { bodySha256, computeDedupeKey } from "../crypto/dedupe.js";
import { PROVIDERS, type ProviderVerifier } from "../crypto/providers.js";
import { uuidv7 } from "../crypto/uuid.js";
import { sanitizeProviderEventId } from "../db/provider-event-id.js";
import { pool, query } from "../db/pool.js";
import { ApiError, notFound, unauthorized } from "../http/errors.js";
import { redactHeaders } from "../http/redact.js";
import { logger } from "../logger.js";

interface SourceRow {
  id: string;
  project_id: string;
  provider: string;
  signing_secret: Buffer | null;
}

interface EventInsertRow {
  id: string;
}

interface ExistingEventRow {
  id: string;
}

interface DestinationRow {
  destination_id: string;
}

type IngestResult =
  | { status: "created"; eventId: string }
  | { status: "duplicate"; eventId: string };

export const createHandleIngest =
  (secrets: Secrets) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    let source: SourceRow | undefined;

    try {
      const token = String(req.params.ingestToken ?? "");

      const body: Buffer = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.alloc(0);

      const sourceResult = await query<SourceRow>(
        `SELECT id, project_id, provider, signing_secret
                 FROM sources
                 WHERE ingest_token = $1 AND is_active = true`,
        [token],
      );

      if (sourceResult.rows.length !== 1) {
        throw notFound("not found");
      }

      const foundSource = sourceResult.rows[0]!;
      source = foundSource;

      const providerEntry: ProviderVerifier | undefined =
        PROVIDERS[foundSource.provider];

      if (foundSource.signing_secret !== null) {
        if (providerEntry === undefined) {
          throw unauthorized("invalid signature");
        }
        const secret = await secrets.decrypt(
          new Uint8Array(foundSource.signing_secret),
        );
        const verified = providerEntry.verify({
          secret,
          body,
          getHeader: (name) => req.get(name),
        });
        if (!verified) {
          throw unauthorized("invalid signature");
        }
      }

      const extractedProviderEventId =
        providerEntry?.extractProviderEventId(body) ?? null;
      const safeProviderEventId = sanitizeProviderEventId(
        foundSource.id,
        extractedProviderEventId,
      );

      const dedupeIdentity = providerEntry?.dedupeIdentitiy(body) ?? null;

      const dedupeKey = computeDedupeKey({
        providerEventId: dedupeIdentity,
        body,
      });
      const bodyHash = bodySha256(body);
      const retentionDays = config.retentionDays;
      const contentType = req.get("content-type") ?? null;
      const headersJson = redactHeaders(req.headers);

      const client = await pool.connect();
      let ingestResult: IngestResult;
      let deliveriesCount = 0;
      try {
        await client.query("BEGIN");

        const insertedEvent = await client.query<EventInsertRow>(
          `INSERT INTO events
                        (id, project_id, source_id, dedupe_key, provider_event_id,
                         body_size, body_sha256, expires_at)
                     VALUES ($1, $2, $3, $4, $5, $6, $7,
                             NOW() + ($8 * INTERVAL '1 day'))
                     ON CONFLICT (source_id, dedupe_key) DO NOTHING
                     RETURNING id`,
          [
            uuidv7(),
            foundSource.project_id,
            foundSource.id,
            dedupeKey,
            safeProviderEventId,
            body.length,
            bodyHash,
            retentionDays,
          ],
        );

        if (insertedEvent.rows.length === 0) {
          const existing = await client.query<ExistingEventRow>(
            `SELECT id FROM events
                         WHERE source_id = $1 AND dedupe_key = $2`,
            [foundSource.id, dedupeKey],
          );
          const existingId = existing.rows[0]?.id;
          if (!existingId) {
            throw new Error(
              "dedupe conflict reported but no existing event found",
            );
          }
          await client.query("COMMIT");
          ingestResult = { status: "duplicate", eventId: existingId };
        } else {
          const eventId = insertedEvent.rows[0]!.id;

          await client.query(
            `INSERT INTO event_payloads
                            (event_id, project_id, body, headers,
                             content_type, expires_at)
                         VALUES ($1, $2, $3, $4, $5,
                                 NOW() + ($6 * INTERVAL '1 day'))`,
            [
              eventId,
              foundSource.project_id,
              body,
              headersJson,
              contentType,
              retentionDays,
            ],
          );

          const destinations = await client.query<DestinationRow>(
            `SELECT d.id AS destination_id
                         FROM routes r
                         JOIN destinations d ON d.id = r.destination_id
                         WHERE r.source_id = $1
                           AND r.is_enabled = true
                           AND d.is_active = true`,
            [foundSource.id],
          );
          deliveriesCount = destinations.rows.length;

          for (const dest of destinations.rows) {
            await client.query(
              `INSERT INTO deliveries
                                (id, project_id, event_id, destination_id,
                                 next_attempt_at)
                             VALUES ($1, $2, $3, $4, NOW())`,
              [uuidv7(), foundSource.project_id, eventId, dest.destination_id],
            );
          }

          await client.query("COMMIT");
          ingestResult = { status: "created", eventId };
        }
      } catch (err) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Connection may be dead
        }
        throw err;
      } finally {
        client.release();
      }

      res.status(200).json(ingestResult);

      if (ingestResult.status === "created") {
        logger.info("ingest accepted", {
          eventId: ingestResult.eventId,
          sourceId: foundSource.id,
          projectId: foundSource.project_id,
          deliveries: deliveriesCount,
        });
      } else {
        logger.info("ingest duplicate", {
          eventId: ingestResult.eventId,
          sourceId: foundSource.id,
          projectId: foundSource.project_id,
        });
      }
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) {
        logger.warn("ingest rejected", {
          reason: err.code.toLowerCase(),
          ...(source
            ? { sourceId: source.id, projectId: source.project_id }
            : {}),
        });
      }
      next(err);
    }
  };
