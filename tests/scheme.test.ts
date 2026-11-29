import { describe, expect, it } from 'vitest';
import { resolveScheme } from '../src/lib/scheme';

describe('resolveScheme', () => {
  it('matches the statically rendered HTML (light) until the page has hydrated', () => {
    expect(resolveScheme('system', 'dark', false)).toBe('light');
    expect(resolveScheme('dark', 'dark', false)).toBe('light');
  });

  it('follows the system scheme on Auto once hydrated', () => {
    expect(resolveScheme('system', 'dark', true)).toBe('dark');
    expect(resolveScheme('system', 'light', true)).toBe('light');
    expect(resolveScheme('system', null, true)).toBe('light');
  });

  it('uses the chosen scheme on Light or Dark once hydrated', () => {
    expect(resolveScheme('dark', 'light', true)).toBe('dark');
    expect(resolveScheme('light', 'dark', true)).toBe('light');
  });
});
