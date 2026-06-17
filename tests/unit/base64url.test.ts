import { describe, expect, it } from 'vitest';
import { KrikosError } from '../../src/errors.js';
import { decodeBase64Url, encodeBase64Url, utf8ToBytes } from '../../src/identity/base64url.js';

describe('base64url', () => {
  it('round-trips arbitrary byte lengths', () => {
    for (let length = 0; length <= 40; length += 1) {
      const bytes = new Uint8Array(length);
      for (let index = 0; index < length; index += 1) {
        bytes[index] = (index * 37 + 11) & 0xff;
      }
      const encoded = encodeBase64Url(bytes);
      expect(encoded).not.toContain('+');
      expect(encoded).not.toContain('/');
      expect(encoded).not.toContain('=');
      expect([...decodeBase64Url(encoded)]).toEqual([...bytes]);
    }
  });

  it('round-trips utf-8 text', () => {
    const text = 'agent:billing-reconciler@/invoices/*';
    const encoded = encodeBase64Url(utf8ToBytes(text));
    expect(new TextDecoder().decode(decodeBase64Url(encoded))).toBe(text);
  });

  it('tolerates padding on decode', () => {
    const bytes = utf8ToBytes('hello');
    const encoded = encodeBase64Url(bytes);
    expect([...decodeBase64Url(`${encoded}===`)]).toEqual([...bytes]);
  });

  it('rejects an impossible length', () => {
    expect(() => decodeBase64Url('A')).toThrow(KrikosError);
  });

  it('rejects a non-alphabet character', () => {
    expect(() => decodeBase64Url('ab*c')).toThrow(KrikosError);
  });
});
