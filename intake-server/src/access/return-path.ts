import { MAX_RETURN_PATH_LENGTH } from '@invimport/contracts'

/** Stands in for the app's origin; only a path that stays on it is this app's. */
const BASE = 'https://app.invalid'

/**
 * A page of this app, spelled as the browser would resolve it, or undefined for anything else. A
 * browser reads `//host` and `/\host` as another site, so the resolved address decides.
 */
export function appPath(requested: string): string | undefined {
  if (!requested.startsWith('/') || !URL.canParse(requested, BASE)) {
    return undefined
  }
  const url = new URL(requested, BASE)
  const page = url.origin === BASE && !url.pathname.startsWith('//')
  if (!page || /^\/api(\/|$)/i.test(url.pathname)) {
    return undefined
  }
  // Encoding can lengthen it.
  const path = `${url.pathname}${url.search}${url.hash}`
  return path.length > MAX_RETURN_PATH_LENGTH ? undefined : path
}
