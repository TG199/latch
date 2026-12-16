import type { Config } from '../config/env.js';
import { decrypt, encrypt, deserialize, importKey } from './index.js';

export async function createSecrets(config: Config) {
    const handle = await importKey(deserialize(config.encryption_key));

    return {
        encrypt: (plaintext: string) => encrypt(plaintext, handle),
        decrypt: (stored: Uint8Array) => decrypt(stored, handle),
    };
}
