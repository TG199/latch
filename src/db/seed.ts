import { randomBytes } from "node:crypto";

import { config } from "../config/env.js";
import { createSecrets } from "../crypto/bootstrap.js";
import { pool } from "./pool.js";

const PROJECT_ID = "0193c8a0-0000-7000-8000-000000000001";
const SOURCE_ID = "0193c8a0-0000-7000-8000-000000000002";
const DESTINATION_ID = "0193c8a0-0000-7000-8000-000000000003";

const PROJECT_NAME = "seed-project";
const SOURCE_NAME = "seed-source";
const DESTINATION_NAME = "seed-destination";
const DESTINATION_URL = "https://example.com/webhook";

const SOURCE_SECRET_DUMMY = "whsec_seed_source_dummy";
const DESTINATION_SECRET_DUMMY = "whsec_seed_destination_dummy";

async function main(): Promise<void> {
  if (config.isProduction) {
    console.error("seed: refusing to run with NODE_ENV=production");
    process.exit(1);
  }

  const secrets = await createSecrets(config);

  const encryptedSourceSecret = Buffer.from(
    await secrets.encrypt(SOURCE_SECRET_DUMMY),
  );
  const encryptedDestinationSecret = Buffer.from(
    await secrets.encrypt(DESTINATION_SECRET_DUMMY),
  );

  const freshToken = randomBytes(16).toString("base64url");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    await client.query(
      `INSERT INTO projects (id, name)
             VALUES ($1, $2)
             ON CONFLICT (id) DO NOTHING`,
      [PROJECT_ID, PROJECT_NAME],
    );

    await client.query(
      `INSERT INTO sources (id, project_id, name, ingest_token, signing_secret)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (id) DO NOTHING`,
      [SOURCE_ID, PROJECT_ID, SOURCE_NAME, freshToken, encryptedSourceSecret],
    );

    await client.query(
      `INSERT INTO destinations (id, project_id, name, url, signing_secret)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (id) DO NOTHING`,
      [
        DESTINATION_ID,
        PROJECT_ID,
        DESTINATION_NAME,
        DESTINATION_URL,
        encryptedDestinationSecret,
      ],
    );

    await client.query(
      `INSERT INTO routes (project_id, source_id, destination_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (source_id, destination_id) DO NOTHING`,
      [PROJECT_ID, SOURCE_ID, DESTINATION_ID],
    );

    const tokenResult = await client.query<{ ingest_token: string }>(
      `SELECT ingest_token FROM sources WHERE id = $1`,
      [SOURCE_ID],
    );
    const token = tokenResult.rows[0]?.ingest_token;
    if (!token) {
      throw new Error("seed: source row missing after insert");
    }

    await client.query("COMMIT");
    console.log(`POST /in/${token}`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

main()
  .then(() => pool.end())
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
