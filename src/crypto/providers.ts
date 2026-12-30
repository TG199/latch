import { verifyHmacSha256Hex, verifyHmacSha512Hex } from "./hmac.js";
import { extractPaystackEventId, verifyPaystackSignature } from "./paystack.js";

export interface ProviderVerifier {
  verify(args: {
    secret: string;
    body: Buffer;
    getHeader: (name: string) => string | undefined;
    now?: number;
  }): boolean;
  extractProviderEventId(body: Buffer): string | null;
  dedupeIdentity(body: Buffer): string | null;
}

const GENERIC_SIGNATURE_HEADER = "x-webhook-signature";
const PAYSTACK_SIGNATURE_HEADER = "paystack-signature";
const PAYSTACK_LEGACY_SIGNATURE_HEADER = "x-paystack-signature";

export const PROVIDERS: Record<string, ProviderVerifier> = {
  generic: {
    verify: ({ secret, body, getHeader }) => {
      const sig = getHeader(GENERIC_SIGNATURE_HEADER);
      return sig !== undefined && verifyHmacSha256Hex(secret, body, sig);
    },
    extractProviderEventId: () => null,
    dedupeIdentity: () => null,
  },
  paystack: {
    verify: ({ secret, body, getHeader, now }) => {
      const current = getHeader(PAYSTACK_SIGNATURE_HEADER);
      if (current !== undefined) {
        return verifyPaystackSignature(secret, body, current, now);
      }

      const legacy = getHeader(PAYSTACK_LEGACY_SIGNATURE_HEADER);
      return legacy !== undefined && verifyHmacSha512Hex(secret, body, legacy);
    },
    extractProviderEventId: extractPaystackEventId,
    dedupeIdentity: () => null,
  },
};
