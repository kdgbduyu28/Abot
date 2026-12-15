import { createI18n } from '@kdgbduyu28/rn-kit/i18n';
import { fil } from './fil';

export type { Lang } from '@kdgbduyu28/rn-kit/i18n';

/**
 * Translate by English text; untranslated strings fall back to English and `{name}`
 * placeholders are filled from `vars`. The root layout keys the tree on the language
 * so every screen re-renders after `setLang`.
 */
export const { t, setLang, getLang } = createI18n(fil);
