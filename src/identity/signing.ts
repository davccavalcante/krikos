/**
 * Cryptographic agent identity for Krikos: Ed25519 key generation, signing, and verification,
 * with interchangeable Node and Web implementations.
 *
 * This is the opt-in security layer on top of the deterministic registry. The core never
 * requires it: an agent always has a non-cryptographic fingerprint, and authorization keys off
 * lifecycle state and declared capabilities. When a host wants verifiable, portable identity,
 * it signs an agent's canonical passport with a {@link Signer} and attaches the signature, or
 * exports a Signed Agent Card from `@takk/krikos/a2a`.
 *
 * Key encoding is shared across runtimes so a card signed under {@link nodeSigner} verifies under
 * {@link webSigner} and vice versa: public keys are the raw 32-byte Ed25519 key, private keys are
 * the raw 32-byte seed, both base64url. The Node and Web back ends rebuild the standard SPKI and
 * PKCS8 DER wrappers from those raw bytes using the fixed Ed25519 ASN.1 prefixes.
 *
 * The Node back end loads `node:crypto` lazily inside method bodies, so importing this module
 * stays safe in browsers and edge runtimes; the platform requirement only materializes when a
 * Node method actually runs.
 *
 * @packageDocumentation
 */

import { KrikosError } from '../errors.js';
import { decodeBase64Url, encodeBase64Url, utf8ToBytes } from './base64url.js';

/** An Ed25519 key pair with raw, base64url-encoded keys. */
export interface KeyPair {
  /** Raw 32-byte Ed25519 public key, base64url. */
  readonly publicKey: string;
  /** Raw 32-byte Ed25519 private seed, base64url. Treat as a secret. */
  readonly privateKey: string;
}

/**
 * A pluggable Ed25519 signer. Two interchangeable implementations ship: {@link nodeSigner} and
 * {@link webSigner}. A host may supply its own (an HSM, a KMS) as long as it honors the same key
 * encoding and Ed25519 semantics.
 */
export interface Signer {
  /** Algorithm identifier, always `ed25519` in 1.0. */
  readonly algorithm: 'ed25519';
  /** Generates a fresh key pair. */
  generateKeyPair(): Promise<KeyPair>;
  /** Signs `message` with `privateKey`, returning a base64url detached signature. */
  sign(message: string, privateKey: string): Promise<string>;
  /** Verifies `signature` over `message` against `publicKey`. Never throws on a bad signature. */
  verify(message: string, signature: string, publicKey: string): Promise<boolean>;
}

/** Fixed ASN.1 DER prefix for an Ed25519 SPKI public key wrapper (12 bytes), then the raw key. */
const SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

/** Fixed ASN.1 DER prefix for an Ed25519 PKCS8 private key wrapper (16 bytes), then the seed. */
const PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

/** Concatenates two byte arrays into a fresh array. */
function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Wraps a raw 32-byte public key in its SPKI DER envelope. */
function rawPublicToSpki(raw: Uint8Array): Uint8Array {
  if (raw.length !== 32) {
    throw KrikosError.invalid('an Ed25519 public key must be 32 bytes.');
  }
  return concatBytes(SPKI_PREFIX, raw);
}

/** Wraps a raw 32-byte private seed in its PKCS8 DER envelope. */
function rawSeedToPkcs8(seed: Uint8Array): Uint8Array {
  if (seed.length !== 32) {
    throw KrikosError.invalid('an Ed25519 private seed must be 32 bytes.');
  }
  return concatBytes(PKCS8_PREFIX, seed);
}

/**
 * Creates an Ed25519 signer backed by `node:crypto`, loaded lazily. Use this on a Node server
 * or in the CLI. Throws only on genuinely malformed inputs (wrong key length, non-base64url);
 * a cryptographically invalid signature resolves to `false`, never throws.
 *
 * @returns A {@link Signer} bound to `node:crypto`.
 */
export function nodeSigner(): Signer {
  return {
    algorithm: 'ed25519',
    async generateKeyPair(): Promise<KeyPair> {
      const crypto = await import('node:crypto');
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      const pubJwk = publicKey.export({ format: 'jwk' }) as { x?: string };
      const privJwk = privateKey.export({ format: 'jwk' }) as { d?: string };
      if (pubJwk.x === undefined || privJwk.d === undefined) {
        throw KrikosError.invalid('node:crypto did not return raw Ed25519 key material.');
      }
      // JWK already encodes x and d as base64url raw bytes; reuse them directly.
      return { publicKey: pubJwk.x, privateKey: privJwk.d };
    },
    async sign(message: string, privateKey: string): Promise<string> {
      const crypto = await import('node:crypto');
      const seed = decodeBase64Url(privateKey);
      const key = crypto.createPrivateKey({
        key: Buffer.from(rawSeedToPkcs8(seed)),
        format: 'der',
        type: 'pkcs8',
      });
      const signature = crypto.sign(null, Buffer.from(utf8ToBytes(message)), key);
      return encodeBase64Url(new Uint8Array(signature));
    },
    async verify(message: string, signature: string, publicKey: string): Promise<boolean> {
      const crypto = await import('node:crypto');
      try {
        const raw = decodeBase64Url(publicKey);
        const key = crypto.createPublicKey({
          key: Buffer.from(rawPublicToSpki(raw)),
          format: 'der',
          type: 'spki',
        });
        return crypto.verify(
          null,
          Buffer.from(utf8ToBytes(message)),
          key,
          Buffer.from(decodeBase64Url(signature)),
        );
      } catch {
        return false;
      }
    },
  };
}

/**
 * Creates an Ed25519 signer backed by the Web Crypto API (`globalThis.crypto.subtle`). Use this
 * in browsers and edge runtimes. Requires a runtime whose Web Crypto implements the Ed25519
 * algorithm, which the major edge runtimes and modern browsers do as of 2026.
 *
 * @returns A {@link Signer} bound to Web Crypto.
 */
export function webSigner(): Signer {
  const subtle = (): SubtleCrypto => {
    const value = (globalThis as { crypto?: Crypto }).crypto?.subtle;
    if (value === undefined) {
      throw KrikosError.invalid('Web Crypto (globalThis.crypto.subtle) is not available here.');
    }
    return value;
  };
  return {
    algorithm: 'ed25519',
    async generateKeyPair(): Promise<KeyPair> {
      const pair = (await subtle().generateKey({ name: 'Ed25519' }, true, [
        'sign',
        'verify',
      ])) as CryptoKeyPair;
      const pubJwk = (await subtle().exportKey('jwk', pair.publicKey)) as { x?: string };
      const privJwk = (await subtle().exportKey('jwk', pair.privateKey)) as { d?: string };
      if (pubJwk.x === undefined || privJwk.d === undefined) {
        throw KrikosError.invalid('Web Crypto did not return raw Ed25519 key material.');
      }
      return { publicKey: pubJwk.x, privateKey: privJwk.d };
    },
    async sign(message: string, privateKey: string): Promise<string> {
      const seed = decodeBase64Url(privateKey);
      const key = await subtle().importKey(
        'pkcs8',
        rawSeedToPkcs8(seed) as unknown as ArrayBuffer,
        { name: 'Ed25519' },
        false,
        ['sign'],
      );
      const signature = await subtle().sign(
        { name: 'Ed25519' },
        key,
        utf8ToBytes(message) as unknown as ArrayBuffer,
      );
      return encodeBase64Url(new Uint8Array(signature));
    },
    async verify(message: string, signature: string, publicKey: string): Promise<boolean> {
      try {
        const key = await subtle().importKey(
          'raw',
          decodeBase64Url(publicKey) as unknown as ArrayBuffer,
          { name: 'Ed25519' },
          false,
          ['verify'],
        );
        return await subtle().verify(
          { name: 'Ed25519' },
          key,
          decodeBase64Url(signature) as unknown as ArrayBuffer,
          utf8ToBytes(message) as unknown as ArrayBuffer,
        );
      } catch {
        return false;
      }
    },
  };
}
