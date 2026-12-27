/**
 * Text in a provenance file can come from a page someone wrote to be read by an agent. It is kept
 * short, visible and free of credentials, whoever wrote it.
 */

/** The most characters of each sort of text. */
export const TEXT_LIMITS = { value: 2000, url: 512, name: 256 } as const

/** Control characters, and those that hide or reorder what a reader sees; a value keeps its lines. */
const UNSEEN = /(?![\n\t])[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}\u2028\u2029]/gu

export interface BoundedText {
  text: string
  /** It was longer, and ends in `…`. */
  cut: boolean
}

export function boundedText(value: string, limit: number): BoundedText {
  const seen = [...value.replace(UNSEEN, '')]
  return seen.length <= limit
    ? { text: seen.join(''), cut: false }
    : { text: `${seen.slice(0, limit - 1).join('')}…`, cut: true }
}

/** One line, for a name, title or label. */
export function boundedName(value: string) {
  return boundedText(value.replace(/\s+/g, ' ').trim(), TEXT_LIMITS.name).text
}

const CREDENTIAL_NAME =
  /(^|[-_.])(sig|signature|hmac|access|token|key|apikey|secret|password|passwd|pwd|auth|authorization|credential|credentials|session|sid|jwt|code|policy|expires)([-_.]|$)|^x-(amz|goog|ms)-|token$|apikey$|sessionid$/i
/** Long enough to be a credential, with no spaces a search or title would have. */
const OPAQUE_VALUE = /^[A-Za-z0-9_\-+/=.~%]{24,}$/

export interface SafeUrl {
  url: string
  cut?: true
  /** Its query may have held a credential. */
  query_left_out?: true
}

/** A page's address with no user or fragment, or null for one that isn't a web address. */
export function safeUrl(value: string): SafeUrl | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null
  }
  url.username = ''
  url.password = ''
  url.hash = ''
  const secret = [...url.searchParams].some(
    ([name, item]) =>
      // One with no `=` is a name and no value.
      CREDENTIAL_NAME.test(name) || OPAQUE_VALUE.test(name) || OPAQUE_VALUE.test(item),
  )
  if (secret) {
    url.search = ''
  }
  const { text, cut } = boundedText(url.toString(), TEXT_LIMITS.url)
  return {
    url: text,
    ...(cut ? { cut: true as const } : {}),
    ...(secret ? { query_left_out: true as const } : {}),
  }
}
