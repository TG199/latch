import { describe, it, expect, afterAll } from "@jest/globals";
import { pool } from "../../src/db/pool.js";
import { resetDatabase } from "./helper.js";

describe("database harness", () => {
    afterAll(async () => {
        await pool.end();
    });

    it("can reach the database", async () => {
        const result = await pool.query("SELECT 1 AS ok");
        expect(result.rows[0].ok).toBe(1);
    });

    it("has schema migrations applied", async () => {
        const result = await pool.query(
            "SELECT count(*)::int AS n FROM schema_migrations"
        );
        expect(result.rows[0].n).toBeGreaterThanOrEqual(2);
    });

    it("resetDatabase empties app tables but keeps schema_migrations", async () => {
        await resetDatabase();

        await pool.query(
            "INSERT INTO projects (id, name) VALUES ('00000000-0000-0000-0000-000000000001', 'test')"
        );
        const before = await pool.query(
            "SELECT count(*)::int AS n FROM projects"
        );
        expect(before.rows[0].n).toBe(1);

        await resetDatabase();

        const after = await pool.query(
            "SELECT count(*)::int AS n FROM projects"
        );
        expect(after.rows[0].n).toBe(0);

        const migrations = await pool.query(
            "SELECT count(*)::int AS n FROM schema_migrations"
        );
        expect(migrations.rows[0].n).toBeGreaterThanOrEqual(2);
    });
});
