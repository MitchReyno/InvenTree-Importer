import { jwtSpans, quotingUndone, startOf } from './raw-output-redaction.ts'

/** A credential the process holds, with the kind its marker names. */
export interface LogSecret {
  value: string
  kind: string
}

interface Span {
  start: number
  end: number
  kind: string
}

/** Characters a context-matched credential run is made of; registered values may hold any. */
const TOKEN_CHAR = /[A-Za-z0-9._~+/=-]/
/** An unknown run after a credential word counts only when it is at least this long. */
export const CONTEXT_TOKEN_MIN_CHARS = 16

/** Credential shapes that identify themselves, at the start of a word. */
const SELF_IDENTIFYING: ReadonlyArray<{ pattern: RegExp; kind: string }> = [
  { pattern: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{10,}/g, kind: 'api key' },
  { pattern: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{16,}/g, kind: 'api key' },
  // TODO(#1481): neither pattern matches after a percent escape such as `%20`.
  // InvenTree's API tokens: `inv-`, the key, then its date; since 1.7 `inv-2-`, an identifier, a
  // dot, the secret and its date.
  { pattern: /(?<![A-Za-z0-9_-])inv-[A-Za-z0-9]{8,}-\d{8}/g, kind: 'inventory token' },
  {
    pattern: /(?<![A-Za-z0-9_-])inv-\d-[A-Za-z0-9]{8,}\.[A-Za-z0-9]{8,}(?:-\d{8})?/g,
    kind: 'inventory token',
  },
]

/**
 * A URL's userinfo password: what sits between `scheme://user:` and `@`. The scheme starts a word
 * and is short, so a long run of letters is tried once rather than from every position.
 */
const URL_USERINFO_PASSWORD =
  /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/?#@'"]*:([^\s/?#@'"]+)@/gi
/** A `password` query parameter, which `pg-connection-string` also reads. */
const URL_PASSWORD_PARAMETER = /[?&]password=([^\s&#'"]+)/gi

/**
 * Words after which an unknown credential-like run is removed. `Token` and `Bearer` are
 * authorization schemes; the others are header names or JSON keys.
 */
const CREDENTIAL_CONTEXT =
  /\b(bearer|token|authorization|api[_-]?key|password|secret)\b["']?\s*[:=]?\s*["']?\s*(?:(?:bearer|token)\s+)?/gi

/** Marker kinds for a run found after each context word. */
function contextKind(word: string) {
  const lower = word.toLowerCase()
  if (lower === 'token') {
    return 'inventory token'
  }
  if (lower === 'bearer' || lower === 'authorization') {
    return 'bearer token'
  }
  return lower.replace(/[_-]/g, ' ')
}

/** Whether a run read after a credential word looks like a credential rather than prose. */
function credentialLike(run: string) {
  return run.length >= CONTEXT_TOKEN_MIN_CHARS && /\d/.test(run)
}

/** How many layers of JSON escaping a known value is also searched for in the original text. */
const ESCAPE_LAYERS = 4

/**
 * The forms a known value can take in a log value: as is and URL-encoded, each also JSON-escaped
 * up to `ESCAPE_LAYERS` times. A value holding a backslash or quote changes when quoting is
 * undone, so it is found in the original text by its escaped forms.
 */
function searchedForms(value: string) {
  const forms = new Set<string>()
  for (const base of [value, encodeURIComponent(value)]) {
    let form = base
    for (let layer = 0; layer <= ESCAPE_LAYERS; layer += 1) {
      forms.add(form)
      form = JSON.stringify(form).slice(1, -1)
    }
  }
  return [...forms]
}

/**
 * Redacts auth tokens and keys from one dynamic log value, keeping everything else byte for
 * byte. Matching runs on the value as written and with its JSON quoting undone, up to a fixed
 * number of layers (past which the whole value is replaced); a known value is also searched for in
 * a bounded set of escaped forms. Each match is replaced in the original text, so escapes that
 * hold no secret are left as written.
 */
export class LogRedactor {
  private readonly secrets = new Map<string, string>()

  constructor(secrets: Iterable<LogSecret> = []) {
    for (const secret of secrets) {
      this.add(secret)
    }
  }

  add(secret: LogSecret) {
    if (secret.value.length === 0) {
      return
    }
    for (const form of searchedForms(secret.value)) {
      if (!this.secrets.has(form)) {
        this.secrets.set(form, secret.kind)
      }
    }
  }

  redact(text: string): string {
    if (text.length === 0) {
      return text
    }
    const view = quotingUndone(text)
    if (!view) {
      return '[redacted: too deeply escaped]'
    }
    const spans = [
      ...this.spans(view.text).map((span) => ({
        start: startOf(view, span.start),
        end: startOf(view, span.end),
        kind: span.kind,
      })),
      ...this.spans(text),
    ]
    if (spans.length === 0) {
      return text
    }
    return replaced(text, mergeSpans(spans))
  }

  private spans(text: string): Span[] {
    const found: Span[] = []
    for (const [form, kind] of this.secrets) {
      for (let at = text.indexOf(form); at !== -1; at = text.indexOf(form, at + 1)) {
        found.push({ start: at, end: at + form.length, kind })
      }
    }
    for (const { pattern, kind } of SELF_IDENTIFYING) {
      for (const match of text.matchAll(pattern)) {
        found.push({ start: match.index, end: match.index + match[0].length, kind })
      }
    }
    for (const [start, end] of jwtSpans(text)) {
      found.push({ start, end, kind: 'jwt' })
    }
    for (const pattern of [URL_USERINFO_PASSWORD, URL_PASSWORD_PARAMETER]) {
      for (const match of text.matchAll(pattern)) {
        const end = match.index + match[0].length - (pattern === URL_USERINFO_PASSWORD ? 1 : 0)
        found.push({ start: end - match[1]!.length, end, kind: 'database password' })
      }
    }
    for (const match of text.matchAll(CREDENTIAL_CONTEXT)) {
      const start = match.index + match[0].length
      let end = start
      while (end < text.length && TOKEN_CHAR.test(text[end]!)) {
        end += 1
      }
      if (credentialLike(text.slice(start, end))) {
        found.push({ start, end, kind: contextKind(match[1]!) })
      }
    }
    return found
  }
}

/** Spans sorted by start, with overlapping or touching ones merged; the first kind is kept. */
function mergeSpans(spans: Span[]) {
  spans.sort((a, b) => a.start - b.start || b.end - a.end)
  const merged: Span[] = []
  for (const span of spans) {
    const last = merged.at(-1)
    if (last && span.start <= last.end) {
      last.end = Math.max(last.end, span.end)
      continue
    }
    merged.push({ ...span })
  }
  return merged
}

/** `text` with each span's characters replaced by its marker. */
function replaced(text: string, spans: readonly Span[]) {
  let result = ''
  let from = 0
  for (const span of spans) {
    result += text.slice(from, span.start) + `[redacted: ${span.kind}]`
    from = span.end
  }
  return result + text.slice(from)
}
