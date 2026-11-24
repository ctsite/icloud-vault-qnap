// Sets the language and the colour scheme before the first paint, so that the
// system's Chinese fonts pick Traditional glyphs and nothing flashes. A file
// of its own because the Content-Security-Policy forbids inline scripts.
// src/i18n/language.ts makes the same choice (a unit test compares them).
;(function () {
  var root = document.documentElement
  var scheme = window.matchMedia('(prefers-color-scheme: dark)')
  function applyScheme() {
    root.classList.toggle('dark', scheme.matches)
    root.style.colorScheme = scheme.matches ? 'dark' : 'light'
  }
  applyScheme()
  // The page follows the system's light or dark setting while it is open.
  scheme.addEventListener('change', applyScheme)

  // QTS's own language (its desktop writes the nas_lang cookie), else the
  // browser's: Traditional Chinese or English.
  var language = null
  var match = /(?:^|;\s*)nas_lang=([^;]*)/.exec(document.cookie || '')
  if (match && match[1]) {
    language = match[1].toUpperCase() === 'TCH' ? 'zh-TW' : 'en'
  } else {
    var tags =
      navigator.languages && navigator.languages.length
        ? navigator.languages
        : [navigator.language || '']
    for (var i = 0; i < tags.length && !language; i++) {
      var tag = String(tags[i]).toLowerCase()
      if (/^zh-(hant|tw|hk|mo)\b/.test(tag)) language = 'zh-TW'
      else if (/^en\b/.test(tag)) language = 'en'
    }
  }
  root.lang = language || 'en'
})()
