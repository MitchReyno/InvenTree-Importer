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
]

/** The word that triggers a reach redaction, in any letter case. */
const BEARER_WORD = /bearer/gi
/** How far past `Bearer` is always redacted, whatever sits there. */
export const BEARER_REACH = 64
/** Characters a bearer token can hold; one begun inside the reach is redacted to its end. */
const BEARER_TOKEN_CHAR = /[A-Za-z0-9._~+/=-]/
/** The placeholder's label; it must not contain the word, so the last check can refuse any. */
const BEARER_LABEL = 'authorization'

/**
 * One formatting unit that can sit between `Bearer` and its token, read in the unquoted view:
 * whitespace, a backspace, or an escape character with the control sequence it starts, complete
 * or cut short. The view can't tell a sequence's final `\` from quoting, and may pair it with what
 * follows; that takes only the backslash, never a token character, so a cut-short sequence is
 * still formatting.
 */
// TODO(#599): a `\`-final sequence can read a `u0031…` token as its parameters, taking the next word.
const BEARER_SEPARATOR = /[\s\u0008]|\u001b(?:\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]?)?/y

/** What each JSON string escape other than `\uXXXX` stands for. */
const STRING_ESCAPES: Readonly<Record<string, string>> = {
  '\\': '\\',
  '"': '"',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
}

const UNICODE_DIGITS = /^[0-9a-fA-F]{4}$/

/**
 * The most layers of JSON quoting the `Bearer` view reads through. Each layer halves a run of
 * backslashes, so this covers any run a record can hold; only `\` chains go deeper.
 */
const QUOTING_LAYERS_MAX = 32

/**
 * One layer of JSON string quoting undone as a parser reads it: a backslash begins an escape
 * only where an earlier one didn't consume it, and `\uXXXX` is read with the others. Anything that
 * isn't an escape is kept as it is. The same text back when nothing changed.
 */
function quotingLayer(quoted: MappedText): MappedText {
  const { text } = quoted
  let result = ''
  const starts: number[] = []
  let changed = false
  let at = 0
  while (at < text.length) {
    starts.push(startOf(quoted, at))
    if (text[at] !== '\\') {
      result += text[at]
      at += 1
      continue
    }
    const digits = text.slice(at + 2, at + 6)
    if (text[at + 1] === 'u' && UNICODE_DIGITS.test(digits)) {
      result += String.fromCharCode(parseInt(digits, 16))
      at += 6
      changed = true
      continue
    }
    const escaped = STRING_ESCAPES[text[at + 1] ?? '']
    if (escaped === undefined) {
      result += text[at]
      at += 1
      continue
    }
    result += escaped
    at += 2
    changed = true
  }
  return changed ? { text: result, starts, rawLength: quoted.rawLength } : quoted
}

/**
 * Raw text with its JSON quoting undone, layer after layer, until nothing changes, so padding
 * reads as the formatting it stands for however deeply and in whatever mix of escapes it was
 * quoted. It reads the raw text, not the kept form: `decodedFully` undoes `\uXXXX` without regard
 * to the backslashes around it, so a quoted escape can't be told from text once it has run.
 * Undefined past `QUOTING_LAYERS_MAX` layers.
 */
export function quotingUndone(raw: string): MappedText | undefined {
  let view: MappedText = { text: raw, rawLength: raw.length }
  for (let layer = 0; layer < QUOTING_LAYERS_MAX; layer += 1) {
    const next = quotingLayer(view)
    if (next === view) {
      return view
    }
    view = next
  }
  return undefined
}

/**
 * Where, in the unquoted view, a span begun at `from` just after a `Bearer` word ends. The first
 * `BEARER_REACH` characters always go, whatever they are. Past them the span runs on through
 * formatting units to the end of the next token, so padding can't push a token out of reach.
 */
function bearerEnd(text: string, from: number) {
  const limit = from + BEARER_REACH
  let at = from
  let inToken = false
  while (at < text.length) {
    BEARER_SEPARATOR.lastIndex = at
    const separator = BEARER_SEPARATOR.exec(text)
    if (separator) {
      if (at >= limit && inToken) {
        return at
      }
      inToken = false
      at += separator[0].length
      continue
    }
    const tokenChar = BEARER_TOKEN_CHAR.test(text[at]!)
    if (at >= limit && !tokenChar) {
      return at
    }
    inToken = tokenChar
    at += 1
  }
  return at
}

/**
 * Each `Bearer` word in the kept text and what `bearerEnd` reaches after it, as kept-text spans.
 * The reach and the padding are read in the raw text's unquoted view, and each span's end is
 * mapped through the raw text to the first kept character at or after it. No reading can tell
 * every quoted escape from the token after it, so a span that ends anywhere but at whitespace or
 * the end of the view runs on to the view's next whitespace: undoing quoting changes only
 * characters at a backslash, and a token holds none, so no rest of a token reads as whitespace
 * there. Nothing within the reach is parsed, so no formatting there can hide a
 * token. A text quoted too deeply to read loses everything after each word. Linear once the view
 * is built: words come in order, so forward cursors find their positions, and a word whose reach
 * ends inside an earlier span takes that span's end, so no stretch is read twice.
 */
function bearerSpansIn(raw: string, kept: MappedText): Array<[number, number]> {
  const words = [...kept.text.matchAll(BEARER_WORD)]
  if (!words.length) {
    return []
  }
  const view = quotingUndone(raw)
  if (!view) {
    return words.map((match) => [match.index, kept.text.length])
  }
  const spans: Array<[number, number]> = []
  let reached = 0
  // The first view character starting at or after the current word's raw end.
  let from = 0
  // The first kept character starting at or after the current span's raw end.
  let keptEnd = 0
  for (const match of words) {
    const wordEnd = startOf(kept, match.index + match[0].length)
    while (from < view.text.length && startOf(view, from) < wordEnd) {
      from += 1
    }
    if (from + BEARER_REACH >= reached) {
      reached = Math.max(reached, bearerEnd(view.text, from))
      while (reached < view.text.length && !/\s/.test(view.text[reached]!)) {
        reached += 1
      }
    }
    const end = startOf(view, reached)
    while (keptEnd < kept.text.length && startOf(kept, keptEnd) < end) {
      keptEnd += 1
    }
    spans.push([match.index, keptEnd])
  }
  return spans
}

/** `bearerSpans` over raw text, as spans in its kept form; none when it is too deeply escaped. */
export function bearerSpans(raw: string): Array<[number, number]> {
  const kept = decodedWithStarts(raw)
  return kept ? bearerSpansIn(raw, kept) : []
}
// JSON Web Tokens are found by `jwtSpans`: as a regex, a long run with many `eyJ` starts and
// no dot backtracks from each start, which is quadratic.

/** One stretch of text to replace, from a known value, a credential pattern or base64. */
interface SecretSpan {
  start: number
  end: number
  /** 2 for a known value, 1 for a pattern, 0 for base64; overlapping spans take the highest. */
  rank: number
  label: string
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

/** The most layers of escapes undone before text counts as too deeply escaped to inspect. */
export const ESCAPE_LAYERS = 4

/** Text decoded from raw text, and where each of its characters starts in the raw text. */
export interface MappedText {
  text: string
  /** Each character's raw start; absent while the text is the raw text itself. */
  starts?: number[]
  rawLength: number
}

/** Where the character at `at` starts in the raw text; the raw length past the last one. */
export function startOf(mapped: MappedText, at: number) {
  if (at >= mapped.text.length) {
    return mapped.rawLength
  }
  return mapped.starts ? mapped.starts[at]! : at
}

/** A stretch of a text and what replaces it. */
export interface TextEdit {
  start: number
  end: number
  text: string
}

/** `text` with each edit made; edits are in order and don't overlap. */
export function edited(text: string, edits: readonly TextEdit[]) {
  let result = ''
  let from = 0
  for (const edit of edits) {
    result += text.slice(from, edit.start) + edit.text
    from = edit.end
  }
  return result + text.slice(from)
}

/**
 * Where the character at `at` of an edited text comes from in the text before its edits. One
 * inside a replacement comes from the start of what it replaced.
 */
export function editedFrom(edits: readonly TextEdit[], at: number) {
  let grown = 0
  for (const edit of edits) {
    const start = edit.start + grown
    if (at < start) {
      break
    }
    if (at < start + edit.text.length) {
      return edit.start
    }
    grown += edit.text.length - (edit.end - edit.start)
  }
  return at - grown
}

/** Redacted text, and where each of its characters comes from in the raw text. */
export interface RedactedText {
  text: string
  rawStart: (at: number) => number
}

/** Each match of a global `pattern` replaced by one character, keeping every raw start. */
function replacedMapped(
  mapped: MappedText,
  pattern: RegExp,
  decode: (match: RegExpExecArray) => string,
): MappedText {
  let text = ''
  const starts: number[] = []
  let from = 0
  for (const match of mapped.text.matchAll(pattern)) {
    for (let at = from; at < match.index; at += 1) {
      starts.push(startOf(mapped, at))
    }
    text += mapped.text.slice(from, match.index) + decode(match)
    starts.push(startOf(mapped, match.index))
    from = match.index + match[0].length
  }
  if (from === 0) {
    return mapped
  }
  for (let at = from; at < mapped.text.length; at += 1) {
    starts.push(startOf(mapped, at))
  }
  return { text: text + mapped.text.slice(from), starts, rawLength: mapped.rawLength }
}

const UNICODE_ESCAPE = /\\u([0-9a-fA-F]{4})/g
const SLASH_ESCAPE = /\\\//g

/** One layer of `\uXXXX`, then `\/`, escapes undone, wherever they sit. */
function unescapedMapped(mapped: MappedText) {
  const unicode = replacedMapped(mapped, UNICODE_ESCAPE, (match) =>
    String.fromCharCode(parseInt(match[1]!, 16)),
  )
  return replacedMapped(unicode, SLASH_ESCAPE, () => '/')
}

/** Undoes one layer of `\uXXXX` and `\/` escapes in text kept as written. */
export function unescapeJson(text: string) {
  return unescapedMapped({ text, rawLength: text.length }).text
}

/**
 * Text with `\uXXXX` and `\/` escapes undone until none remain, the one form every check reads
 * and the record keeps, with where each character starts in the raw text. Undefined past
 * `ESCAPE_LAYERS` layers.
 */
export function decodedWithStarts(raw: string): MappedText | undefined {
  let current: MappedText = { text: raw, rawLength: raw.length }
  for (let layer = 0; layer <= ESCAPE_LAYERS; layer += 1) {
    const next = unescapedMapped(current)
    if (next === current) {
      return current
    }
    current = next
  }
  return undefined
}

/** The kept form of `text`, as `decodedWithStarts` decodes it. */
export function decodedFully(text: string): string | undefined {
  return decodedWithStarts(text)?.text
}

/** The fixed marker for text escaped more deeply than redaction inspects, `bytes` as printed. */
export function tooDeeplyEscaped(
  text: string,
  bytes: number = new TextEncoder().encode(text).byteLength,
) {
  return `[raw-output: too deeply escaped, ${bytes} bytes]`
}

const JWT_PART = /[A-Za-z0-9_-]+/g
/** The shortest header a JSON Web Token can have: `eyJ` and eight more characters. */
const JWT_HEADER_MIN = 11
const JWT_PAYLOAD_MIN = 8

/**
 * JSON Web Tokens as `[start, end)`: a header starting `eyJ` anywhere in a run, a dot, a payload
 * of at least 8 characters, a dot and a signature, which may be empty. One pass over the text:
 * each run of token characters is read once, and its header start searched at most once.
 */
export function jwtSpans(text: string): Array<[number, number]> {
  if (!text.includes('eyJ')) {
    return []
  }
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
    const at = run.indexOf('eyJ')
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
    this.hashes = undefined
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
    return edited(text, this.placeholders(mergeSpans(this.knownValueSpans(text))))
  }

  /**
   * Redacts one string from a parsed frame, or a block of plain text, as written. Known values,
   * patterns and base64 are all found in its kept form and overlapping matches are replaced as
   * one, so no replacement leaves part of a larger credential behind. `Bearer` spans also read the
   * text as written, so this takes the raw text, never a kept form.
   */
  redact(text: string): string {
    return this.redactTraced(text).text
  }

  /** `redact`, with where each character of its result starts in `text`. */
  redactTraced(text: string): RedactedText {
    // Escapes undone first, so a value written as `\uXXXX` runs is still found.
    let kept = decodedWithStarts(text)
    const unquoted = kept && quotingUndone(text)
    if (!kept || !unquoted) {
      return { text: tooDeeplyEscaped(text), rawStart: () => 0 }
    }
    // Inspect quoting before the Unicode-only view loses its original escapes.
    // Use that mapped view when it reveals a credential, so replacement removes
    // the whole value while preserving surrounding diagnostics.
    if (unquoted.text !== kept.text && this.leaks(unquoted.text)) {
      kept = unquoted
    }
    const source = kept
    // Each pass edits the text the one before it left.
    const passes = [this.placeholders(this.spans(text, source))]
    let redacted = edited(source.text, passes[0]!)
    for (const home of this.homes) {
      const matches = [...redacted.matchAll(home)]
      const shortened = matches.map((match) => ({
        start: match.index,
        end: match.index + match[0].length,
        text: '~',
      }))
      redacted = edited(redacted, shortened)
      passes.push(shortened)
    }
    return {
      text: redacted,
      rawStart: (at) =>
        startOf(
          source,
          passes.reduceRight((from, pass) => editedFrom(pass, from), at),
        ),
    }
  }

  /** The placeholder each span is replaced with, counted. */
  private placeholders(spans: readonly SecretSpan[]): TextEdit[] {
    this.replacements += spans.length
    return spans.map(({ start, end, rank, label }) => ({
      start,
      end,
      text: rank === 0 ? `[base64: ${end - start} bytes]` : `[redacted: ${label}]`,
    }))
  }

  /** Each known value's span in `text`, unmerged. */
  private knownValueSpans(text: string) {
    const found: SecretSpan[] = []
    // Each known form is searched on its own, so one starting inside another is still found.
    for (const [form, label] of this.labels) {
      // TODO(#428): restarting after each hit recompares a self-overlapping value.
      for (let at = text.indexOf(form); at !== -1; at = text.indexOf(form, at + 1)) {
        found.push({ start: at, end: at + form.length, rank: 2, label })
      }
    }
    return found
  }

  /** Every secret span in `kept`, the kept form of `raw`, merged. */
  private spans(raw: string, kept: MappedText) {
    const { text } = kept
    const found = this.knownValueSpans(text)

    const add = (start: number, end: number, rank: number, label: string) =>
      found.push({ start, end, rank, label })

    for (const { pattern, label } of PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        add(match.index, match.index + match[0].length, 1, label)
      }
    }
    for (const [start, end] of bearerSpansIn(raw, kept)) {
      add(start, end, 1, BEARER_LABEL)
    }
    for (const [start, end] of jwtSpans(text)) {
      add(start, end, 1, 'jwt')
    }
    for (const [start, end] of base64Runs(text)) {
      add(start, end, 0, 'base64')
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
    return this.leaksKnownValue(text)
  }

  /** Known credential fragments only, without diagnostic pattern heuristics. */
  leaksKnownValue(text: string): boolean {
    return this.holdsPiece(text) || this.holdsShortForm(text)
  }

  /** Whether text holds any `LEAK_WINDOW` run of a known value. */
  private holdsPiece(text: string): boolean {
    const pieces = this.leakPieces()
    if (!pieces.size) {
      return false
    }
    const hashes = this.pieceHashes()
    let hash = 0
    for (let index = 0; index < text.length; index += 1) {
      hash = (Math.imul(hash, 31) + text.charCodeAt(index)) | 0
      if (index >= LEAK_WINDOW) {
        hash = (hash - Math.imul(text.charCodeAt(index - LEAK_WINDOW), POW)) | 0
      }
      const start = index + 1 - LEAK_WINDOW
      if (start >= 0 && hashes.has(hash) && pieces.has(text.slice(start, index + 1))) {
        return true
      }
    }
    return false
  }

  /** Whether text holds a known form too short to have a piece, whole. */
  private holdsShortForm(text: string): boolean {
    return [...this.labels.keys()].some((form) => form.length < LEAK_WINDOW && text.includes(form))
  }

  /** The leak pieces' hashes, rebuilt with them when a value is added. */
  private hashes: Set<number> | undefined

  private pieceHashes() {
    if (!this.hashes) {
      this.hashes = new Set([...this.leakPieces()].map(windowHash))
    }
    return this.hashes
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

  /**
   * Whether any credential pattern still matches, as a check over a serialized frame. Redaction
   * removes every `Bearer` word, so any one left means a span was missed.
   */
  patternRemains(text: string): boolean {
    return (
      PATTERNS.some(({ pattern }) => new RegExp(pattern.source, pattern.flags).test(text)) ||
      /bearer/i.test(text) ||
      jwtSpans(text).length > 0
    )
  }

  /**
   * Where text that ended early is cut, as an offset in `kept`, the kept form of `raw`: before
   * its last unbroken token, a `Bearer` prefix just before that, or the longest ending that begins
   * a known value, and before any complete secret the cut would split. Linear in the text and the
   * known values.
   */
  cutStart(raw: string, kept: MappedText): number {
    const { text } = kept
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
    const split = this.spans(raw, kept).find((span) => span.start < start && span.end > start)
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
/** 31 to the power of the window: the weight of the character leaving the rolling hash. */
const POW = (() => {
  let value = 1
  for (let n = 0; n < LEAK_WINDOW; n += 1) {
    value = Math.imul(value, 31)
  }
  return value
})()

/** A piece's hash, as `leaks` rolls it over a window; a hit is confirmed by the piece itself. */
function windowHash(piece: string) {
  let hash = 0
  for (let index = 0; index < piece.length; index += 1) {
    hash = (Math.imul(hash, 31) + piece.charCodeAt(index)) | 0
  }
  return hash
}

/** A credential's format prefix, the same for every key of its kind, so not a secret part. */
const PUBLIC_PREFIX = /^(?:sk-ant-[a-z]+\d*-|sk-(?:proj-)?)/

/** Characters that end a token, key or base64 run. */
const TOKEN_BREAK = /[\s"'`<>()[\]{},;]/
/** A `Bearer` prefix directly before a token; looked for only in the few characters before it. */
const BEARER_BEFORE = /\bBearer\s{0,8}$/i
const BEARER_LOOKBACK = 16
