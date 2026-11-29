import type { ThemePref } from '../store/settings';

export type Scheme = 'light' | 'dark';

/**
 * The color scheme to render. The web build is statically rendered with no
 * system scheme or saved settings, so the HTML is always light. Until the page
 * has hydrated, render light too: React keeps the server's style attributes on
 * hydration, so a different first render would leave light backgrounds behind.
 */
export function resolveScheme(pref: ThemePref, system: string | null | undefined, hydrated: boolean): Scheme {
  if (!hydrated) return 'light';
  if (pref === 'system') return system === 'dark' ? 'dark' : 'light';
  return pref;
}
