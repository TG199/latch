import { describe, it, expect } from "@jest/globals";

import { isDbInfraError } from "../../src/db/errors.js";

describe("isDbInfraError", () => {
  describe("returns true for infrastructure failures", () => {
    it.each(["08000", "08003", "08006", "08001", "08004"])(
      "pg connection exception code %s",
      (code) => {
        expect(isDbInfraError({ code })).toBe(true);
      },
    );

    it.each(["57P01", "57P02", "57P03"])("pg server state code %s", (code) => {
      expect(isDbInfraError({ code })).toBe(true);
    });

    it.each(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE"])(
      "network code %s",
      (code) => {
        expect(isDbInfraError({ code })).toBe(true);
      },
    );

    it("too_many_connections 53300", () => {
      expect(isDbInfraError({ code: "53300" })).toBe(true);
    });

    it("pg-pool connect timeout message (no code)", () => {
      expect(
        isDbInfraError({
          message: "timeout exceeded when trying to connect",
        }),
      ).toBe(true);
    });
  });

  describe("returns false for programming / data errors", () => {
    it.each([
      "23505", // unique_violation
      "23503", // foreign_key_violation
      "23514", // check_violation
      "42601", // syntax_error
      "42703", // undefined_column
      "42P01", // undefined_table
      "22P02", // invalid_text_representation
    ])("pg code %s (not infra)", (code) => {
      expect(isDbInfraError({ code })).toBe(false);
    });

    it("plain Error with no code", () => {
      expect(isDbInfraError(new Error("boom"))).toBe(false);
    });

    it("empty object", () => {
      expect(isDbInfraError({})).toBe(false);
    });
  });

  describe("survives non-object throws", () => {
    it("null", () => {
      expect(isDbInfraError(null)).toBe(false);
    });
    it("undefined", () => {
      expect(isDbInfraError(undefined)).toBe(false);
    });
    it("string", () => {
      expect(isDbInfraError("boom")).toBe(false);
    });
    it("number", () => {
      expect(isDbInfraError(42)).toBe(false);
    });
  });
});
