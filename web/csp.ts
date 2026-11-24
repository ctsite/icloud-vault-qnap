/**
 * The page's own Content-Security-Policy, written into index.html as a
 * <meta> element by the build. QTS's web server sends the package's header
 * policy as well (`apachePolicy`, see docs/api.md, "Security headers"), and a
 * browser enforces both, so this one only narrows it.
 *
 * - Scripts and styles come from files of this origin; no inline script.
 * - <style> elements are allowed: Radix's scroll lock inserts one whose
 *   content depends on the scrollbar width. Style attributes in markup stay
 *   blocked; React and the positioning code set styles through the CSSOM,
 *   which the policy does not cover.
 * - `worker-src` is for the mock API's service worker in the test build.
 * - `frame-ancestors` cannot be set in a <meta> element; the header does it.
 */
export const pagePolicy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-elem 'self' 'unsafe-inline'",
  "style-src-attr 'none'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

/** The header the package's Apache configuration sends with every page file. */
export const apachePolicy = [
  "default-src 'self'",
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ')
