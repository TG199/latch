import { CryptoError } from "../http/errors.js";
import { webcrypto } from "node:crypto";

const BASE64_CHUNK = 0x8000;
const LAYOUT_VERSION = 1;
const HEADER_LENGTH = 1;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_BYTES = 32;
const MIN_LENGTH = HEADER_LENGTH + NONCE_LENGTH + TAG_LENGTH;
const decoder = new TextDecoder("utf-8", { fatal: true });

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK));
  }
  return btoa(binary);
};

const fromBase64 = (base64: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

export function serialize(stored: Uint8Array<ArrayBuffer>): string {
  try {
    return toBase64(stored);
  } catch {
    throw new CryptoError();
  }
}

export function deserialize(serialized: string): Uint8Array<ArrayBuffer> {
  try {
    return fromBase64(serialized);
  } catch {
    throw new CryptoError();
  }
}

declare const KeyHandleBrand: unique symbol;
export type KeyHandle = { readonly [KeyHandleBrand]: never };

const keyRegistry = new WeakMap<KeyHandle, webcrypto.CryptoKey>();

export async function generateKey(): Promise<KeyHandle> {
  let key: webcrypto.CryptoKey;
  try {
    key = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  } catch {
    throw new CryptoError();
  }

  const handle = {} as KeyHandle;
  keyRegistry.set(handle, key);
  return handle;
}
export async function importKey(
  raw: Uint8Array<ArrayBuffer>,
): Promise<KeyHandle> {
  if (!(raw instanceof Uint8Array) || raw.length !== KEY_BYTES) {
    throw new CryptoError();
  }
  let key: webcrypto.CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "raw",
      raw,
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );
  } catch {
    throw new CryptoError();
  }
  const handle = {} as KeyHandle;
  keyRegistry.set(handle, key);
  return handle;
}

function resolveKey(handle: KeyHandle): webcrypto.CryptoKey {
  const key = keyRegistry.get(handle);
  if (!key) {
    throw new CryptoError();
  }
  return key;
}

export async function encrypt(
  plaintext: string,
  handle: KeyHandle,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = resolveKey(handle);
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_LENGTH));

  let sealed: Uint8Array;
  try {
    sealed = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce, tagLength: TAG_LENGTH * 8 },
        key,
        new TextEncoder().encode(plaintext),
      ),
    );
  } catch {
    throw new CryptoError();
  }

  const out = new Uint8Array(HEADER_LENGTH + nonce.length + sealed.length);
  out[0] = LAYOUT_VERSION;
  out.set(nonce, HEADER_LENGTH);
  out.set(sealed, HEADER_LENGTH + nonce.length);
  return out;
}

export async function decrypt(
  stored: Uint8Array<ArrayBuffer>,
  handle: KeyHandle,
): Promise<string> {
  if (!(stored instanceof Uint8Array) || stored.length < MIN_LENGTH) {
    throw new CryptoError();
  }

  const version = stored[0];
  if (version !== LAYOUT_VERSION) {
    throw new CryptoError();
  }

  const nonce = stored.subarray(HEADER_LENGTH, HEADER_LENGTH + NONCE_LENGTH);
  const sealed = stored.subarray(HEADER_LENGTH + NONCE_LENGTH);

  const key = resolveKey(handle);

  let decryptedBuffer: ArrayBuffer;
  try {
    decryptedBuffer = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce, tagLength: TAG_LENGTH * 8 },
      key,
      sealed,
    );
  } catch {
    throw new CryptoError();
  }

  try {
    return decoder.decode(decryptedBuffer);
  } catch {
    throw new CryptoError();
  }
}
