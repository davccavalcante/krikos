/**
 * Portable base64url codec over byte arrays.
 *
 * Pure, dependency-free, and identical in Node, browsers, and edge runtimes: no `Buffer`, no
 * `btoa`/`atob`, no platform globals. Krikos uses it so a key or signature encoded by the Node
 * signer decodes byte-for-byte under the Web signer and vice versa, which is what makes a Signed
 * Agent Card portable across runtimes.
 *
 * Encoding is URL-safe base64 without padding (RFC 4648 section 5): `+` becomes `-`, `/` becomes
 * `_`, and trailing `=` is dropped.
 *
 * @packageDocumentation
 */

import { KrikosError } from '../errors.js';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Reverse lookup table from character code to 6-bit value, -1 for non-alphabet characters. */
const LOOKUP = (() => {
  const table = new Int8Array(128).fill(-1);
  for (let index = 0; index < ALPHABET.length; index += 1) {
    table[ALPHABET.charCodeAt(index)] = index;
  }
  return table;
})();

/**
 * Encodes bytes as URL-safe base64 without padding.
 *
 * @param bytes - The bytes to encode.
 * @returns The base64url string.
 */
export function encodeBase64Url(bytes: Uint8Array): string {
  // charAt never returns undefined (unlike index access under noUncheckedIndexedAccess), and the
  // masked values are always 0..63, well within the 64-character alphabet.
  const at = (value: number): string => ALPHABET.charAt(value & 63);
  let output = '';
  let index = 0;
  for (; index + 2 < bytes.length; index += 3) {
    const a = bytes[index] as number;
    const b = bytes[index + 1] as number;
    const c = bytes[index + 2] as number;
    const triple = (a << 16) | (b << 8) | c;
    output += at(triple >> 18) + at(triple >> 12) + at(triple >> 6) + at(triple);
  }
  const remaining = bytes.length - index;
  if (remaining === 1) {
    const a = bytes[index] as number;
    const triple = a << 16;
    output += at(triple >> 18) + at(triple >> 12);
  } else if (remaining === 2) {
    const a = bytes[index] as number;
    const b = bytes[index + 1] as number;
    const triple = (a << 16) | (b << 8);
    output += at(triple >> 18) + at(triple >> 12) + at(triple >> 6);
  }
  return output;
}

/**
 * Decodes a URL-safe base64 string (with or without padding) back to bytes.
 *
 * @param text - The base64url string to decode.
 * @returns The decoded bytes.
 * @throws KrikosError `ERR_INVALID_INPUT` when the text contains a character outside the
 *   base64url alphabet or has an impossible length.
 */
export function decodeBase64Url(text: string): Uint8Array {
  const stripped = text.replace(/=+$/, '');
  const length = stripped.length;
  if (length % 4 === 1) {
    throw KrikosError.invalid('invalid base64url length.');
  }
  const byteLength = Math.floor((length * 3) / 4);
  const out = new Uint8Array(byteLength);
  let outIndex = 0;
  let buffer = 0;
  let bits = 0;
  for (let index = 0; index < length; index += 1) {
    const code = stripped.charCodeAt(index);
    const value = code < 128 ? LOOKUP[code] : -1;
    if (value === undefined || value < 0) {
      throw KrikosError.invalid('invalid base64url character.');
    }
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIndex] = (buffer >> bits) & 0xff;
      outIndex += 1;
    }
  }
  return out;
}

/** Encodes a UTF-8 string to bytes without depending on `TextEncoder` being a global type import. */
export function utf8ToBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
