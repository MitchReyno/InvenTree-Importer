import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { IntakeError } from '#/errors/intake-error.ts'
import { log, withLogContext, type LogRecord } from '#/events/log.ts'
import { startLogCapture } from '#test/support/logs.ts'
import { LogRedactor } from '#/redaction/log-redaction.ts'
import { quotingUndone } from '#/redaction/raw-output-redaction.ts'

useSystemClock()

describe('log-redaction-property', () => {
  /**
   * Rule 1: whatever a credential sits in and however it was escaped, no record holds it, and every
   * record stays one valid JSON line. Each seed plants registered secrets and credential shapes in
   * random fields, messages, details, stacks and nested causes.
   */

  const SEEDS = Number(process.env.LOG_REDACTION_SEEDS ?? 300)
  /** A piece of a planted secret this long, found anywhere, counts as a leak. */
  const PIECE = 10

  class PlantedFailure extends IntakeError {
    readonly code = 'planted_failure'
  }

  function generator(seed: number) {
    let state = seed >>> 0
    const next = () => {
      state = (state + 0x6d2b79f5) >>> 0
      let t = state
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const int = (limit: number) => Math.floor(next() * limit)
    const pick = <T>(items: readonly T[]) => items[int(items.length)]!
    const token = (
      length: number,
      alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz',
    ) => {
      let text = ''
      while (text.length < length) {
        text += alphabet[int(alphabet.length)]
      }
      return text
    }
    // Credentials always hold a digit, as real tokens do; prose filler never does.
    const credential = (length: number) => `${token(length - 2)}${int(10)}${int(10)}`
    return { int, pick, token, credential, next }
  }

  type Generator = ReturnType<typeof generator>

  const FILLER = [
    'the',
    'read',
    'failed',
    'while',
    'saving',
    'lot',
    'batch',
    'target',
    'refused',
    'quoted',
    'value',
  ]

  function prose(random: Generator, words: number) {
    return Array.from({ length: words }, () => random.pick(FILLER)).join(' ')
  }

  /** How a planted snippet is written into the text. */
  const ENCODINGS = ['raw', 'json', 'double_json', 'unicode', 'url'] as const
  type Encoding = (typeof ENCODINGS)[number]

  function encoded(snippet: string, encoding: Encoding) {
    switch (encoding) {
      case 'raw':
        return snippet
      case 'json':
        return JSON.stringify(snippet).slice(1, -1)
      case 'double_json':
        return JSON.stringify(JSON.stringify(snippet)).slice(1, -1)
      case 'unicode':
        return [...snippet]
          .map((char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
          .join('')
      case 'url':
        return encodeURIComponent(snippet)
    }
  }

  interface Plant {
    /** The text written into the record. */
    text: string
    /** The secret that must not survive. */
    secret: string
  }

  /** One credential, registered or found by its shape, written in one form. */
  function plant(random: Generator, registered: readonly string[]): Plant {
    const shape = random.int(8)
    if (shape <= 1) {
      const secret = random.pick(registered)
      return { text: encoded(secret, random.pick(ENCODINGS)), secret }
    }
    const quoting = random.pick(['raw', 'json', 'double_json'] as const)
    const secret = random.credential(20 + random.int(20))
    switch (shape) {
      case 2:
        return { text: encoded(`{"authorization":"Bearer ${secret}"}`, quoting), secret }
      case 3: {
        const hex = '0123456789abcdef'
        const key = `${random.token(20, hex)}${random.int(10)}`
        const inventory = random.pick([
          `inv-${key}-20261231`,
          `inv-2-${key}.${random.token(40, hex)}-20261231`,
        ])
        return { text: encoded(`Authorization: Token ${inventory}`, quoting), secret: inventory }
      }
      case 4:
        return { text: encoded(`key sk-ant-${secret}`, quoting), secret: `sk-ant-${secret}` }
      case 5: {
        const jwt = `eyJ${random.token(12)}.${random.token(16)}.${random.token(12)}`
        return { text: encoded(jwt, quoting), secret: jwt }
      }
      case 6:
        return { text: encoded(`postgres://intake:${secret}@db/intake`, quoting), secret }
      default:
        return { text: encoded(`postgres://intake@db/intake?password=${secret}`, quoting), secret }
    }
  }

  /** A string of about `length` characters with the plant somewhere in it, possibly at a cap. */
  function carrier(random: Generator, item: Plant, near?: number) {
    const before =
      near === undefined
        ? prose(random, 1 + random.int(6))
        : 'w'.repeat(Math.max(0, near - random.int(item.text.length)))
    return `${before} ${item.text} ${prose(random, random.int(5))}`
  }

  /** Every string in a parsed record, with each also read through its JSON quoting and URL encoding. */
  function readings(value: unknown, into: string[] = []) {
    if (typeof value === 'string') {
      into.push(value)
      const view = quotingUndone(value)?.text
      if (view) {
        into.push(view)
        try {
          into.push(decodeURIComponent(view))
        } catch {
          // Not URL-encoded text.
        }
      }
    } else if (Array.isArray(value)) {
      for (const item of value) {
        readings(item, into)
      }
    } else if (value !== null && typeof value === 'object') {
      for (const child of Object.values(value)) {
        readings(child, into)
      }
    }
    return into
  }

  function leaked(text: string, secret: string) {
    if (secret.length < PIECE) {
      return text.includes(secret)
    }
    for (let index = 0; index + PIECE <= secret.length; index += 1) {
      if (text.includes(secret.slice(index, index + PIECE))) {
        return true
      }
    }
    return false
  }

  function scenario(seed: number) {
    const random = generator(seed)
    const registered = [
      random.credential(40),
      `${random.token(3)}${random.int(10)}`,
      `${random.credential(12)}Bearer`,
      `p@ss/${random.credential(10)}:!`,
    ]
    const redactor = new LogRedactor([
      ...registered.map((value) => ({ value, kind: 'api key' })),
      // A short key equal to a fixed word must never change fixed text.
      { value: 'ready', kind: 'api key' },
    ])
    const plants: Plant[] = []
    const next = (near?: number) => {
      const item = plant(random, registered)
      plants.push(item)
      return carrier(random, item, near)
    }
    const caps = [undefined, undefined, 4096, 16384]
    const leaf = Object.assign(new Error(next(random.pick(caps))), {
      detail: next(random.pick(caps)),
      hint: next(),
    })
    leaf.stack = next(random.pick([undefined, 16384]))
    const aggregate = new AggregateError([leaf, new Error(next())], next())
    const error = new PlantedFailure(next(random.pick(caps)), {
      cause: random.int(2) === 0 ? aggregate : leaf,
      context: { lot_id: next() },
    })
    const captured = startLogCapture({ role: 'web', redactor })
    withLogContext({ request_id: next() }, () =>
      log.warn({
        event: 'match_settle_failed',
        lot_id: next(),
        generation: next(random.pick(caps)),
        error,
      }),
    )
    captured.stop()
    return { log: captured, plants, inputs: { registered, plants } }
  }

  test('no planted credential survives in any record, and every record is one valid JSON line', () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const { log, plants, inputs } = scenario(seed)
      const context = () => `seed ${seed}: ${JSON.stringify(inputs).slice(0, 4000)}`
      assert.strictEqual(log.lines.length, 1, context())
      const line = log.lines[0]!
      assert.ok(line.endsWith('\n') && !line.slice(0, -1).includes('\n'), context())
      const record = JSON.parse(line) as LogRecord
      assert.strictEqual(record.event, 'match_settle_failed', context())
      assert.strictEqual(record.level, 'warn', context())
      assert.strictEqual(record.role, 'web', context())
      const texts = readings(record)
      for (const { secret } of plants) {
        const found = texts.find((text) => leaked(text, secret))
        assert.strictEqual(
          found,
          undefined,
          `${context()}\nleaked ${secret} in ${found?.slice(0, 300)}`,
        )
      }
    }
  })
})
