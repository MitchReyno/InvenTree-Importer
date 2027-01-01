import { parseCookie, stringifySetCookie } from 'cookie'

/** A session ID, and the value that ties a sign-in to its browser: 256 random bits. */
export const COOKIE_VALUE = /^[A-Za-z0-9_-]{43}$/

/** Cookies aren't separated by port, so apps on one host's ports share these names. */
export type CookieName = 'intake_session' | 'intake_login'

const isHttps = (publicOrigin: string) => publicOrigin.startsWith('https:')

/** `__Host-` makes the browser refuse the cookie from another host or over plain HTTP. */
const nameAt = (name: CookieName, publicOrigin: string) =>
  isHttps(publicOrigin) ? `__Host-${name}` : name

/** The cookie's value when it is one this server could have set. */
export function readCookie(header: string | undefined, name: CookieName, publicOrigin: string) {
  const value = header ? parseCookie(header)[nameAt(name, publicOrigin)] : undefined
  return value !== undefined && COOKIE_VALUE.test(value) ? value : undefined
}

/**
 * `Lax`, because the return from InvenTree is a navigation started by another site, which `Strict`
 * would send without the cookie. `maxAge` is in seconds; without one it lasts for the browser session.
 */
export function setCookie(
  name: CookieName,
  value: string,
  publicOrigin: string,
  maxAge: number | undefined,
) {
  return stringifySetCookie({
    name: nameAt(name, publicOrigin),
    value,
    httpOnly: true,
    path: '/',
    sameSite: 'lax',
    secure: isHttps(publicOrigin),
    ...(maxAge === undefined ? {} : { maxAge }),
  })
}

export const clearCookie = (name: CookieName, publicOrigin: string) =>
  setCookie(name, '', publicOrigin, 0)
