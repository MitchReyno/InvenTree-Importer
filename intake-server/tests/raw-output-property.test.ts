import { test } from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { RawOutputRecorder, type RawOutputProvider } from '#/agents/raw-output.ts'
import { LEAK_WINDOW, unescapeJson } from '#/agents/raw-output-redaction.ts'

/**
 * The rule the recorder's redaction cases share: once escapes are undone, no text in the record
 * holds a piece of a known secret, and no reasoning text survives a reasoning field. Each seed
 * builds a turn from the shapes the cases came from, mixed at random.
 */

const SEEDS = 400
const REASONING = 'REASONINGMARK'

/** A small seeded generator (mulberry32), so a failing seed can be replayed. */
function generator(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (max: number) => Math.floor(next() * max)
  const pick = <T>(items: readonly T[]) => items[int(items.length)]!
  const word = (length: number) =>
    Array.from({ length }, () => pick([...'abcdefghijklmnopqrstuvwxyz0123456789'])).join('')
  return { next, int, pick, word }
}

type Random = ReturnType<typeof generator>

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

/** One secret as some printed form a CLI or tool could produce. */
function printed(random: Random, value: string) {
  const forms = [
    value,
    `Bearer ${value}`,
    `${value}${random.word(6)}`,
    JSON.stringify(value).slice(1, -1),
    unicodeEscaped(value),
  ]
  return random.pick(forms)
}

/** Tool output text: prose, secrets, and embedded JSON that may carry reasoning. */
function toolText(random: Random, known: readonly { value: string }[]) {
  const parts: string[] = []
  for (let n = random.int(5) + 1; n > 0; n -= 1) {
    const secret = random.pick(known).value
    const reasoning = {
      type: 'thinking',
      thinking: `${REASONING} ${random.word(8)}`,
      signature: 's',
    }
    const embedded = { [printed(random, secret)]: printed(random, secret), block: reasoning }
    parts.push(
      random.pick([
        `log line ${random.word(5)}`,
        `token=${printed(random, secret)}`,
        JSON.stringify(embedded),
        `prefix ${JSON.stringify(embedded)} suffix`,
        JSON.stringify(embedded, null, 2),
        JSON.stringify({ [JSON.stringify(reasoning)]: printed(random, secret) }),
        JSON.stringify({
          structuredContent: {
            method: 'item/reasoning/textDelta',
            params: { delta: `${REASONING} x` },
          },
        }),
      ]),
    )
  }
  return parts.join(random.pick(['\n', ' ', '\n\n']))
}

function frame(random: Random, provider: RawOutputProvider, known: readonly { value: string }[]) {
  const text = toolText(random, known)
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
            { type: 'thinking', thinking: `${REASONING} ${random.word(4)}`, signature: 'sig' },
            { type: 'text', text: `said ${printed(random, random.pick(known).value)}` },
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
      all.push(value, unescapeJson(value))
    } else if (Array.isArray(value)) {
      value.forEach(strings)
    } else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        all.push(key)
        strings(item)
      }
    }
  }
  for (const line of [...record.stdout.text.split('\n'), ...record.stderr.text.split('\n')]) {
    all.push(line, unescapeJson(line))
    try {
      strings(JSON.parse(line))
    } catch {
      /* Not JSON. */
    }
  }
  return all
}

/** The parts of a secret that are secret: past a credential's public format prefix. */
function pieces(value: string) {
  const secret = value.replace(/^(?:sk-ant-[a-z]+\d*-|sk-(?:proj-)?)/, '')
  const found: string[] = []
  for (let index = 0; index + LEAK_WINDOW <= secret.length; index += 1) {
    found.push(secret.slice(index, index + LEAK_WINDOW))
  }
  return found
}

async function turn(seed: number) {
  const random = generator(seed)
  const known = secrets(random)
  const provider = random.pick(['claude', 'codex'] as const)
  const rec = new RawOutputRecorder({ provider, route: { kind: 'text' }, secrets: known })
  rec.providerStarted()
  for (let n = random.int(6) + 1; n > 0; n -= 1) {
    const raw = Buffer.from(JSON.stringify(frame(random, provider, known)))
    rec.stdoutChunk(raw.length + 1)
    rec.stdoutLine(raw, JSON.parse(raw.toString()))
  }
  // Stderr carrying secrets, split at random points. An early ending stops partway through one.
  const ending = random.pick(['clean', 'early', 'refused'] as const)
  const lines = Array.from(
    { length: random.int(4) + 1 },
    () => `err ${printed(random, random.pick(known).value)}`,
  )
  const unfinished = random.pick(known).value
  const half = random.int(unfinished.length - 4) + 2
  const written =
    ending === 'clean' ? lines.join('\n') : `${lines.join('\n')}\nerr ${unfinished.slice(0, half)}`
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
  const record = await rec.finalize(new AbortController().signal, performance.now() + 60_000)
  assert.ok(record, `seed ${seed}: no record`)
  return { record, known }
}

test('no piece of a known secret and no reasoning text reaches the record', async () => {
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const { record, known } = await turn(seed)
    const texts = views(record)
    for (const { value, label } of known) {
      for (const piece of pieces(value)) {
        assert.ok(
          !texts.some((text) => text.includes(piece)),
          `seed ${seed}: a piece of ${label} reached the record`,
        )
      }
    }
    assert.ok(
      !texts.some((text) => text.includes(REASONING)),
      `seed ${seed}: reasoning text reached the record`,
    )
  }
})

test('the redaction steps hold the rule without the final check withholding a line', async () => {
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const { record } = await turn(seed)
    const text = `${record.stdout.text}\n${record.stderr.text}`
    assert.ok(
      !text.includes('line withheld'),
      `seed ${seed}: the final check had to withhold a line`,
    )
  }
})
