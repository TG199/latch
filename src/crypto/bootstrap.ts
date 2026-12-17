import type { Config } from "../config/env.js";
import { decrypt, encrypt, deserialize, importKey } from "./secrets.js";

export interface Secrets {
  encrypt(plaintext: string): Promise<Uint8Array<ArrayBuffer>>;
  decrypt(stored: Uint8Array<ArrayBuffer>): Promise<string>;
}

export async function createSecrets(config: Config) {
  const handle = await importKey(deserialize(config.encryption_key));

  return {
    encrypt: (plaintext: string) => encrypt(plaintext, handle),
    decrypt: (stored: Uint8Array<ArrayBuffer>) => decrypt(stored, handle),
  };
}
