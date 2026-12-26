import { describe, it, expect } from "@jest/globals";
import { redactHeaders, REDACTED_MARKER } from "../src/http/redact.js";

const SECRET = "Bearer secret-abc-123";

describe("redactHeaders", () => {
    it("redacts lowercase authorization", () => {
        const out = redactHeaders({ authorization: SECRET });
        expect(out.authorization).toBe(REDACTED_MARKER);
    });

    it("redacts Title-Case Authorization, preserving key casing", () => {
        const out = redactHeaders({ Authorization: SECRET });
        expect(out.Authorization).toBe(REDACTED_MARKER);
        expect(out.authorization).toBeUndefined();
    });

    it("redacts ALL-CAPS AUTHORIZATION", () => {
        const out = redactHeaders({ AUTHORIZATION: SECRET });
        expect(out.AUTHORIZATION).toBe(REDACTED_MARKER);
    });

    it("redacts mixed-case AuthorizatioN", () => {
        const out = redactHeaders({ AuthorizatioN: SECRET });
        expect(out.AuthorizatioN).toBe(REDACTED_MARKER);
    });

    it("redacts cookie in any case", () => {
        const out = redactHeaders({
            Cookie: "session=xyz",
            cookie: "s2=y",
        });
        expect(out.Cookie).toBe(REDACTED_MARKER);
        expect(out.cookie).toBe(REDACTED_MARKER);
    });

    it("redacts proxy-authorization in any case", () => {
        const out = redactHeaders({ "Proxy-Authorization": "Basic abc" });
        expect(out["Proxy-Authorization"]).toBe(REDACTED_MARKER);
    });

    it("preserves non-sensitive headers verbatim", () => {
        const out = redactHeaders({
            "content-type": "application/json",
            "x-webhook-signature": "deadbeef",
            "user-agent": "test",
        });
        expect(out).toEqual({
            "content-type": "application/json",
            "x-webhook-signature": "deadbeef",
            "user-agent": "test",
        });
    });

    it("does not mutate the input object", () => {
        const input = {
            authorization: SECRET,
            "content-type": "application/json",
        };
        const snapshot = { ...input };

        const out = redactHeaders(input);

        expect(input).toEqual(snapshot);
        expect(out.authorization).toBe(REDACTED_MARKER);
        expect(out).not.toBe(input);
    });

    it("empty object → empty object", () => {
        expect(redactHeaders({})).toEqual({});
    });

    it("array value for sensitive header collapses to marker string", () => {
        const out = redactHeaders({ cookie: ["a=1", "b=2"] });
        expect(out.cookie).toBe(REDACTED_MARKER);
        expect(typeof out.cookie).toBe("string");
    });

    it("mixed: some redacted, some preserved", () => {
        const out = redactHeaders({
            authorization: SECRET,
            "content-type": "application/json",
            cookie: "session=xyz",
            "user-agent": "curl/8",
        });
        expect(out.authorization).toBe(REDACTED_MARKER);
        expect(out.cookie).toBe(REDACTED_MARKER);
        expect(out["content-type"]).toBe("application/json");
        expect(out["user-agent"]).toBe("curl/8");
    });

    it("undefined value for sensitive header still gets redacted", () => {
        // IncomingHttpHeaders allows undefined. A sensitive key present with
        // undefined value is treated as sensitive (the key was set, value
        // missing) — replaces with the marker.
        const out = redactHeaders({ authorization: undefined });
        expect(out.authorization).toBe(REDACTED_MARKER);
    });
});
