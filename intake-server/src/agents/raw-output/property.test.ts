import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { performance } from 'node:perf_hooks'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { executedTuples, runs } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import { rawOutputCutoff, RawOutputRecorder, type RawOutputProvider } from './raw-output.ts'
import { decodedFully, decodedWithStarts, LEAK_WINDOW, startOf, unescapeJson } from './redaction.ts'

useSystemClock()

describe('raw-output-property', () => {
  /**
   * The rule the recorder's redaction cases share: once escapes are undone, no text in the record
   * holds a piece of a known secret, wherever it sits, reasoning included. Each seed builds a turn
   * from the shapes the cases came from, mixed at random.
   */

  const SEEDS = runs('intake/raw-output-property')
  const REASONING = 'REASONINGMARK'

  /** A small seeded generator (mulberry32), so a failing seed can be replayed. */
  function generator(seed: number) {
    let state = seed >>> 0
    return drawing(() => {
      state = (state + 0x6d2b79f5) >>> 0
      let t = state
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    })
  }

  /**
   * Draws from a fast-check tape of 32-bit values, then zeros once it runs out. Shrinking moves
   * draws towards zero, which picks the first option and the shortest length at every choice.
   */
  function taped(tape: readonly number[]) {
    let at = 0
    return drawing(() => (tape[at++] ?? 0) / 4294967296)
  }

  /** The choices a turn is built from, given a source of draws in [0, 1). */
  function drawing(next: () => number) {
    const int = (max: number) => Math.floor(next() * max)
    const pick = <T>(items: readonly T[]) => items[int(items.length)]!
    const word = (length: number) =>
      Array.from({ length }, () => pick([...'abcdefghijklmnopqrstuvwxyz0123456789'])).join('')
    return { next, int, pick, word }
  }

  type Random = ReturnType<typeof drawing>

  function secrets(random: Random) {
    return [
      { value: `opaque-${random.word(24)}`, label: 'SECRET_A' },
      // A value with a separator in it, which ends a token for the early-output cut.
      { value: `pass,${random.word(18)}`, label: 'DB_PASSWORD' },
      { value: `sk-ant-oat01-${random.word(30)}`, label: 'CLAUDE_CODE_OAUTH_TOKEN' },
      // Two values where one starts inside the other.
      { value: `${random.word(6)}overlap${random.word(6)}`, label: 'SECRET_B' },
    ]
  }

  const unicodeEscaped = (text: string) =>
    [...text].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')

  /** Escapes undone until none remain, with no limit: stricter than the recorder's decoder. */
  function decoded(text: string) {
    let current = text
    for (let next = unescapeJson(current); next !== current; next = unescapeJson(current)) {
      current = next
    }
    return current
  }

  /** One secret as some printed form a CLI or tool could produce. */
  function printed(random: Random, value: string, previews: boolean) {
    const forms = [
      value,
      `Bearer ${value}`,
      `${value}${random.word(6)}`,
      JSON.stringify(value).slice(1, -1),
      unicodeEscaped(value),
      unicodeEscaped(unicodeEscaped(value)),
    ]
    if (previews) {
      // A diagnostic preview of 12 characters, starting anywhere, perhaps inside a public prefix.
      const at = random.int(value.length - 11)
      forms.push(`preview ${value.slice(at, at + 12)}...`)
    }
    return random.pick(forms)
  }

  /** A property name as printed, perhaps with an escaped letter. */
  function spelled(random: Random, name: string) {
    return random.pick([name, `${name[0]}${unicodeEscaped(name.slice(1, 2))}${name.slice(2)}`])
  }

  /** Tool output text: prose, secrets, and embedded JSON that may carry reasoning and secrets. */
  function toolText(random: Random, known: readonly { value: string }[], previews: boolean) {
    const printed_ = (value: string) => printed(random, value, previews)
    const parts: string[] = []
    for (let n = random.int(5) + 1; n > 0; n -= 1) {
      const secret = random.pick(known).value
      const reasoning = {
        [spelled(random, 'type')]: random.pick(['thinking', unicodeEscaped('thinking')]),
        [spelled(random, 'thinking')]: `${REASONING} ${printed_(secret)}`,
        signature: 's',
      }
      const embedded = { [printed_(secret)]: printed_(secret), block: reasoning }
      parts.push(
        random.pick([
          `log line ${random.word(5)}`,
          `token=${printed_(secret)}`,
          JSON.stringify(embedded),
          `prefix ${JSON.stringify(embedded)} suffix`,
          JSON.stringify(embedded, null, 2),
          JSON.stringify({ [JSON.stringify(reasoning)]: printed_(secret) }),
          JSON.stringify({
            structuredContent: {
              method: 'item/reasoning/textDelta',
              params: { delta: `${REASONING} ${printed_(secret)}` },
            },
          }),
        ]),
      )
    }
    return parts.join(random.pick(['\n', ' ', '\n\n']))
  }

  function frame(
    random: Random,
    provider: RawOutputProvider,
    known: readonly { value: string }[],
    previews: boolean,
  ) {
    const text = toolText(random, known, previews)
    if (provider === 'claude') {
      return random.pick([
        {
          type: 'user',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 't', content: text }],
          },
        },
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'thinking',
                thinking: `${REASONING} ${printed(random, random.pick(known).value, previews)}`,
                signature: 'sig',
              },
              { type: 'text', text: `said ${printed(random, random.pick(known).value, previews)}` },
            ],
          },
        },
      ])
    }
    return random.pick([
      {
        method: 'item/completed',
        params: { item: { type: 'commandExecution', id: 'c', aggregatedOutput: text } },
      },
      {
        method: 'item/commandExecution/outputDelta',
        params: { itemId: 'c', delta: text.slice(0, random.int(text.length + 1)) },
      },
      { method: 'item/reasoning/textDelta', params: { itemId: 'r', delta: `${REASONING} d` } },
    ])
  }

  /** Every view the record's text can be read in: as kept, unescaped, and as parsed strings. */
  function views(record: RawOutputCaptureDto) {
    const all: string[] = []
    const strings = (value: unknown) => {
      if (typeof value === 'string') {
        all.push(value, decoded(value))
      } else if (Array.isArray(value)) {
        value.forEach(strings)
      } else if (value && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
          all.push(key, decoded(key))
          strings(item)
        }
      }
    }
    for (const line of [...record.stdout.text.split('\n'), ...record.stderr.text.split('\n')]) {
      all.push(line, decoded(line))
      try {
        strings(JSON.parse(line))
      } catch {
        /* Not JSON. */
      }
    }
    return all
  }

  /** Every run of a secret's characters that reaches past its public format prefix. */
  function pieces(value: string) {
    const prefix = /^(?:sk-ant-[a-z]+\d*-|sk-(?:proj-)?)/.exec(value)?.[0].length ?? 0
    const found: string[] = []
    for (let index = 0; index + LEAK_WINDOW <= value.length; index += 1) {
      if (index + LEAK_WINDOW > prefix) {
        found.push(value.slice(index, index + LEAK_WINDOW))
      }
    }
    return found
  }

  async function turn(seed: number, previews: boolean) {
    return turnFrom(generator(seed), `seed ${seed}`, previews)
  }

  /** `unregistered` labels are printed like the rest, but the recorder is never given them. */
  async function turnFrom(
    random: Random,
    name: string,
    previews: boolean,
    unregistered: readonly string[] = [],
  ) {
    const known = secrets(random)
    const registered = known.filter(({ label }) => !unregistered.includes(label))
    const provider = random.pick(['claude', 'codex'] as const)
    const rec = new RawOutputRecorder({ provider, route: { kind: 'text' }, secrets: registered })
    rec.providerStarted()
    for (let n = random.int(6) + 1; n > 0; n -= 1) {
      const raw = Buffer.from(JSON.stringify(frame(random, provider, known, previews)))
      rec.stdoutChunk(raw.length + 1)
      rec.stdoutLine(raw, JSON.parse(raw.toString()))
    }
    // Stderr carrying secrets, split at random points. An early ending stops partway through one.
    const ending = random.pick(['clean', 'early', 'refused'] as const)
    const lines = Array.from(
      { length: random.int(4) + 1 },
      () => `err ${printed(random, random.pick(known).value, previews)}`,
    )
    const unfinished = random.pick(known).value
    const half = random.int(unfinished.length - 4) + 2
    const written =
      ending === 'clean'
        ? lines.join('\n')
        : `${lines.join('\n')}\nerr ${unfinished.slice(0, half)}`
    const stderr = Buffer.from(written)
    let at = 0
    while (at < stderr.length) {
      const size = random.int(24) + 1
      rec.stderrChunk(stderr.subarray(at, at + size), true)
      at += size
    }
    if (ending === 'early') {
      rec.endedEarly()
    } else if (ending === 'refused') {
      rec.stderrChunk(Buffer.from(unfinished.slice(half)), false)
    }
    const record = await rec.finalize(
      new AbortController().signal,
      rawOutputCutoff(performance.now() + 60_000),
    )
    assert.ok(record, `${name}: no record`)
    return { record, known }
  }

  /** No piece of a known secret in any view of the record. */
  function assertNothingLeaked(
    name: string,
    { record, known }: Awaited<ReturnType<typeof turnFrom>>,
  ) {
    const texts = views(record)
    for (const { value, label } of known) {
      for (const piece of pieces(value)) {
        assert.ok(
          !texts.some((text) => text.includes(piece)),
          `${name}: a piece of ${label} reached the record`,
        )
      }
    }
  }

  /** The redaction steps alone kept the rule: the final check withheld no line. */
  function assertNoneWithheld(name: string, { record }: Awaited<ReturnType<typeof turnFrom>>) {
    const text = `${record.stdout.text}\n${record.stderr.text}`
    assert.ok(!text.includes('line withheld'), `${name}: the final check had to withhold a line`)
  }

  test('no piece of a known secret reaches the record', async () => {
    const executed = executedTuples('intake/raw-output-property', 'leaks')
    try {
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        executed.add(seed, 6)
        assertNothingLeaked(`seed ${seed}`, await turn(seed, true))
      }
    } finally {
      executed.report()
    }
  })

  test('no piece of a Claude token the recorder was never given reaches the record', async () => {
    const executed = executedTuples('intake/raw-output-property', 'unregistered')
    try {
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        executed.add(seed, 6)
        // Previews are left out: a piece without the `sk-ant-` prefix matches no pattern.
        const made = await turnFrom(generator(seed), `seed ${seed}`, false, [
          'CLAUDE_CODE_OAUTH_TOKEN',
        ])
        assertNothingLeaked(`seed ${seed}`, made)
      }
    } finally {
      executed.report()
    }
  })

  test('the redaction steps hold the rule without the final check withholding a line', async () => {
    const executed = executedTuples('intake/raw-output-property', 'withheld')
    try {
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        executed.add(seed, 6)
        // Previews are left out: no value matcher can find part of a value, so only the last check can.
        assertNoneWithheld(`seed ${seed}`, await turn(seed, false))
      }
    } finally {
      executed.report()
    }
  })

  /** One line of stderr, without its newline, and whether the record keeps it as printed. */
  interface PrintedLine {
    bytes: Buffer
    plain: boolean
  }

  /** A stderr line that is kept as printed, redacted, withheld, unescaped or not UTF-8. */
  function stderrLine(random: Random, secret: string): PrintedLine {
    const filler = random.word(random.int(400))
    const wide = random.pick(['é', '€', '😀', '']).repeat(random.int(60))
    const plain = `${wide} ${filler} ${wide}`
    return random.pick<() => PrintedLine>([
      () => ({ bytes: Buffer.from(plain), plain: true }),
      () => ({ bytes: Buffer.from(plain), plain: true }),
      () => ({ bytes: Buffer.from(`${wide} ${secret} ${filler}`), plain: false }),
      () => ({ bytes: Buffer.from(`${wide} ${unicodeEscaped(secret)}`), plain: false }),
      // A piece of the secret, which redaction leaves and the last check withholds.
      () => ({ bytes: Buffer.from(secret.slice(4, 16)), plain: false }),
      // The same, in a line whose redacted text is shorter than what was printed.
      () => ({
        bytes: Buffer.concat([
          Buffer.from(`${wide} \\u20ac /home/bench/ ${secret.slice(4, 16)} `),
          Buffer.from([0xff]),
        ]),
        plain: false,
      }),
      () => ({ bytes: Buffer.from(`${wide} \\u20ac\\ud83d\\ude00\\/ ${filler}`), plain: false }),
      () => ({ bytes: Buffer.from(`/home/bench/${filler} ${wide}`), plain: false }),
      // Ill-formed: a stray byte, a cut-short sequence and an encoded surrogate.
      () => ({
        bytes: Buffer.concat([
          Buffer.from([0xff, 0xe2, 0x82, 0x20, 0xf0, 0x9f, 0x98, 0x20, 0xed, 0xa0, 0x80, 0x20]),
          Buffer.from(plain),
        ]),
        plain: false,
      }),
    ])()
  }

  test('stderr kept and stderr omitted add up to what was printed, wherever the chunks split', async () => {
    const newline = Buffer.from('\n')
    const executed = executedTuples('intake/raw-output-property', 'stderr bytes')
    let exact = 0
    let withheld = 0
    try {
      for (let seed = 1; seed <= Math.ceil(SEEDS / 8); seed += 1) {
        executed.add(seed, 1)
        const random = generator(seed)
        const secret = `opaque-${random.word(24)}`
        const rec = new RawOutputRecorder({
          provider: 'claude',
          route: { kind: 'text' },
          secrets: [{ value: secret, label: 'A_LONG_LABEL_FOR_A_SECRET_VALUE' }],
          homes: ['/home/bench'],
        })
        rec.providerStarted()
        const printed: PrintedLine[] = []
        for (let size = 0; size < 90 * 1024; size += printed.at(-1)!.bytes.length + 1) {
          printed.push(stderrLine(random, secret))
        }
        // An early end cuts the unfinished token it stops in.
        const unfinished = secret.slice(0, random.int(20) + 2)
        const early = random.int(2) === 0
        printed.push({ bytes: Buffer.from(early ? `end ${unfinished}` : 'end'), plain: !early })
        const written = Buffer.concat(printed.flatMap(({ bytes }) => [bytes, newline])).subarray(
          0,
          -1,
        )
        for (let at = 0; at < written.length;) {
          const size = random.int(3000) + 1
          rec.stderrChunk(written.subarray(at, at + size), true)
          at += size
        }
        if (early) {
          rec.endedEarly()
        }
        const record = await rec.finalize(
          new AbortController().signal,
          rawOutputCutoff(performance.now() + 60_000),
        )
        assert.ok(record, `seed ${seed}: no record`)
        const [marker, first, ...rest] = record.stderr.text.split('\n')
        const omitted = record.stderr.bytes_omitted
        assert.strictEqual(marker, `[raw-output: ${omitted} bytes omitted]`, `seed ${seed}`)
        if (early) {
          const cut = `end [raw-output: cut: ${unfinished.length} bytes]`
          assert.strictEqual(rest.at(-1), cut, `seed ${seed}`)
        }
        // Lines are kept one for one, so the first one kept is this far from the end.
        const firstLine = printed[printed.length - rest.length - 1]!
        const after =
          rest.length +
          printed
            .slice(printed.length - rest.length)
            .reduce((sum, { bytes }) => sum + bytes.length, 0)
        for (const [index, line] of rest.entries()) {
          const size = /^\[raw-output: line withheld, (\d+) bytes\]$/.exec(line)?.[1]
          if (size !== undefined) {
            withheld += 1
            const { bytes } = printed[printed.length - rest.length + index]!
            assert.strictEqual(Number(size), bytes.length, `seed ${seed}: withheld line ${index}`)
          }
        }
        const before = written.length - after - firstLine.bytes.length
        assert.ok(omitted >= before, `seed ${seed}: ${omitted} omitted, ${before} before the tail`)
        assert.ok(omitted + after <= written.length, `seed ${seed}: ${omitted} omitted`)
        if (firstLine.plain) {
          exact += 1
          const kept = Buffer.byteLength(first!)
          assert.strictEqual(omitted + kept + after, written.length, `seed ${seed}`)
        }
      }
    } finally {
      executed.report()
    }
    assert.ok(exact > 0, 'no seed cut a line kept as printed')
    assert.ok(withheld > 0, 'no seed kept a withheld line')
  })

  // The same two rules, with fast-check choosing every draw, so a failure shrinks to a small turn.
  const TAPE = fc.array(fc.integer({ min: 0, max: 0xffffffff }), { maxLength: 2000, size: 'max' })

  test('fast-check: no piece of a known secret reaches the record', async () => {
    await check('intake/raw-output-property-fc', 'leaks', [TAPE], async (tape) => {
      assertNothingLeaked('tape', await turnFrom(taped(tape), 'tape', true))
    })
  })

  test('fast-check: the redaction steps hold the rule without the final check withholding a line', async () => {
    await check('intake/raw-output-property-fc', 'withheld', [TAPE], async (tape) => {
      assertNoneWithheld('tape', await turnFrom(taped(tape), 'tape', false))
    })
  })

  /** A JSON string body as a serializer that writes control characters as `\u00XX` writes it. */
  function controlsAsUnicode(text: string) {
    return [...text]
      .map((c) => {
        if (c === '\\' || c === '"') {
          return `\\${c}`
        }
        return c < ' ' ? unicodeEscaped(c) : c
      })
      .join('')
  }

  /**
   * Text behind `depth` layers of JSON string quoting, each written by a serializer chosen at
   * random: `JSON.stringify`, one that writes control characters as `\u00XX`, or, innermost only,
   * one that writes every character as `\uXXXX`.
   */
  function quotedLayers(random: Random, text: string, depth: number) {
    let quoted = text
    for (let layer = 0; layer < depth; layer += 1) {
      const styles = layer === 0 ? 3 : 2
      const style = random.int(styles)
      if (style === 0) {
        quoted = JSON.stringify(quoted).slice(1, -1)
      } else if (style === 1) {
        quoted = controlsAsUnicode(quoted)
      } else {
        quoted = unicodeEscaped(quoted)
      }
    }
    return quoted
  }

  /** An ANSI control sequence: parameters, perhaps an intermediate byte, and any final byte. */
  function controlSequence(random: Random) {
    const parameters = Array.from({ length: random.int(4) }, () =>
      random.pick([...'0123456789;:?']),
    ).join('')
    const intermediate = random.int(4) === 0 ? random.pick([...' !"#$%&\'()*+,-./']) : ''
    const finals = [...'@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~']
    return `\u001b[${parameters}${intermediate}${random.pick(finals)}`
  }

  /** Padding a tool could print between `Bearer` and its token, each unit quoted its own way. */
  function bearerPadding(random: Random, units: number) {
    const parts: string[] = []
    for (let n = 0; n < units; n += 1) {
      const unit =
        random.int(5) === 0
          ? controlSequence(random)
          : random.pick([' ', '\t', '\n', '\r', '\f', '\b', ' '])
      parts.push(quotedLayers(random, unit, random.int(5)))
    }
    // A sequence ending in `\` just before the token, where its final byte can pair with the token.
    if (random.int(3) === 0) {
      parts.push(quotedLayers(random, `\u001b[${random.int(10)}\\`, random.int(3)))
    }
    return parts.join('')
  }

  /** Characters that can continue a bearer token, so none may follow its placeholder. */
  const TOKEN_CHAR = /[A-Za-z0-9._~+/=-]/

  /** A Claude tool result carrying `content`, fed as `AgentChild` reports an accepted line. */
  function toolResultLine(rec: RawOutputRecorder, content: string) {
    const frame = {
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content }] },
    }
    const raw = Buffer.from(JSON.stringify(frame))
    rec.stdoutChunk(raw.length + 1)
    rec.stdoutLine(raw, JSON.parse(raw.toString()))
  }

  test('a token after Bearer is redacted whatever escape layers its padding is behind', async () => {
    const tail = 'TAILWORD'
    let tailsChecked = 0
    let withheldCount = 0
    const executed = executedTuples('intake/raw-output-property', 'bearer')
    try {
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        executed.add(seed, 1)
        const random = generator(seed)
        const word = random.pick(['Bearer', 'bearer', 'BEARER', 'BeArEr'])
        const units = random.int(120)
        // A token may begin with what reads as the rest of an escape after a sequence's final `\`.
        const lead = random.pick([
          '',
          '',
          'u00e9',
          'u0009',
          'u005c',
          'u0041',
          'n',
          't',
          'b',
          'f',
          'r',
        ])
        const token = `${lead}${random.word(4)}q${random.word(random.int(20) + 20)}`
        const ending = random.pick([` ${tail}`, `, ${tail}`, `\t${tail}`, `" ${tail}`])
        const text = `header: ${word}${bearerPadding(random, units)}${token}${ending}`
        const quoted = random.int(4)
        let content = text
        for (let layer = 0; layer < quoted; layer += 1) {
          content = JSON.stringify(content)
        }
        const route = random.pick(['stderr', 'early stderr', 'tool result'] as const)
        const input = `seed ${seed}, ${route}, quoted ${quoted}: ${JSON.stringify(text)}`

        const rec = new RawOutputRecorder({
          provider: 'claude',
          route: { kind: 'text' },
          secrets: [],
        })
        rec.providerStarted()
        if (route === 'tool result') {
          toolResultLine(rec, content)
        } else if (route === 'stderr') {
          rec.stderrChunk(Buffer.from(`${content}\n`), true)
        } else {
          rec.stderrChunk(Buffer.from(content), true)
          rec.endedEarly()
        }
        const record = await rec.finalize(
          new AbortController().signal,
          rawOutputCutoff(performance.now() + 60_000),
        )
        assert.ok(record, `${input}: no record`)

        const texts = views(record)
        for (const piece of pieces(token)) {
          assert.ok(!texts.some((kept) => kept.includes(piece)), `${input}: the token was kept`)
        }
        assert.ok(!texts.some((kept) => /bearer/i.test(kept)), `${input}: a Bearer word was kept`)
        // Redaction alone holds the rule: the final check never has to withhold a line.
        const kept = `${record.stdout.text}\n${record.stderr.text}`
        assert.ok(!kept.includes('line withheld'), `${input}: the final check withheld a line`)
        // A span never stops inside a token, so no part of one follows its placeholder.
        for (const view of texts) {
          for (const match of view.matchAll(/\[redacted: authorization\]/g)) {
            const next = view[match.index + match[0].length] ?? ''
            assert.ok(!TOKEN_CHAR.test(next), `${input}: a token's end followed its placeholder`)
          }
        }
        // Existing refusals keep text only as its size before any span is found: tool output whose
        // colour codes leave too many brackets unclosed, and text whose `\uXXXX` escapes nest deeper
        // than the record's decoder reads. Otherwise the span shows, or an early end cut it.
        const withheld = ['too much embedded JSON to inspect', 'too deeply escaped'].some(
          (marker) => kept.includes(marker),
        )
        const shown =
          kept.includes('[redacted: authorization]') || kept.includes('[raw-output: cut:')
        assert.ok(withheld || shown, `${input}: no placeholder shows the span`)
        withheldCount += withheld ? 1 : 0
        // Every padding unit is at least one character, so after 64 of them the token starts past
        // the reach, and only the token may go. An early end may cut the text after it.
        if (units >= 64 && !withheld && route !== 'early stderr') {
          tailsChecked += 1
          assert.ok(
            texts.some((kept) => kept.includes(tail)),
            `${input}: the tail was redacted too`,
          )
        }
      }
      assert.ok(tailsChecked >= SEEDS / 10, `only ${tailsChecked} seeds checked the tail`)
      // Most seeds must reach redaction, or the rule is barely tested.
      assert.ok(withheldCount <= SEEDS / 4, `${withheldCount} seeds were withheld before redaction`)
    } finally {
      executed.report()
    }
  })

  test('raw text cut before any kept character decodes to the kept text before it', () => {
    // Stderr's early-end cut slices the raw text where a kept character starts, and relies on this.
    const pieces = [
      '\\',
      'u',
      '005c',
      '5c',
      'c',
      '/',
      'a',
      'u00',
      '\\u005c',
      '\\u0075',
      '\\/',
      '\\\\',
    ]
    const executed = executedTuples('intake/raw-output-property', 'raw-text-cut')
    try {
      for (let seed = 1; seed <= 20 * SEEDS; seed += 1) {
        executed.add(seed, 1)
        const random = generator(seed)
        const raw = Array.from({ length: random.int(24) + 1 }, () => random.pick(pieces)).join('')
        const kept = decodedWithStarts(raw)
        if (!kept) {
          continue
        }
        for (let at = 0; at <= kept.text.length; at += 1) {
          const before = decodedFully(raw.slice(0, startOf(kept, at)))
          assert.strictEqual(
            before,
            kept.text.slice(0, at),
            `seed ${seed}, ${JSON.stringify(raw)}, at ${at}`,
          )
        }
      }
    } finally {
      executed.report()
    }
  })

  /** Where a shape is written: bare, as a rollout line, or as a rollout line's turn item. */
  type Envelope = 'bare' | 'rollout' | 'turnItem'

  /**
   * One reasoning shape the pinned Codex CLI (0.166.0) or Claude Code can print, holding `text`,
   * with its `type` first as both serializers write it, and the envelopes it is written in.
   * Sources are cited on `codexRollout` and `codexEventDeltas` in the fixtures.
   */
  function reasoningShape(random: Random, text: string) {
    const delta = (type: string, index: string) => ({
      type,
      thread_id: 'thr_1',
      turn_id: 'turn_1',
      item_id: 'rs_1',
      delta: text,
      [index]: 0,
    })
    const shapes: [() => Record<string, unknown>, Envelope[]][] = [
      [() => ({ type: 'thinking', thinking: text, signature: 's' }), ['bare']],
      [() => ({ type: 'agent_reasoning', text }), ['bare', 'rollout']],
      [() => ({ type: 'agent_reasoning_raw_content', text }), ['bare', 'rollout']],
      [() => delta('reasoning_content_delta', 'summary_index'), ['bare']],
      [() => delta('reasoning_raw_content_delta', 'content_index'), ['bare']],
      [
        () => ({ type: 'Reasoning', id: 'rs_1', summary_text: [text], raw_content: [] }),
        ['bare', 'turnItem'],
      ],
      [
        () => ({ type: 'Reasoning', id: 'rs_1', summary_text: [], raw_content: [text] }),
        ['bare', 'turnItem'],
      ],
      [() => ({ type: 'reasoning', id: 'rs_1', summary: [text], content: [] }), ['bare']],
      // The pinned serializer writes content only when it holds a `reasoning_text` part.
      [
        () => ({
          type: 'reasoning',
          summary: [{ type: 'summary_text', text }],
          content: [{ type: 'reasoning_text', text }],
          encrypted_content: null,
        }),
        ['bare', 'rollout'],
      ],
      [() => ({ type: 'summary_text', text }), ['bare']],
      [
        () => ({
          method: random.pick(['item/reasoning/summaryTextDelta', 'item/reasoning/textDelta']),
          params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'rs_1', delta: text },
        }),
        ['bare'],
      ],
    ]
    const [shape, envelopes] = random.pick(shapes)
    return { shape: shape(), envelope: random.pick(envelopes) }
  }

  /** A value with every object's keys in reverse order, as a tool that reorders them may print. */
  function reversedKeys(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map(reversedKeys)
    }
    if (value && typeof value === 'object') {
      const entries = Object.entries(value).reverse()
      return Object.fromEntries(entries.map(([key, item]) => [key, reversedKeys(item)]))
    }
    return value
  }

  /** A value with every object's keys sorted, as `jq -S` prints it. */
  function sortedKeys(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map(sortedKeys)
    }
    if (value && typeof value === 'object') {
      const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
      return Object.fromEntries(entries.map(([key, item]) => [key, sortedKeys(item)]))
    }
    return value
  }

  /** A shape in one of its envelopes, with its property names spelled. */
  function quotedReasoning(random: Random, text: string) {
    const { shape, envelope } = reasoningShape(random, text)
    const spelledShape = Object.fromEntries(
      Object.entries(shape).map(([key, value]) => [spelled(random, key), value]),
    )
    const envelopes: Record<Envelope, () => unknown> = {
      bare: () => spelledShape,
      rollout: () => ({
        timestamp: '2026-12-10T09:00:00.000Z',
        type: shape.type === 'reasoning' ? 'response_item' : 'event_msg',
        payload: spelledShape,
      }),
      turnItem: () => ({
        timestamp: '2026-12-10T09:00:00.000Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          thread_id: 'thr_1',
          turn_id: 'turn_1',
          item: spelledShape,
        },
      }),
    }
    const wrapped = envelopes[envelope]()
    // Keys sorted or reversed can put the reasoning before its `type` or `method`.
    const orders = [() => wrapped, () => sortedKeys(wrapped), () => reversedKeys(wrapped)]
    const ordered = random.pick(orders)()
    return JSON.stringify(ordered, null, random.pick([0, 2]))
  }

  type QuotingRoute =
    'Claude tool output' | 'Claude assistant text' | 'Codex reply' | 'Codex command output'

  /** A frame of `route` carrying `content` where that route prints text. */
  function quotingFrame(route: QuotingRoute, content: string) {
    const frames: Record<QuotingRoute, unknown> = {
      'Claude tool output': {
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content }] },
      },
      'Claude assistant text': {
        type: 'assistant',
        message: { content: [{ type: 'text', text: content }] },
      },
      'Codex reply': {
        method: 'item/completed',
        params: { item: { type: 'agentMessage', id: 'm', text: content } },
      },
      'Codex command output': {
        method: 'item/completed',
        params: { item: { type: 'commandExecution', id: 'c', aggregatedOutput: content } },
      },
    }
    return frames[route]
  }

  test('reasoning quoted in any pinned shape, depth or route is kept as written', async () => {
    let cut = 0
    let kept = 0
    const executed = executedTuples('intake/raw-output-property', 'quoted-reasoning')
    try {
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        executed.add(seed, 1)
        const random = generator(seed)
        // Reasoning about JSON or code quotes braces and quotes, which must not end its string.
        const punctuation = random.pick(['', 'quote "} ', '{"text": ', 'a \\"} b '])
        const text = `${punctuation}${REASONING} ${random.word(8)}`
        let quoted = quotedReasoning(random, text)
        // A line cut inside its reasoning text or just after it, which no parse covers. A preview
        // may then close it with the wrong bracket.
        const whole = random.int(4) !== 0
        if (!whole) {
          const inside = quoted.indexOf(REASONING) + REASONING.length + random.int(6)
          const after = quoted.indexOf('"', quoted.indexOf(REASONING)) + 1
          quoted = quoted.slice(0, random.pick([inside, after])) + random.pick(['', ']', '}', ')'])
          cut += 1
        }
        // Quoted JSON may not parse inside the text; it is kept as text all the same.
        const layers = random.int(3)
        for (let layer = layers; layer > 0; layer -= 1) {
          quoted = JSON.stringify(quoted)
        }
        const prefix = `kept${random.word(6)}`
        const content = `${prefix} log:\n${quoted}\nend`
        const route = random.pick([
          'Claude tool output',
          'Claude assistant text',
          'Codex reply',
          'Codex command output',
        ] as const)
        const input = `seed ${seed}, ${route}: ${JSON.stringify(content)}`

        const provider = route.startsWith('Claude') ? 'claude' : 'codex'
        const rec = new RawOutputRecorder({ provider, route: { kind: 'text' }, secrets: [] })
        rec.providerStarted()
        const raw = Buffer.from(JSON.stringify(quotingFrame(route, content)))
        rec.stdoutChunk(raw.length + 1)
        rec.stdoutLine(raw, JSON.parse(raw.toString()))
        const record = await rec.finalize(
          new AbortController().signal,
          rawOutputCutoff(performance.now() + 60_000),
        )
        assert.ok(record, `${input}: no record`)

        // With no secret in it, the text and its reasoning are kept, escapes read in the one form
        // the record keeps, unless the frame is kept as its size.
        const withheld = /too much embedded JSON|frame not inspected/.test(record.stdout.text)
        if (!withheld) {
          const texts = views(record)
          assert.ok(
            texts.some((view) => view.includes(prefix)),
            `${input}: ordinary output lost`,
          )
          assert.ok(
            texts.some((view) => view.includes(REASONING)),
            `${input}: reasoning lost`,
          )
          kept += 1
        }
      }
      assert.ok(cut >= SEEDS / 10, `only ${cut} seeds cut a line`)
      assert.ok(kept >= SEEDS / 2, `only ${kept} seeds kept their frame`)
    } finally {
      executed.report()
    }
  })
})
