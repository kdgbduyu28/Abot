import '../platform/setup';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, router, usePathname } from 'expo-router';
import type { ErrorBoundaryProps } from 'expo-router';
import { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { Platform, Pressable, Text, useColorScheme, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Announcer } from '../components/Announcer';
import { useKeepFocus } from '../components/focus';
import { setLang, t } from '../i18n';
import { onSharedFiles, takeSharedFiles } from '../platform';
import { useSettings } from '../store/settings';
import { useShared } from '../store/shared';
import { installErrorReporting, reportError } from '../lib/report';
import { resolveScheme } from '../lib/scheme';
import { C, setScheme } from '../theme';

installErrorReporting();

export default function RootLayout() {
  const system = useColorScheme();
  const pref = useSettings((s) => s.theme);
  const lang = useSettings((s) => s.lang);
  // Web hydrates statically rendered (light) HTML; switch to the real scheme after
  // that, and the keyed tree below remounts with the right colors.
  const [hydrated, setHydrated] = useState(Platform.OS !== 'web');
  useEffect(() => setHydrated(true), []);
  const scheme = resolveScheme(pref, system, hydrated);
  setScheme(scheme);
  setLang(lang);
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  // Android share sheet: queue the files and open the send screen. If a share is
  // already running they wait there until it stops.
  useEffect(() => {
    // A share that launches the app already opens on "/", so only later ones navigate.
    useShared.getState().add(takeSharedFiles());
    return onSharedFiles((files) => {
      if (!files.length) return;
      useShared.getState().add(files);
      router.navigate('/');
    });
  }, []);

  // The page behind the app (overscroll, browser chrome) follows the in-app theme too.
  useEffect(() => {
    if (Platform.OS === 'web' && hydrated) document.body.style.backgroundColor = C.bg;
  }, [scheme, hydrated]);

  // Changing the theme or language rebuilds the tree below, including the button just pressed.
  useKeepFocus(`${scheme}-${lang}`);

  // expo-router leaves the page title alone, so it is set here.
  const pathname = usePathname();
  useEffect(() => {
    if (Platform.OS === 'web') document.title = `Abot · ${pathname === '/r' ? t('Receive files') : t('Send files')}`;
  }, [pathname, lang]);

  // Screen readers pick their voice from the page language.
  useEffect(() => {
    if (Platform.OS === 'web') document.documentElement.lang = lang;
  }, [lang]);

  const navTheme = { ...base, colors: { ...base.colors, primary: C.primary, background: C.bg, card: C.card, text: C.text, border: C.line } };

  // Theme/language changes re-render via the key; the sender's engine lives in a module, so it survives.
  return (
    <SafeAreaProvider>
      <ThemeProvider value={navTheme}>
        <View key={`${scheme}-${lang}`} style={{ flex: 1, backgroundColor: C.bg }}>
          <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: C.bg } }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="r" />
          </Stack>
        </View>
        <Announcer />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

/** Shown instead of the app when a screen throws while rendering. Uses the palette and
 *  language the layout last set, since the providers above it are gone at this point. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  useEffect(() => reportError(error), [error]);
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: C.bg }}>
      <Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: '700', color: C.text, textAlign: 'center' }}>
        {t('Something went wrong')}
      </Text>
      <Text style={{ marginTop: 8, fontSize: 15, color: C.muted, textAlign: 'center', maxWidth: 360 }}>
        {t('This screen hit an error. Try again, and if it keeps happening, restart the app.')}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => void retry()}
        style={({ pressed }) => ({ marginTop: 20, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 999, backgroundColor: C.primary, opacity: pressed ? 0.85 : 1 })}
      >
        <Text style={{ color: C.onPrimary, fontSize: 16, fontWeight: '600' }}>{t('Retry')}</Text>
      </Pressable>
    </View>
  );
}
