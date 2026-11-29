import '../platform/setup';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, router } from 'expo-router';
import { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { Platform, View, useColorScheme } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { setLang } from '../i18n';
import { onSharedFiles, takeSharedFiles } from '../platform';
import { useSettings } from '../store/settings';
import { useShared } from '../store/shared';
import { resolveScheme } from '../lib/scheme';
import { C, setScheme } from '../theme';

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

  const navTheme = { ...base, colors: { ...base.colors, primary: C.primary, background: C.bg, card: C.card, text: C.text, border: C.line } };

  // Theme/language changes re-render via the key; the sender's engine lives in a module, so it survives.
  return (
    <SafeAreaProvider>
      <ThemeProvider value={navTheme}>
        <View key={`${scheme}-${lang}`} style={{ flex: 1, backgroundColor: C.bg }}>
          <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: C.bg } }} />
        </View>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
