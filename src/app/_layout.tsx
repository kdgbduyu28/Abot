import '../platform/setup';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { View, useColorScheme } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { setLang } from '../i18n';
import { useSettings } from '../store/settings';
import { C, Scheme, setScheme } from '../theme';

export default function RootLayout() {
  const system = useColorScheme();
  const pref = useSettings((s) => s.theme);
  const lang = useSettings((s) => s.lang);
  const scheme: Scheme = pref === 'system' ? (system === 'dark' ? 'dark' : 'light') : pref;
  setScheme(scheme);
  setLang(lang);
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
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
