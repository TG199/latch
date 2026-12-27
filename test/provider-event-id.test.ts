import {
  describe,
  it,
  expect,
  jest,
  beforeEach,
  afterEach,
} from "@jest/globals";

import { sanitizeProviderEventId } from "../src/db/provider-event-id.js";
import { logger } from "../src/logger.js";

describe("sanitizeProviderEventId", () => {
  let warnSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("null → null, no warning", () => {
    expect(sanitizeProviderEventId("src-1", null)).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each([
    "evt_1MxYz2K9n5HqWq0Vb3d5P8z2",
    "pay_1234567890",
    "flw-ref-abc-123",
    "github-uuid-1234-5678-90ab-cdef",
    "a",
    "a".repeat(128),
    "with.dot:and_under-dash",
  ])("valid value %s passes through unchanged", (value) => {
    expect(sanitizeProviderEventId("src-1", value)).toBe(value);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each([
    { label: "space", value: "has space" },
    { label: "newline", value: "has\nnewline" },
    { label: "quote", value: 'has"quote' },
    { label: "angle bracket", value: "<script>" },
    { label: "semicolon", value: "a;b" },
    { label: "too long", value: "a".repeat(129) },
    { label: "empty", value: "" },
    { label: "leading whitespace", value: " evt_1" },
  ])("invalid value ($label) → null + warn", ({ value }) => {
    expect(sanitizeProviderEventId("src-1", value)).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]?.[0]).toBe(
      "provider_event_id rejected by schema constraint",
    );
    expect(warnSpy.mock.calls[0]?.[1]).toEqual({
      sourceId: "src-1",
      length: value.length,
    });
  });

  it("the offending value is never logged", () => {
    const bad = "sensitive-user-info@example.com";
    sanitizeProviderEventId("src-1", bad);

    const ctx = warnSpy.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(ctx).sort()).toEqual(["length", "sourceId"]);
    expect(JSON.stringify(ctx)).not.toContain("sensitive");
  });
});
