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
  replace: (match: string) => string
}

/**
 * Credential shapes caught without knowing the value. Every token the app accepts matches the
 * `sk-ant-` rule, so a Claude token saved during a turn is caught even if no read saw it.
 */
const PATTERNS: readonly Pattern[] = [
  { pattern: /sk-ant-[A-Za-z0-9_-]{10,}/g, replace: () => '[redacted: anthropic key]' },
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}/g, replace: () => '[redacted: api key]' },
  {
    pattern: /\b(Bearer)(\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
    replace: (match) => `${match.slice(0, match.search(/\s/))} [redacted: bearer]`,
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
    replace: () => '[redacted: jwt]',
  },
]

const BASE64_RUN = new RegExp(`[A-Za-z0-9+/_-]{${BASE64_MIN_BYTES},}={0,2}`, 'g')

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
 * Counts each replacement. Known values are matched longest first, so a value containing another
 * is replaced whole.
 */
export class Redactor {
  private secrets: KnownSecret[] = []
  private exact: RegExp | undefined
  private labels = new Map<string, string>()
  replacements = 0

  private readonly homes: RegExp[]

  constructor(secrets: readonly KnownSecret[], homes: readonly string[] = []) {
    this.add(secrets)
    this.homes = homePrefixes(homes)
  }

  /** Adds values learned later, such as a token read from the credential store at the end. */
  add(secrets: readonly KnownSecret[]) {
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
    const forms = [...this.labels.keys()].sort((a, b) => b.length - a.length)
    this.exact = forms.length ? new RegExp(forms.map(escapeRegExp).join('|'), 'g') : undefined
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
    if (!this.exact) {
      return text
    }
    return text.replace(this.exact, (match) => {
      this.replacements += 1
      return `[redacted: ${this.labels.get(match) ?? 'secret'}]`
    })
  }

  /** Redacts one decoded string from a parsed frame, or a block of plain text. */
  redact(text: string): string {
    let result = this.redactValues(text)
    for (const { pattern, replace } of PATTERNS) {
      result = result.replace(pattern, (match) => {
        this.replacements += 1
        return replace(match)
      })
    }
    result = result.replace(BASE64_RUN, (match) => {
      this.replacements += 1
      return `[base64: ${match.length} bytes]`
    })
    return this.withoutHome(result)
  }

  /** Whether any credential pattern still matches, as a check over a serialized frame. */
  patternRemains(text: string): boolean {
    return PATTERNS.some(({ pattern }) => new RegExp(pattern.source, pattern.flags).test(text))
  }

  private withoutHome(text: string) {
    return this.homes.reduce((result, prefix) => result.replace(prefix, '~'), text)
  }

  /**
   * Where text that ended early is cut: before its last unbroken token, a `Bearer` prefix just
   * before that, or the longest ending that begins a known value, and before any complete secret
   * the cut would split. Linear in the text, apart from the short known values.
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
      for (let size = Math.min(form.length - 1, text.length); size > text.length - start; size--) {
        if (text.endsWith(form.slice(0, size))) {
          start = text.length - size
          break
        }
      }
    }
    return this.beforeSplitSecrets(text, start)
  }

  /** Moves a cut back to the start of any known value or credential pattern it falls inside. */
  private beforeSplitSecrets(text: string, cut: number) {
    let start = cut
    let moved = true
    while (moved) {
      moved = false
      for (const form of this.labels.keys()) {
        const found = text.indexOf(form, Math.max(0, start - form.length + 1))
        if (found !== -1 && found < start) {
          start = found
          moved = true
        }
      }
      for (const { pattern } of PATTERNS) {
        for (const match of text.matchAll(new RegExp(pattern.source, pattern.flags))) {
          if (match.index < start && match.index + match[0].length > start) {
            start = match.index
            moved = true
          }
        }
      }
    }
    return start
  }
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

/** Characters that end a token, key or base64 run. */
const TOKEN_BREAK = /[\s"'`<>()[\]{},;]/
/** A `Bearer` prefix directly before a token; looked for only in the few characters before it. */
const BEARER_BEFORE = /\bBearer\s{0,8}$/i
const BEARER_LOOKBACK = 16
