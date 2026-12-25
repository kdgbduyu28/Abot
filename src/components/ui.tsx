import type { ReactNode } from 'react';
import { Platform, Pressable, Text, View, type ViewStyle } from 'react-native';
import { t, getLang } from '../i18n';
import { useSettings } from '../store/settings';
import { C, MAX_WIDTH, RADIUS, themed } from '../theme';
import { VIEW_HEADING } from './focus';

/** Props React Native's types don't know but react-native-web passes to the page. */
const web = (props: Record<string, unknown>) => (Platform.OS === 'web' ? props : null);

export function Page({ children }: { children: ReactNode }) {
  return (
    <View style={s.page}>
      <View role="main" style={s.column}>
        {children}
      </View>
    </View>
  );
}

/** `view` marks the one heading that names the current view: focus moves there when it's lost. */
export function Heading({ children, big, view }: { children: ReactNode; big?: boolean; view?: boolean }) {
  return (
    <Text accessibilityRole="header" style={big ? s.h1 : s.h2} {...web({ 'aria-level': 2, ...(view && { id: VIEW_HEADING, tabIndex: -1 }) })}>
      {children}
    </Text>
  );
}

export function Checkbox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      aria-checked={checked}
      onPress={() => onChange(!checked)}
      style={s.row}
      // react-native-web only toggles on Enter; checkboxes are expected to use Space.
      {...web({
        onKeyDown: (e: { key: string; preventDefault(): void }) => {
          if (e.key !== ' ') return;
          e.preventDefault();
          onChange(!checked);
        },
      })}
    >
      <Text style={s.body}>
        {checked ? '☑' : '☐'} {label}
      </Text>
    </Pressable>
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
        <Chip id="change-theme" label={themeLabel} onPress={() => set({ theme: nextTheme })} name={t('Change theme')} />
        <Chip id="change-language" label={getLang() === 'en' ? 'Filipino' : 'English'} onPress={() => set({ lang: getLang() === 'en' ? 'fil' : 'en' })} name={t('Change language')} />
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
  id,
}: {
  label: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  id?: string;
}) {
  return (
    <Pressable
      id={id}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.btn, kind === 'primary' ? s.btnPrimary : kind === 'danger' ? s.btnDanger : s.btnSecondary, (pressed || disabled) && { opacity: disabled ? 0.5 : 0.85 }]}
    >
      <Text style={[s.btnText, kind === 'secondary' && { color: C.text }]}>{label}</Text>
    </Pressable>
  );
}

/** `name` says what the chip changes; `label` alone ("Auto") means little when read aloud. */
export function Chip({ id, label, onPress, name }: { id: string; label: string; onPress: () => void; name: string }) {
  return (
    <Pressable id={id} accessibilityRole="button" accessibilityLabel={`${name}: ${label}`} onPress={onPress} style={s.chip}>
      <Text style={s.chipText}>{label}</Text>
    </Pressable>
  );
}

export function Progress({ value, label }: { value: number; label: string }) {
  return (
    <View style={s.track} accessibilityRole="progressbar" accessibilityLabel={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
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
  remove: { minWidth: 24, minHeight: 24, alignItems: 'center' as const, justifyContent: 'center' as const },
  input: { borderWidth: 1, borderColor: C.faint, borderRadius: 10, padding: 12, fontSize: 18, color: C.text, backgroundColor: C.surface, letterSpacing: 4 },
  fileRow: { flexDirection: 'row' as const, justifyContent: 'space-between' as const, gap: 12, alignItems: 'center' as const },
}));
