import { describe, expect, it } from 'vitest';
import { combineKeys, fnv1a64, shortId } from '../../src/stats/hash.js';

describe('fnv1a64', () => {
  it('is deterministic and fixed-width', () => {
    const a = fnv1a64('agent:billing');
    const b = fnv1a64('agent:billing');
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });

  it('separates distinct inputs', () => {
    expect(fnv1a64('a')).not.toBe(fnv1a64('b'));
    expect(fnv1a64('')).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('combineKeys', () => {
  it('disambiguates part boundaries', () => {
    expect(combineKeys(['ab', 'c'])).not.toBe(combineKeys(['a', 'bc']));
  });

  it('is order sensitive', () => {
    expect(combineKeys(['x', 'y'])).not.toBe(combineKeys(['y', 'x']));
  });
});

describe('shortId', () => {
  it('is deterministic per counter and salt', () => {
    expect(shortId(1, 'seed')).toBe(shortId(1, 'seed'));
    expect(shortId(1, 'seed')).not.toBe(shortId(2, 'seed'));
    expect(shortId(1, 'seed')).not.toBe(shortId(1, 'other'));
  });

  it('emits base36', () => {
    expect(shortId(42, 's')).toMatch(/^[0-9a-z]+$/);
  });
});
