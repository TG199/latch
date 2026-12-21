import { pool } from "../../src/db/pool.js";

const EXCLUDED_TABLES = [
    'schema_migrations',
];


async function truncateAllTables(): Promise<void> {
    const exclusionClause = EXCLUDED_TABLES
        .map((t) => `'${t.replace(/'/g, "''")}'`)
        .join(", ");

    const query =`
    DO  $$
    DECLARE
        stmt text;
    BEGIN
        SELECT 'TRUNCATE TABLE ' || string_agg(format('%I.%I',  schemaname, tablename), ', ') || ' RESTART IDENTITY CASCADE'
        INTO stmt
        FROM pg_tables
        WHERE schemaname = 'public'
            AND tablename NOT IN (${exclusionClause});

        IF stmt IS NOT NULL THEN
            EXECUTE stmt;
        END IF;
    END $$;
    `;

    await pool.query(query);
}

export async function resetDatabase() {
    await truncateAllTables();
}

