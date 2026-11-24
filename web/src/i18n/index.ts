/**
 * Translations. The English text written at each call site is the key:
 * `t('Start')`, `t('{count} changes', { count, defaultValue_one: '{count} change' })`,
 * `t('Done', { context: 'step' })`. English needs no file; a missing
 * translation shows the key, so English always works.
 *
 * Traditional Chinese is ./locales/zh-TW.json, mapping English text to the
 * translation (keys with a context are `<English>_<context>`), loaded only
 * when it is used. Messages from the manager ({key, args}) go through the
 * same file (src/api/messages.ts lists them).
 */
import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import { detectLanguage, isLanguage, languages, type Language } from './language'
import { markValue, resolveValueMarks, spacesBesideLatin } from './spacing'

export { languages, type Language }

export const productName = 'Vault for iCloud'
export const sourceLanguage: Language = 'en'

type Catalog = Record<string, string>

const loadChinese = () => import('./locales/zh-TW.json').then((module) => module.default as Catalog)

/** The language for this page: QTS's, else the browser's, else English. */
export function initialLanguage(): Language {
  return detectLanguage(typeof document === 'undefined' ? '' : document.cookie, navigator.languages)
}

let loading: Promise<void> | null = null

/** Loads a language's translations once (English needs none). */
export function loadLanguage(language: Language): Promise<void> {
  if (language === sourceLanguage || i18n.hasResourceBundle(language, 'translation')) {
    return Promise.resolve()
  }
  loading ??= loadChinese().then((catalog) => {
    i18n.addResourceBundle(language, 'translation', catalog)
  })
  return loading
}

/** Shows the page in a language, loading its translations first. */
export async function switchLanguage(language: Language): Promise<void> {
  await loadLanguage(language)
  if (i18n.language !== language) await i18n.changeLanguage(language)
}

/** The language the page shows now. */
export function currentLanguage(): Language {
  return isLanguage(i18n.language) ? i18n.language : sourceLanguage
}

const valueSpacing = {
  type: 'postProcessor',
  name: 'valueSpacing',
  process(
    value: string,
    _key: string | string[],
    options: { lng?: string },
    translator: { language?: string },
  ) {
    return resolveValueMarks(
      value,
      spacesBesideLatin(options.lng ?? translator.language ?? sourceLanguage),
    )
  },
} as const

void i18n
  .use(initReactI18next)
  .use(valueSpacing)
  .init({
    resources: {},
    // English first; the chosen language is loaded and switched to before the first render.
    lng: sourceLanguage,
    // A missing translation shows the English key itself.
    fallbackLng: false,
    supportedLngs: [...languages],
    keySeparator: false,
    nsSeparator: false,
    returnEmptyString: false,
    returnNull: false,
    // Every filled-in value is marked, and the marks become a space or nothing
    // by the characters around them (spacing.ts). React escapes the text itself.
    interpolation: { prefix: '{', suffix: '}', escapeValue: true, escape: markValue },
    postProcess: [valueSpacing.name],
    react: { useSuspense: false },
  })

function applyDocumentLanguage(language: string): void {
  if (typeof document !== 'undefined') document.documentElement.lang = language
}
i18n.on('languageChanged', applyDocumentLanguage)

export default i18n
