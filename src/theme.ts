import { createTheme } from '@kdgbduyu28/rn-kit/theme';

export type { Scheme } from './lib/scheme';

const shared = {
  primary: '#0F766E',
  primaryBright: '#14B8A6',
  accent: '#F97316',
  good: '#15803D',
  warn: '#B45309',
  bad: '#B91C1C',
  grad: ['#0F766E', '#14B8A6'] as const,
  /** Text and icons on brand-colored backgrounds. */
  onColor: '#FFFFFF',
};

const light = {
  ...shared,
  primarySoft: '#CCFBF1',
  /** Header bars and hero (always dark enough for white text). */
  brand: '#0F766E',
  /** Text on a primary-colored fill. */
  onPrimary: '#FFFFFF',
  accentSoft: '#FFEDD5',
  goodSoft: '#DCFCE7',
  warnSoft: '#FEF3C7',
  bg: '#F0FDFA',
  card: '#FFFFFF',
  surface: '#F0FDFA',
  text: '#0F172A',
  muted: '#64748B',
  faint: '#7C8798',
  line: '#E2E8F0',
  overlay: 'rgba(15,23,42,0.5)',
  link: '#0F766E',
};

export type Palette = typeof light;

const dark: Palette = {
  ...shared,
  primary: '#2DD4BF',
  primarySoft: '#0B2E2B',
  brand: '#134E4A',
  onPrimary: '#06121F',
  accentSoft: '#3A2210',
  goodSoft: '#0F2A1A',
  warnSoft: '#33260C',
  good: '#4ADE80',
  warn: '#FBBF24',
  bad: '#F87171',
  bg: '#0B1220',
  card: '#131C2E',
  surface: '#1C2740',
  text: '#E2E8F0',
  muted: '#94A3B8',
  faint: '#7C8BA1',
  line: '#22304A',
  overlay: 'rgba(0,0,0,0.65)',
  link: '#5EEAD4',
};

/**
 * The active palette (`C`), StyleSheets built once per scheme (`themed`, in place of
 * StyleSheet.create) and the scheme switch. Call `setScheme` before rendering; the root
 * layout keys the tree on the scheme so every screen re-renders with it.
 */
export const { C, themed, setScheme, getScheme } = createTheme<Palette>({ light, dark });

export const MAX_WIDTH = 720;
export const RADIUS = 14;
