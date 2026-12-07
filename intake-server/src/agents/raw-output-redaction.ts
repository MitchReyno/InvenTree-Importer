/** A value the recorder knows is secret, with the name its placeholder shows. */
export interface KnownSecret {
  value: string
  label: string
}

/** Base64 runs at least this long are image or file data, replaced by their size. */
export const BASE64_MIN_BYTES = 2048
/** Environment values shorter than this are too common to redact without mangling the text. */
export const SECRET_ENV_MIN_LENGTH = 8
/** Environment names that mark a value as a credential. */
const SECRET_ENV_NAME = /TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL/i

interface Pattern {
  pattern: RegExp
  label: string
  /** Keeps the matched `Bearer` word in front of the placeholder. */
  bearer?: boolean
}

/**
 * Credential shapes caught without knowing the value. Every token the app accepts matches the
 * `sk-ant-` rule, so a Claude token saved during a turn is caught even if no read saw it. No
 * pattern needs a word boundary before it, so no preceding character can hide a credential; a
 * rare word that happens to end in one is redacted too.
 */
const PATTERNS: readonly Pattern[] = [
  { pattern: /sk-ant-[A-Za-z0-9_-]{10,}/g, label: 'anthropic key' },
  { pattern: /sk-[A-Za-z0-9_-]{16,}/g, label: 'api key' },
  { pattern: /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, label: 'bearer', bearer: true },
]
// JSON Web Tokens are found by `jwtSpans`: as a regex, a long run with many `eyJ` starts and
// no dot backtracks from each start, which is quadratic.

/** One stretch of text to replace, from a known value, a credential pattern or base64. */
interface SecretSpan {
  start: number
  end: number
  /** 2 for a known value, 1 for a pattern, 0 for base64; overlapping spans take the highest. */
  rank: number
  label: string
  /** Where a `Bearer` word starts the span, its length, so it is kept. */
  bearerWord: number
}

/** Spans sorted by start, with overlapping or touching ones merged into one. */
function mergeSpans(found: SecretSpan[]) {
  found.sort((a, b) => a.start - b.start || b.end - a.end)
  const merged: SecretSpan[] = []
  for (const span of found) {
    const last = merged.at(-1)
    if (!last || span.start >= last.end) {
      merged.push({ ...span })
      continue
    }
    last.end = Math.max(last.end, span.end)
    if (span.rank > last.rank) {
      last.rank = span.rank
      last.label = span.label
    }
    if (span.start === last.start) {
      last.bearerWord = Math.max(last.bearerWord, span.bearerWord)
    }
  }
  return merged
}

/** Characters of a base64 or base64url run. */
const BASE64_CHAR = /[A-Za-z0-9+/_-]/

/** Base64 runs of at least `BASE64_MIN_BYTES`, with up to two `=` after, found in one pass. */
function base64Runs(text: string) {
  const runs: [number, number][] = []
  let start = -1
  for (let index = 0; index <= text.length; index += 1) {
    if (index < text.length && BASE64_CHAR.test(text[index]!)) {
      if (start === -1) {
        start = index
      }
      continue
    }
    if (start !== -1 && index - start >= BASE64_MIN_BYTES) {
      let end = index
      while (end < text.length && end - index < 2 && text[end] === '=') {
        end += 1
      }
      runs.push([start, end])
    }
    start = -1
  }
  return runs
}

/** Secret-named environment values long enough to redact, each labelled with its name. */
export function environmentSecrets(env: NodeJS.ProcessEnv): KnownSecret[] {
  const secrets: KnownSecret[] = []
  for (const [name, value] of Object.entries(env)) {
    if (
      value !== undefined &&
      value.length >= SECRET_ENV_MIN_LENGTH &&
      SECRET_ENV_NAME.test(name)
    ) {
      secrets.push({ value, label: name })
    }
  }
  return secrets
}

/** Undoes `\uXXXX` and `\/` escapes in text kept as written, so redaction sees the characters. */
/**
 * Text with each JSON whitespace escape (`\t`, `\n`, `\r`, `\b`, `\f`) and each ANSI control
 * sequence read as spaces of the same length, so a pattern match in it has the same position in
 * the text, and a credential written just after an escaped tab or a colour code still starts at
 * a word boundary.
 */
function boundaryView(text: string) {
  return text
    .replace(/\\[tnrbf]/g, '  ')
    .replace(ANSI_SEQUENCE, (sequence) => ' '.repeat(sequence.length))
}

/**
 * An ANSI control sequence, such as a colour code: escape, `[`, then the parameter, intermediate
 * and final byte ranges of ECMA-48, so colon-form colours match too.
 */
const ANSI_SEQUENCE = /\u001b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/g

/** The most layers of escapes undone before text counts as too deeply escaped to inspect. */
export const ESCAPE_LAYERS = 4

/**
 * Text with `\uXXXX` and `\/` escapes undone until none remain: the one form every check reads
 * and the record keeps. Undefined past `ESCAPE_LAYERS` layers.
 */
export function decodedFully(text: string): string | undefined {
  let current = text
  for (let layer = 0; layer <= ESCAPE_LAYERS; layer += 1) {
    const next = unescapeJson(current)
    if (next === current) {
      return current
    }
    current = next
  }
  return undefined
}

/** The fixed marker for text escaped more deeply than redaction inspects. */
export function tooDeeplyEscaped(text: string) {
  return `[raw-output: too deeply escaped, ${new TextEncoder().encode(text).byteLength} bytes]`
}

export function unescapeJson(text: string) {
  return text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\\//g, '/')
}

const JWT_PART = /[A-Za-z0-9_-]+/g
/** The shortest header a JSON Web Token can have: `eyJ` and eight more characters. */
const JWT_HEADER_MIN = 11
const JWT_PAYLOAD_MIN = 8

/**
 * JSON Web Tokens as `[start, end)`: a header starting `eyJ` at a word start, a dot, a payload
 * of at least 8 characters, a dot and a signature, which may be empty. One pass over the text:
 * each run of token characters is read once, and its header start searched at most once.
 */
export function jwtSpans(text: string): Array<[number, number]> {
  const runs = [...text.matchAll(JWT_PART)].map((m) => [m.index, m.index + m[0].length] as const)
  const spans: Array<[number, number]> = []
  for (let index = 0; index + 1 < runs.length; index += 1) {
    const [start, end] = runs[index]!
    const payload = runs[index + 1]!

    const joined = (left: number, right: number) => text[left] === '.' && right === left + 1

    if (!joined(end, payload[0]) || payload[1] - payload[0] < JWT_PAYLOAD_MIN) {
      continue
    }
    if (text[payload[1]] !== '.') {
      continue
    }
    const run = text.slice(start, end)
    let at = run.indexOf('eyJ')
    while (at !== -1 && at > 0 && run[at - 1] !== '-') {
      at = run.indexOf('eyJ', at + 1)
    }
    if (at === -1 || start + at + JWT_HEADER_MIN > end) {
      continue
    }
    const header = start + at
    const signature = runs[index + 2]
    const signed = signature && joined(payload[1], signature[0])
    spans.push([header, signed ? signature[1] : payload[1] + 1])
    index += signed ? 2 : 1
  }
  return spans
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The forms a value can take in printed text: as is, and escaped inside a JSON string. */
function printedForms(value: string) {
  const escaped = JSON.stringify(value).slice(1, -1)
  return escaped === value ? [value] : [value, escaped]
}

/**
 * Redacts known secrets, credential patterns, long base64 runs and the home directory prefix.
 * Counts each replacement. Overlapping matches, of any kind, are replaced as one span.
 */
export class Redactor {
  private secrets: KnownSecret[] = []
  private labels = new Map<string, string>()
  replacements = 0
  private pieces: Set<string> | undefined

  private readonly homes: RegExp[]

  constructor(secrets: readonly KnownSecret[], homes: readonly string[] = []) {
    this.add(secrets)
    this.homes = homePrefixes(homes)
  }

  /** Adds values learned later, such as a token read from the credential store at the end. */
  add(secrets: readonly KnownSecret[]) {
    this.pieces = undefined
    for (const secret of secrets) {
      if (secret.value.length && !this.labels.has(secret.value)) {
        this.secrets.push(secret)
      }
      for (const form of printedForms(secret.value)) {
        if (form.length && !this.labels.has(form)) {
          this.labels.set(form, secret.label)
        }
      }
    }
  }

  /** Every printed form of every known value, for checks against partial endings. */
  knownForms(): readonly string[] {
    return [...this.labels.keys()]
  }

  /**
   * Known values only, in plain and JSON-escaped form. Used again on text already kept, once a
   * value learned later is known.
   */
  redactValues(text: string): string {
    return this.replaced(text, this.spans(text, true))
  }

  /**
   * Redacts one decoded string from a parsed frame, or a block of plain text. Known values,
   * patterns and base64 are all found in the original text and overlapping matches are replaced
   * as one, so no replacement leaves part of a larger credential behind.
   */
  redact(text: string): string {
    // Escapes undone first, so a value written as `\uXXXX` runs is still found.
    const decoded = decodedFully(text)
    if (decoded === undefined) {
      return tooDeeplyEscaped(text)
    }
    return this.withoutHome(this.replaced(decoded, this.spans(decoded)))
  }

  private replaced(text: string, spans: readonly SecretSpan[]) {
    let result = ''
    let from = 0
    for (const span of spans) {
      this.replacements += 1
      const bearer = text.slice(span.start, span.start + span.bearerWord)
      const placeholder =
        span.rank === 0
          ? `[base64: ${span.end - span.start} bytes]`
          : `${bearer ? `${bearer} ` : ''}[redacted: ${span.label}]`
      result += text.slice(from, span.start) + placeholder
      from = span.end
    }
    return result + text.slice(from)
  }

  /** Every secret span in `text`, merged; only known values when `valuesOnly`. */
  private spans(text: string, valuesOnly = false) {
    const found: SecretSpan[] = []

    const add = (match: RegExpMatchArray, rank: number, label: string, bearerWord = 0) =>
      found.push({
        start: match.index!,
        end: match.index! + match[0].length,
        rank,
        label,
        bearerWord,
      })

    // Each known form is searched on its own, so one starting inside another is still found.
    for (const [form, label] of this.labels) {
      // TODO(KI-043): restarting after each hit recompares a self-overlapping value.
      for (let at = text.indexOf(form); at !== -1; at = text.indexOf(form, at + 1)) {
        found.push({ start: at, end: at + form.length, rank: 2, label, bearerWord: 0 })
      }
    }
    if (valuesOnly) {
      return mergeSpans(found)
    }
    // Patterns run on the boundary view, whose positions are the text's own.
    const view = boundaryView(text)
    for (const { pattern, label, bearer } of PATTERNS) {
      for (const match of view.matchAll(pattern)) {
        add(match, 1, label, bearer ? 'Bearer'.length : 0)
      }
    }
    for (const [start, end] of jwtSpans(view)) {
      found.push({ start, end, rank: 1, label: 'jwt', bearerWord: 0 })
    }
    for (const [start, end] of base64Runs(text)) {
      found.push({ start, end, rank: 0, label: 'base64', bearerWord: 0 })
    }
    return mergeSpans(found)
  }

  /**
   * Whether text still holds any piece of a known value, or a credential pattern: the record's
   * last check, made on each kept line in every decoded form. A piece is any run of
   * `LEAK_WINDOW` characters from a value, outside a credential's public prefix; a value shorter
   * than that counts whole.
   */
  leaks(text: string): boolean {
    if (this.patternRemains(text)) {
      return true
    }
    const pieces = this.leakPieces()
    if (!pieces.size) {
      return false
    }
    for (let index = 0; index + LEAK_WINDOW <= text.length; index += 1) {
      if (pieces.has(text.slice(index, index + LEAK_WINDOW))) {
        return true
      }
    }
    return [...this.labels.keys()].some((form) => form.length < LEAK_WINDOW && text.includes(form))
  }

  private leakPieces() {
    if (this.pieces) {
      return this.pieces
    }
    const pieces = new Set<string>()
    for (const form of this.labels.keys()) {
      // Only a window wholly inside the public prefix is exempt; one crossing it is secret.
      const prefix = PUBLIC_PREFIX.exec(form)?.[0].length ?? 0
      for (let index = 0; index + LEAK_WINDOW <= form.length; index += 1) {
        if (index + LEAK_WINDOW > prefix) {
          pieces.add(form.slice(index, index + LEAK_WINDOW))
        }
      }
    }
    this.pieces = pieces
    return pieces
  }

  /** Whether any credential pattern still matches, as a check over a serialized frame. */
  patternRemains(text: string): boolean {
    const view = boundaryView(text)
    return (
      PATTERNS.some(({ pattern }) => new RegExp(pattern.source, pattern.flags).test(view)) ||
      jwtSpans(view).length > 0
    )
  }

  private withoutHome(text: string) {
    return this.homes.reduce((result, prefix) => result.replace(prefix, '~'), text)
  }

  /**
   * Where text that ended early is cut: before its last unbroken token, a `Bearer` prefix just
   * before that, or the longest ending that begins a known value, and before any complete secret
   * the cut would split. Linear in the text and the known values.
   */
  cutStart(text: string): number {
    let start = text.length
    while (start > 0 && !TOKEN_BREAK.test(text[start - 1]!)) {
      start -= 1
    }
    const bearer = BEARER_BEFORE.exec(text.slice(Math.max(0, start - BEARER_LOOKBACK), start))
    if (bearer) {
      start -= bearer[0].length
    }
    for (const form of this.labels.keys()) {
      const size = partialEnding(form, text)
      if (size > text.length - start) {
        start = text.length - size
      }
    }
    // Merged spans don't overlap, so moving back to the start of the one split is enough.
    const split = this.spans(text).find((span) => span.start < start && span.end > start)
    return split ? split.start : start
  }
}

/**
 * The length of the longest ending of `text` that begins `form` without completing it, found
 * with the prefix function in time linear in both.
 */
export function partialEnding(form: string, text: string) {
  if (form.length < 2) {
    return 0
  }
  const fallback = new Array<number>(form.length).fill(0)
  for (let index = 1, matched = 0; index < form.length; index += 1) {
    while (matched > 0 && form[index] !== form[matched]) {
      matched = fallback[matched - 1]!
    }
    matched += form[index] === form[matched] ? 1 : 0
    fallback[index] = matched
  }
  let matched = 0
  for (let index = Math.max(0, text.length - form.length + 1); index < text.length; index += 1) {
    while (matched > 0 && (matched === form.length || text[index] !== form[matched])) {
      matched = fallback[matched - 1]!
    }
    matched += text[index] === form[matched] ? 1 : 0
  }
  return matched === form.length ? fallback[matched - 1]! : matched
}

/** Each home directory, as printed and JSON-escaped, matched only as a whole path prefix. */
function homePrefixes(homes: readonly string[]) {
  const forms = new Set<string>()
  for (const home of homes) {
    const trimmed = home.replace(/\/+$/, '')
    if (trimmed.length >= 2) {
      forms.add(trimmed)
      forms.add(trimmed.replaceAll('/', '\\/'))
    }
  }
  return [...forms]
    .sort((a, b) => b.length - a.length)
    .map((form) => new RegExp(`${escapeRegExp(form)}(?=\\\\?/|$|[^A-Za-z0-9._-])`, 'g'))
}

/** The length of a known value's piece that counts as leaked in the record's last check. */
export const LEAK_WINDOW = 10
/** A credential's format prefix, the same for every key of its kind, so not a secret part. */
const PUBLIC_PREFIX = /^(?:sk-ant-[a-z]+\d*-|sk-(?:proj-)?)/

/** Characters that end a token, key or base64 run. */
const TOKEN_BREAK = /[\s"'`<>()[\]{},;]/
/** A `Bearer` prefix directly before a token; looked for only in the few characters before it. */
const BEARER_BEFORE = /\bBearer\s{0,8}$/i
const BEARER_LOOKBACK = 16
