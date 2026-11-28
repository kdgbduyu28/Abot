import type { ReactNode } from 'react';
import { Pressable, Text, View, type ViewStyle } from 'react-native';
import { t, getLang } from '../i18n';
import { useSettings } from '../store/settings';
import { C, MAX_WIDTH, RADIUS, themed } from '../theme';

export function Page({ children }: { children: ReactNode }) {
  return (
    <View style={s.page}>
      <View style={s.column}>{children}</View>
    </View>
  );
}

export function Header() {
  const theme = useSettings((x) => x.theme);
  const set = useSettings((x) => x.set);
  const nextTheme = theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system';
  const themeLabel = theme === 'system' ? t('Auto') : theme === 'light' ? t('Light') : t('Dark');
  return (
    <View style={s.header}>
      <Text style={s.logo} accessibilityRole="header">
        Abot
      </Text>
      <View style={s.row}>
        <Chip label={themeLabel} onPress={() => set({ theme: nextTheme })} hint={t('Change theme')} />
        <Chip label={getLang() === 'en' ? 'Filipino' : 'English'} onPress={() => set({ lang: getLang() === 'en' ? 'fil' : 'en' })} hint={t('Change language')} />
      </View>
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[s.card, style]}>{children}</View>;
}

export function Button({
  label,
  onPress,
  kind = 'primary',
  disabled,
}: {
  label: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.btn, kind === 'primary' ? s.btnPrimary : kind === 'danger' ? s.btnDanger : s.btnSecondary, (pressed || disabled) && { opacity: disabled ? 0.5 : 0.85 }]}
    >
      <Text style={[s.btnText, kind === 'secondary' && { color: C.text }]}>{label}</Text>
    </Pressable>
  );
}

export function Chip({ label, onPress, hint }: { label: string; onPress: () => void; hint?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityHint={hint} onPress={onPress} style={s.chip}>
      <Text style={s.chipText}>{label}</Text>
    </Pressable>
  );
}

export function Progress({ value }: { value: number }) {
  return (
    <View style={s.track} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: value }}>
      <View style={[s.fill, { width: `${value}%` }]} />
    </View>
  );
}

export function Notice({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' | 'bad' }) {
  const bg = tone === 'info' ? C.primarySoft : tone === 'warn' ? C.warnSoft : C.accentSoft;
  const fg = tone === 'info' ? C.primary : tone === 'warn' ? C.warn : C.bad;
  return (
    <View style={[s.notice, { backgroundColor: bg }]}>
      <Text style={[s.noticeText, { color: fg }]}>{children}</Text>
    </View>
  );
}

export const s = themed(() => ({
  page: { flex: 1, backgroundColor: C.bg, alignItems: 'center' as const },
  column: { width: '100%' as const, maxWidth: MAX_WIDTH, padding: 20, gap: 16 },
  header: { flexDirection: 'row' as const, justifyContent: 'space-between' as const, alignItems: 'center' as const },
  logo: { fontSize: 28, fontWeight: '800' as const, color: C.primary, letterSpacing: -0.5 },
  row: { flexDirection: 'row' as const, gap: 8, alignItems: 'center' as const, flexWrap: 'wrap' as const },
  card: { backgroundColor: C.card, borderRadius: RADIUS, padding: 18, gap: 12, borderWidth: 1, borderColor: C.line },
  h1: { fontSize: 26, fontWeight: '800' as const, color: C.text },
  h2: { fontSize: 18, fontWeight: '700' as const, color: C.text },
  body: { fontSize: 15, color: C.text, lineHeight: 22 },
  muted: { fontSize: 14, color: C.muted, lineHeight: 20 },
  mono: { fontSize: 13, color: C.muted, fontFamily: 'monospace' },
  btn: { paddingVertical: 14, paddingHorizontal: 18, borderRadius: 12, alignItems: 'center' as const },
  btnPrimary: { backgroundColor: C.primary },
  btnSecondary: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.line },
  btnDanger: { backgroundColor: C.bad },
  btnText: { color: C.onPrimary, fontWeight: '700' as const, fontSize: 16 },
  chip: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: 999, backgroundColor: C.surface, borderWidth: 1, borderColor: C.line },
  chipText: { color: C.text, fontSize: 13, fontWeight: '600' as const },
  track: { height: 8, borderRadius: 4, backgroundColor: C.surface, overflow: 'hidden' as const },
  fill: { height: 8, backgroundColor: C.primary },
  notice: { borderRadius: 12, padding: 12 },
  noticeText: { fontSize: 14, fontWeight: '600' as const, lineHeight: 20 },
  input: { borderWidth: 1, borderColor: C.line, borderRadius: 10, padding: 12, fontSize: 18, color: C.text, backgroundColor: C.surface, letterSpacing: 4 },
  fileRow: { flexDirection: 'row' as const, justifyContent: 'space-between' as const, gap: 12, alignItems: 'center' as const },
}));
