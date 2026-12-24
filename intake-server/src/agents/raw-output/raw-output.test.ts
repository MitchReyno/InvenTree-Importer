import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { systemClock } from '#/time/clock.ts'
import { assert, test, describe } from 'vitest'
import type { TestHooks } from '@invimport/test-kit'
import { homedir } from 'node:os'
import { performance } from 'node:perf_hooks'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { frameText, type WorkBudget } from './frames.ts'
import {
  nextCaptureUnit,
  RAW_OUTPUT_LIMITS,
  rawOutputCutoff,
  RawOutputRecorder,
  RawOutputSink,
  type RawOutputRecorderOptions,
} from './raw-output.ts'
import {
  bearerSpans,
  environmentSecrets,
  jwtSpans,
  partialEnding,
  Redactor,
  quotingUndone,
} from './redaction.ts'
import { sessionRawOutputRecorder } from '#/agents/session/session-raw-output.ts'
import {
  CANARY,
  HOME,
  claude,
  codex,
  codexQuotable,
  codexQuotedReasoning,
  stderr,
  transcriptLine,
} from '#test/fixtures/raw-output-frames.ts'

useSystemClock()

describe('raw-output', () => {
  const KIB = 1024

  function recorder(options: Partial<RawOutputRecorderOptions> = {}) {
    const rec = new RawOutputRecorder({
      provider: 'claude',
      route: { kind: 'text' },
      secrets: [
        { value: CANARY.capability, label: 'INTAKE_TOOL_CAPABILITY' },
        { value: CANARY.apiKey, label: 'ANTHROPIC_API_KEY' },
      ],
      homes: [HOME],
      ...options,
    })
    rec.providerStarted()
    return rec
  }

  /** Feeds one accepted line, as `AgentChild` reports it. */
  function line(rec: RawOutputRecorder, frame: unknown) {
    const raw = Buffer.from(JSON.stringify(frame))
    rec.stdoutChunk(raw.length + 1)
    rec.stdoutLine(raw, JSON.parse(raw.toString()))
  }

  function err(rec: RawOutputRecorder, text: string) {
    rec.stderrChunk(Buffer.from(text), true)
  }

  async function finish(rec: RawOutputRecorder, cutoff = performance.now() + 60_000) {
    const record = await rec.finalize(new AbortController().signal, rawOutputCutoff(cutoff))
    assert.ok(record, 'expected a record')
    return record
  }

  /**
   * Holds the monotonic clock still for the test, so finalizing many lines on a slow runner
   * cannot pass the finalizer's time backstop and leave size markers in place of lines.
   */
  function stopClock(t: TestHooks) {
    const at = performance.now()
    useClock(t, { ...systemClock, now: () => at })
  }

  function lines(record: RawOutputCaptureDto) {
    return record.stdout.text.split('\n')
  }

  function noCanary(record: RawOutputCaptureDto, ...values: string[]) {
    const text = JSON.stringify(record)
    for (const value of values) {
      assert.ok(!text.includes(value), `canary ${value.slice(0, 12)}… leaked`)
      for (let size = 12; size < value.length; size += 6) {
        assert.ok(!text.includes(value.slice(0, size)), `a prefix of ${value.slice(0, 12)}… leaked`)
      }
    }
  }

  /** A recognized Claude frame whose serialized line is exactly `bytes` long. */
  function sized(bytes: number, seq: number) {
    const base = JSON.stringify({ type: 'system', subtype: 'status', seq, text: '' })
    return {
      type: 'system',
      subtype: 'status',
      seq,
      text: 'a '.repeat(bytes).slice(0, bytes - base.length),
    }
  }

  // 1.2.1 Head, tail, gap and totals.

  /** The bytes `text` adds to the stored record: its JSON-escaped UTF-8 length, quotes excluded. */
  function stored(text: string) {
    return Buffer.byteLength(JSON.stringify(text)) - 2
  }

  /** The bytes a kept line adds to the stored record, with its stored `\n` separator. */
  function storedLine(text: string) {
    return stored(text) + 2
  }

  /** A recognized Claude frame whose line, with its separator, adds exactly `bytes` stored. */
  function storedSized(bytes: number, seq: number) {
    const frame = sized(200, seq)
    const overhead = storedLine(JSON.stringify({ ...frame, text: '' }))
    return { ...frame, text: 'a '.repeat(bytes).slice(0, bytes - overhead) }
  }

  /** A tool result of plain text, numbered first, whose line is `bytes` long as printed. */
  function toolLine(bytes: number, seq: number) {
    const base = JSON.stringify(claude.toolResult(`${seq} `))
    return claude.toolResult(`${seq} ` + 'a '.repeat(bytes).slice(0, bytes - base.length))
  }

  /** The number at the start of a kept tool result's text. */
  function toolSeq(text: string) {
    return Number.parseInt(JSON.parse(text).message.content[0].content, 10)
  }

  /** How many of `sizes`, newest last, fit `budget` stored bytes taken from the newest. */
  function newestFitting(sizes: number[], budget: number) {
    let total = 0
    let count = 0
    for (let index = sizes.length - 1; index >= 0 && total + sizes[index]! <= budget; index -= 1) {
      total += sizes[index]!
      count += 1
    }
    return count
  }

  /** The tail's budget for lines, after the room it keeps for its markers. */
  const TAIL_LINES_BUDGET = 512 * KIB - 256

  test('the head keeps whole lines up to exactly 64 KiB stored', async () => {
    const rec = recorder()
    // 64 lines that each add 1 KiB stored, then enough to leave a gap after the head.
    for (let n = 0; n < 64; n += 1) {
      line(rec, storedSized(1024, n))
    }
    for (let n = 64; n < 800; n += 1) {
      line(rec, storedSized(1024, n))
    }
    const record = await finish(rec)
    const kept = lines(record)
    const gap = kept.findIndex((text) => text.startsWith('[raw-output:'))
    assert.strictEqual(gap, 64)
    assert.deepEqual(
      kept.slice(0, 64).map((text) => JSON.parse(text).seq),
      Array.from({ length: 64 }, (_, n) => n),
    )
  })

  test('a line one byte over the head is left out of it', async (t) => {
    stopClock(t)
    const rec = recorder()
    for (let n = 0; n < 63; n += 1) {
      line(rec, storedSized(1024, n))
    }
    line(rec, storedSized(1025, 63))
    for (let n = 64; n < 800; n += 1) {
      line(rec, storedSized(1024, n))
    }
    const record = await finish(rec)
    const kept = lines(record)
    assert.strictEqual(
      kept.findIndex((text) => text.startsWith('[raw-output:')),
      63,
    )
    assert.ok(!kept.some((text) => text.startsWith('{') && JSON.parse(text).seq === 63))
  })

  test('a long turn keeps its start and end with a gap marker and totals', async (t) => {
    stopClock(t)
    const rec = recorder()
    const count = 4000
    const size = 786
    const sizes: number[] = []
    for (let n = 0; n < count; n += 1) {
      const frame = toolLine(size, n)
      sizes.push(storedLine(JSON.stringify(frame)))
      line(rec, frame)
    }
    const record = await finish(rec)
    const kept = lines(record)
    const gapAt = kept.findIndex((text) => text.startsWith('[raw-output:'))
    const head = kept.slice(0, gapAt).map(toolSeq)
    const tail = kept.slice(gapAt + 1).map(toolSeq)
    const headLines = newestFitting(sizes.slice(0, 200).reverse(), 64 * KIB)
    const tailLines = newestFitting(sizes, TAIL_LINES_BUDGET)
    assert.deepEqual(
      head,
      Array.from({ length: headLines }, (_, n) => n),
    )
    assert.deepEqual(
      tail,
      Array.from({ length: tailLines }, (_, n) => count - tailLines + n),
    )
    assert.strictEqual(
      kept[gapAt],
      `[raw-output: ${count - headLines - tailLines} lines, ${record.stdout.bytes_omitted} bytes omitted]`,
    )
    assert.ok(stored(kept.slice(0, gapAt).join('\n')) <= 64 * KIB)
    assert.ok(stored(kept.slice(gapAt).join('\n')) <= 512 * KIB)
    assert.strictEqual(record.stdout.lines_read, count)
    assert.strictEqual(record.stdout.bytes_read, count * (size + 1))
    assert.strictEqual(record.stdout.lines_omitted, count - headLines - tailLines)
    assert.strictEqual(record.stdout.bytes_omitted, record.stdout.lines_omitted * size)
  })

  test('a first line larger than the head goes to the tail, kept whole when it fits there', async () => {
    const rec = recorder()
    line(rec, { type: 'system', subtype: 'status', text: 'b '.repeat(35 * KIB) })
    // The live head holds nothing over its budget; the ring counts the line instead.
    assert.ok((Reflect.get(rec, 'headBytes') as number) <= RAW_OUTPUT_LIMITS.headBytes)
    const record = await finish(rec)
    assert.strictEqual(JSON.parse(lines(record)[0]!).text.length, 70 * KIB)
  })

  test('a 70 KiB first line leaves no head, and the tail keeps the newest lines that fit', async (t) => {
    stopClock(t)
    const rec = recorder()
    line(rec, toolLine(70 * KIB, 0))
    const sizes: number[] = []
    // Printed, these pass 512 KiB, so the first line and the oldest of them are left out.
    for (let n = 1; n <= 700; n += 1) {
      const frame = toolLine(1000, n)
      sizes.push(storedLine(JSON.stringify(frame)))
      line(rec, frame)
    }
    const record = await finish(rec)
    const kept = lines(record)
    assert.match(kept[0]!, /^\[raw-output: \d+ lines, \d+ bytes omitted\]$/)
    const tailLines = newestFitting(sizes, TAIL_LINES_BUDGET)
    assert.deepEqual(
      kept.slice(1).map(toolSeq),
      Array.from({ length: tailLines }, (_, n) => 701 - tailLines + n),
    )
  })

  test('a first line near the step limit is never held by the live head', async () => {
    const rec = recorder()
    // Many short strings, so the walk keeps them rather than one size placeholder.
    line(rec, {
      type: 'system',
      subtype: 'status',
      items: Array.from({ length: 60_000 }, () => 'word'),
    })
    assert.strictEqual(Reflect.get(rec, 'headBytes'), 0)
    const record = await finish(rec)
    assert.ok(record.stdout.bytes_kept <= RAW_OUTPUT_LIMITS.tailBytes)
    assert.match(record.stdout.text, /\[raw-output: line cut, \d+ bytes before the cut\]$/)
  })

  // 1.2.2 Stderr.

  test('nested quoting in stderr cannot survive the capture boundary', async () => {
    const key = 'fixture-worker-key'
    const rec = recorder({ secrets: [{ value: key, label: 'API_KEY' }] })
    const escaped = [...key]
      .map((char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
      .join('')
    err(rec, 'ordinary diagnostic\n' + key + '\n' + JSON.stringify(JSON.stringify(escaped)) + '\n')
    const record = await finish(rec)
    assert.ok(record.stderr.text.includes('ordinary diagnostic'))
    assert.ok(!quotingUndone(JSON.stringify(record))?.text.includes(key))
    assert.match(record.stderr.text, /redacted: API_KEY/)
  })

  test('the stderr tail is cut on a UTF-8 boundary with an omission marker', async () => {
    const rec = recorder()
    err(rec, '€'.repeat(30 * KIB))
    const record = await finish(rec)
    assert.ok(record.stderr.bytes_kept <= 64 * KIB)
    assert.ok(!record.stderr.text.includes('�'))
    assert.match(record.stderr.text, /^\[raw-output: \d+ bytes omitted\]\n€/)
    assert.strictEqual(record.stderr.bytes_read, 90 * KIB)
  })

  for (const ending of ['a stdout refusal', 'cancellation'] as const) {
    test(`half an opaque canary on stderr before ${ending} is cut, not kept`, async () => {
      const rec = recorder({
        secrets: [{ value: CANARY.opaque, label: 'PROVIDER_TOKEN' }],
      })
      err(rec, `request failed, token=${CANARY.opaque.slice(0, 20)}`)
      if (ending === 'a stdout refusal') {
        rec.stdoutRefused(300 * KIB, 'frame limit')
      }
      rec.endedEarly()
      const record = await finish(rec)
      assert.match(record.stderr.text, /^request failed, \[raw-output: cut: \d+ bytes\]$/)
      noCanary(record, CANARY.opaque)
    })
  }

  test('a pattern-only canary split across stderr chunks is redacted whole', async () => {
    const rec = recorder()
    const unseen = 'sk-ant-oat01-unseenByEitherRead0123456789'
    err(rec, `token ${unseen.slice(0, 15)}`)
    err(rec, `${unseen.slice(15)} rejected\n`)
    err(rec, 'Authorization: Bearer abcdefgh')
    err(rec, 'ijklmnop1234\n')
    const record = await finish(rec)
    assert.strictEqual(
      record.stderr.text,
      'token [redacted: anthropic key] rejected\nAuthorization: [redacted: authorization]',
    )
    noCanary(record, unseen, 'abcdefghijklmnop1234')
  })

  test('an opaque canary across the tail cut leaves no part of itself', async () => {
    const rec = recorder({ secrets: [{ value: CANARY.opaque, label: 'PROVIDER_TOKEN' }] })
    // The canary straddles the point 64 KiB from the end.
    const after = 'z'.repeat(64 * KIB - 70) + '\n'
    err(rec, 'x'.repeat(10 * KIB) + CANARY.opaque.slice(0, 16))
    err(rec, CANARY.opaque.slice(16) + after)
    const record = await finish(rec)
    noCanary(record, CANARY.opaque)
  })

  test('an opaque canary across the stderr refusal boundary leaves only a cut marker', async () => {
    const rec = recorder({ secrets: [{ value: CANARY.opaque, label: 'PROVIDER_TOKEN' }] })
    err(rec, `line one\n${CANARY.opaque.slice(0, 18)}`)
    rec.stderrChunk(Buffer.from(CANARY.opaque.slice(18)), false)
    rec.endedEarly()
    const record = await finish(rec)
    assert.match(record.stderr.text, /^line one\n\[raw-output: cut: 18 bytes\]$/)
    assert.strictEqual(record.stderr.bytes_refused, CANARY.opaque.length - 18)
    noCanary(record, CANARY.opaque)
  })

  // 1.2.3 Exact values, environment values and patterns.

  test('known values are redacted plain and JSON-escaped, also split across stderr chunks', async () => {
    const quoted = 'pa"ss\\word-canary-123'
    const rec = recorder({ secrets: [{ value: quoted, label: 'DB_PASSWORD' }] })
    line(rec, { type: 'system', subtype: 'status', text: `value ${quoted} here` })
    err(rec, `escaped ${JSON.stringify(quoted).slice(1, 12)}`)
    err(rec, `${JSON.stringify(quoted).slice(12, -1)} and plain ${quoted}\n`)
    const record = await finish(rec)
    assert.strictEqual(JSON.parse(lines(record)[0]!).text, 'value [redacted: DB_PASSWORD] here')
    assert.strictEqual(
      record.stderr.text,
      'escaped [redacted: DB_PASSWORD] and plain [redacted: DB_PASSWORD]\n',
    )
    assert.strictEqual(record.redactions, 3)
  })

  test('a capability used as a property name is redacted', async () => {
    const rec = recorder()
    line(rec, { type: 'system', subtype: 'status', headers: { [CANARY.capability]: 'x' } })
    const record = await finish(rec)
    assert.deepEqual(JSON.parse(lines(record)[0]!).headers, {
      '[redacted: INTAKE_TOOL_CAPABILITY]': 'x',
    })
    noCanary(record, CANARY.capability)
  })

  test('property names that collide after redaction keep only a size marker', async () => {
    const rec = recorder()
    line(rec, {
      type: 'system',
      subtype: 'status',
      names: { [CANARY.capability]: 1, '[redacted: INTAKE_TOOL_CAPABILITY]': 2 },
    })
    line(rec, {
      type: 'system',
      subtype: 'status',
      names: { 'sk-ant-api03-firstCollidingKey': 1, 'sk-ant-api03-otherCollidingKey': 2 },
    })
    const record = await finish(rec)
    assert.deepEqual(
      lines(record).map((text) => text.replace(/\d+ bytes/, 'N bytes')),
      ['[raw-output: frame not inspected, N bytes]', '[raw-output: frame not inspected, N bytes]'],
    )
    noCanary(record, CANARY.capability, 'firstCollidingKey')
  })

  test('secret-named environment values of 8 characters or more are known, named by variable', () => {
    const secrets = environmentSecrets({
      GITHUB_TOKEN: 'ghp_canary12345',
      SHORT_KEY: 'abc',
      DB_PASSWORD: 'hunter2-canary',
      PATH: '/usr/bin:/bin',
      MY_CREDENTIALS: 'cred-canary-0001',
    })
    assert.deepEqual(secrets.map((secret) => secret.label).sort(), [
      'DB_PASSWORD',
      'GITHUB_TOKEN',
      'MY_CREDENTIALS',
    ])
  })

  test('API key, Bearer and JWT patterns are redacted on stdout and stderr', async () => {
    const rec = recorder({ secrets: [] })
    line(rec, {
      type: 'system',
      subtype: 'status',
      text: `key sk-proj-canary0123456789abcdef jwt ${CANARY.jwt} header Bearer canary-bearer-value`,
    })
    err(rec, `sk-ant-api03-patternOnlyCanary0123 and ${CANARY.jwt}\n`)
    const record = await finish(rec)
    assert.strictEqual(
      JSON.parse(lines(record)[0]!).text,
      'key [redacted: api key] jwt [redacted: jwt] header [redacted: authorization]',
    )
    assert.strictEqual(record.stderr.text, '[redacted: anthropic key] and [redacted: jwt]\n')
  })

  // 1.2.4 Base64.

  test('base64 of 2 KiB or more becomes a placeholder; shorter base64 is kept', async () => {
    const rec = recorder()
    const image = Buffer.alloc(3 * KIB, 7).toString('base64')
    const short = Buffer.alloc(300, 7).toString('base64')
    line(
      rec,
      claude.toolResult([
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } },
        { type: 'text', text: short },
      ]),
    )
    const record = await finish(rec)
    const content = JSON.parse(lines(record)[0]!).message.content[0].content
    assert.strictEqual(content[0].source.data, `[base64: ${image.length} bytes]`)
    assert.strictEqual(content[0].source.media_type, 'image/png')
    assert.strictEqual(content[1].text, short)
  })

  // 1.2.5 Reasoning.

  test('Claude thinking is kept; its signature, redacted data and thinking fragments keep their size', async () => {
    const rec = recorder()
    line(rec, claude.thinking)
    line(rec, claude.thinkingDelta)
    line(rec, claude.signatureDelta)
    line(rec, {
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: '', signature: 'STARTSIG01' },
      },
    })
    line(rec, {
      type: 'assistant',
      message: { content: [{ type: 'thinking', thinking: 'short', signature: null }] },
    })
    const record = await finish(rec)
    const [assistant, delta, signature, start, unsigned] = lines(record).map((text) =>
      JSON.parse(text),
    )
    assert.deepEqual(assistant.message.content.slice(0, 2), [
      {
        type: 'thinking',
        thinking: 'Private chain of thought.',
        signature: '[encrypted reasoning: 15 bytes]',
      },
      { type: 'redacted_thinking', data: '[encrypted reasoning: 19 bytes]' },
    ])
    assert.strictEqual(assistant.message.content[2].text, 'Reading the label now.')
    assert.deepEqual(delta.event.delta, {
      type: 'thinking_delta',
      thinking: '[reasoning: 22 bytes]',
    })
    assert.deepEqual(signature.event.delta, {
      type: 'signature_delta',
      signature: '[encrypted reasoning: 12 bytes]',
    })
    assert.deepEqual(start.event.content_block, {
      type: 'thinking',
      thinking: '',
      signature: '[encrypted reasoning: 10 bytes]',
    })
    assert.deepEqual(unsigned.message.content[0], {
      type: 'thinking',
      thinking: 'short',
      signature: null,
    })
    assert.ok(!/EqQBCkYI|EmwKAhgB|STARTSIG/.test(record.stdout.text))
  })

  test('Codex reasoning items are kept and their deltas keep their size', async () => {
    const rec = recorder({ provider: 'codex' })
    const frames = [
      codex.initialized,
      codex.reasoningStarted,
      codex.summaryDelta,
      codex.textDelta,
      codex.partAdded,
      codex.reasoningCompleted,
      codex.agentDelta,
      codex.turnCompleted,
    ]
    for (const frame of frames) {
      line(rec, frame)
    }
    const record = await finish(rec)
    const kept = lines(record).map((text) => JSON.parse(text))
    assert.strictEqual(kept[0].result.userAgent, codex.initialized.result.userAgent)
    assert.deepEqual(kept[1].params.item, codex.reasoningStarted.params.item)
    assert.strictEqual(kept[2].params.delta, '[reasoning: 17 bytes]')
    assert.strictEqual(kept[2].params.itemId, 'rs_1')
    assert.strictEqual(kept[3].params.delta, '[reasoning: 3 bytes]')
    assert.deepEqual(kept[4].params, codex.partAdded.params)
    assert.deepEqual(kept[5].params.item, codex.reasoningCompleted.params.item)
    // A message delta is a fragment; the completed item carries the text.
    assert.strictEqual(kept[6].params.delta, '[text: 5 bytes]')
    assert.deepEqual(kept[7].params.turn, codex.turnCompleted.params.turn)
  })

  test('a known value or a Bearer token inside reasoning is redacted and the rest kept', async () => {
    const token = 't0k3n'.repeat(6)
    const rec = recorder()
    line(rec, {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'thinking',
            thinking: `check ${CANARY.capability} first. Authorization: Bearer ${token}`,
            signature: 's1',
          },
        ],
      },
    })
    const codexRec = recorder({ provider: 'codex' })
    line(codexRec, {
      method: 'item/completed',
      params: {
        threadId: 'thr_1',
        turnId: 'turn_1',
        item: {
          type: 'reasoning',
          id: 'rs_2',
          summary: [`summary uses ${CANARY.capability}`, `then Bearer ${token}`],
          content: [],
        },
      },
    })
    const claudeRecord = await finish(rec)
    const codexRecord = await finish(codexRec)
    for (const record of [claudeRecord, codexRecord]) {
      noCanary(record, CANARY.capability)
      assert.ok(!record.stdout.text.includes(token.slice(0, 10)))
    }
    const thinking = JSON.parse(lines(claudeRecord)[0]!).message.content[0].thinking
    assert.strictEqual(
      thinking,
      'check [redacted: INTAKE_TOOL_CAPABILITY] first. Authorization: [redacted: authorization]',
    )
    assert.deepEqual(JSON.parse(lines(codexRecord)[0]!).params.item.summary, [
      'summary uses [redacted: INTAKE_TOOL_CAPABILITY]',
      'then [redacted: authorization]',
    ])
  })

  test('reasoning shapes outside the provider protocol positions are ordinary text', async () => {
    const input = {
      type: 'redacted_thinking',
      data: 'INPUTDATA01',
      nested: { type: 'thinking', thinking: 'INPUTTHINK', signature: 'INPUTSIG' },
      delta: { type: 'thinking_delta', thinking: 'INPUTDELTA' },
      text: { type: 'text_delta', text: 'INPUTTEXT' },
    }
    const toolUseResult = {
      type: 'thinking_delta',
      thinking: 'RESULTDELTA',
      inner: { type: 'signature_delta', signature: 'RESULTSIG' },
    }
    const rec = recorder()
    line(rec, {
      type: 'assistant',
      message: {
        content: [
          { type: 'redacted_thinking', data: 'REALDATA0001' },
          { type: 'tool_use', id: 'toolu_9', name: 'mcp__intake__note', input },
        ],
      },
    })
    line(rec, { ...claude.toolResult('done'), tool_use_result: toolUseResult })
    const structured = {
      reasoning: {
        type: 'reasoning',
        id: 'rs_9',
        summary: ['MCPSUMMARY'],
        encrypted_content: 'gAAMCP',
      },
      notification: {
        method: 'item/reasoning/textDelta',
        params: { itemId: 'rs_1', delta: 'MCPDELTA' },
      },
    }
    const codexRec = recorder({ provider: 'codex' })
    line(codexRec, {
      method: 'item/completed',
      params: {
        threadId: 't',
        turnId: 'u',
        item: { type: 'mcpToolCall', id: 'call_1', result: { structuredContent: structured } },
      },
    })
    const record = await finish(rec)
    const [assistant, result] = lines(record).map((text) => JSON.parse(text))
    assert.deepEqual(assistant.message.content[0], {
      type: 'redacted_thinking',
      data: '[encrypted reasoning: 12 bytes]',
    })
    assert.deepEqual(assistant.message.content[1].input, input)
    assert.deepEqual(result.tool_use_result, toolUseResult)
    const codexRecord = await finish(codexRec)
    const item = JSON.parse(lines(codexRecord)[0]!).params.item
    assert.deepEqual(item.result.structuredContent, structured)
  })

  test('encrypted reasoning quoted in tool output is kept, or marked as base64 when long', async () => {
    const item = (encrypted: string) =>
      JSON.stringify({ type: 'reasoning', summary: [], encrypted_content: encrypted })
    const short = `gAAAAB${'Q'.repeat(40)}`
    const long = `gAAAAB${'Q'.repeat(2100)}`
    const rec = recorder({ provider: 'codex' })
    line(rec, codex.command(item(short)))
    line(rec, codex.command(item(long)))
    const record = await finish(rec)
    const [kept, marked] = lines(record).map(
      (text) => JSON.parse(text).params.item.aggregatedOutput as string,
    )
    assert.strictEqual(kept, item(short))
    assert.strictEqual(JSON.parse(marked).encrypted_content, `[base64: ${long.length} bytes]`)
  })

  test('reasoning in tool output and replies is kept, whole, cut, sorted or escaped', async () => {
    const notification = JSON.stringify({
      method: 'item/reasoning/textDelta',
      params: { itemId: 'rs_1', delta: 'printed codex reasoning' },
    })
    const file = JSON.stringify(
      { notes: 'kept', block: { type: 'reasoning', id: 'r1', summary: ['file reasoning'] } },
      null,
      2,
    )
    const thinking = JSON.stringify({ type: 'thinking', thinking: 'KEYREASONING', signature: 's' })
    const outputs = [
      codexQuotable.map((entry) => JSON.stringify(entry)).join('\n'),
      ...codexQuotable.map((entry) => {
        const sorted = JSON.stringify(keysSorted(entry))
        return `partial log: ${sorted.slice(0, Math.floor(sorted.length * 0.6))}`
      }),
      `${transcriptLine}\n${transcriptLine}`,
      JSON.stringify(JSON.parse(transcriptLine), null, 2),
      file,
      notification,
      `prose first ${notification.replace(/"/g, '\\"')} then more`,
      'log: {\\"type\\":\\"thinking\\",\\"thinking\\":\\"secret plan',
      JSON.stringify('{"type":\t"thinking","thinking":"TABTHOUGHT","signature":"s"}'),
      JSON.stringify({ [thinking]: 1 }),
      '{"text":"ok"}\nerror: unterminated character class [',
    ]
    for (const route of ['Claude tool output', 'Codex reply', 'Codex command output'] as const) {
      const rec = recorder({ provider: route === 'Claude tool output' ? 'claude' : 'codex' })
      for (const output of outputs) {
        if (route === 'Claude tool output') {
          line(rec, claude.toolResult(output))
        } else if (route === 'Codex reply') {
          line(rec, codex.agentMessage(output))
        } else {
          line(rec, codex.command(output))
        }
      }
      const record = await finish(rec)
      const kept = lines(record).map((text) => {
        const frame = JSON.parse(text)
        if (route === 'Claude tool output') {
          return frame.message.content[0].content as string
        }
        return (
          route === 'Codex reply' ? frame.params.item.text : frame.params.item.aggregatedOutput
        ) as string
      })
      assert.deepEqual(kept, outputs, route)
      for (const text of codexQuotedReasoning) {
        assert.ok(record.stdout.text.includes(text), `${route}: ${text}`)
      }
    }
  })

  test('reasoning written with escaped names is kept, and so is a key holding a reasoning block', async () => {
    const thinking = JSON.stringify({ type: 'thinking', thinking: 'KEYREASONING', signature: 's' })
    const printed = [
      { type: '\\u0074hinking', thinking: 'ESCAPEDTYPE', signature: 's' },
      { type: 'thinking', '\\u0074hinking': 'ESCAPEDKEY', signature: 's' },
      { method: 'item/reasoning/text\\u0044elta', params: { itemId: 'r', delta: 'ESCAPEDMETHOD' } },
      { method: 'item/reasoning/textDelta', '\\u0070arams': { '\\u0064elta': 'ESCAPEDPARAMS' } },
      { 't\\u0079pe': 'thinking', thinking: 'NAMEDTHOUGHT' },
    ]
    const rec = recorder()
    for (const value of printed) {
      line(rec, toolResult(JSON.stringify(value)))
    }
    line(rec, {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'u', name: 'x', input: { [thinking]: 1 } }] },
    })
    const record = await finish(rec)
    for (const canary of [
      'ESCAPEDTYPE',
      'ESCAPEDKEY',
      'ESCAPEDMETHOD',
      'ESCAPEDPARAMS',
      'NAMEDTHOUGHT',
      'KEYREASONING',
    ]) {
      assert.ok(record.stdout.text.includes(canary), canary)
    }
    assert.ok(!/frame not inspected|not separable/.test(record.stdout.text))
  })

  test('a known value spelled only inside nested JSON, and a Bearer token beside a sibling, are redacted', async () => {
    const secret = 'Qx"7\\Zr-nested-value-31'
    const rec = recorder({ secrets: [{ value: secret, label: 'NESTED_SECRET' }] })
    const inner = JSON.stringify({ value: secret, keep: 'inner sibling' })
    line(rec, claude.toolResult(JSON.stringify({ outer: JSON.stringify({ middle: inner }) })))
    line(
      rec,
      claude.toolResult(
        JSON.stringify({
          auth: `Bearer ${'b3arer'.repeat(4)}`,
          note: 'sibling kept after the token',
        }),
      ),
    )
    const record = await finish(rec)
    const [nested, bearer] = lines(record).map(
      (text) => JSON.parse(text).message.content[0].content as string,
    )
    const middle = JSON.parse(JSON.parse(nested).outer).middle
    assert.deepEqual(JSON.parse(middle), {
      value: '[redacted: NESTED_SECRET]',
      keep: 'inner sibling',
    })
    assert.ok(!record.stdout.text.includes('nested-value'))
    assert.deepEqual(JSON.parse(bearer), {
      auth: '[redacted: authorization]',
      note: 'sibling kept after the token',
    })
  })

  // 1.2.6 Walk limits and layouts.

  test('frames past the walk limits, and lines that never parsed, keep only their size', async () => {
    const rec = recorder()
    let deep: unknown = 'leaf'
    for (let n = 0; n < 70; n += 1) {
      deep = { inner: deep }
    }
    line(rec, { type: 'system', subtype: 'status', deep })
    line(rec, { type: 'system', subtype: 'status', wide: Array.from({ length: 100_001 }, () => 0) })
    rec.stdoutChunk(20)
    rec.stdoutInvalidLine(19, 0)
    const record = await finish(rec)
    const kept = lines(record)
    assert.match(kept[0]!, /^\[raw-output: frame not inspected, \d+ bytes\]$/)
    assert.match(kept[1]!, /^\[raw-output: frame not inspected, \d+ bytes\]$/)
    assert.strictEqual(kept[2], '[raw-output: line not valid JSON, 19 bytes]')
  })

  test('an invalid line is marked by its own size, and the rest of its chunk as refused', async () => {
    const rec = recorder()
    rec.stdoutChunk(30)
    rec.stdoutInvalidLine(8, 21)
    const record = await finish(rec)
    assert.deepEqual(lines(record), [
      '[raw-output: line not valid JSON, 8 bytes]',
      '[raw-output: 21 bytes refused: after an invalid line]',
    ])
    assert.strictEqual(record.stdout.bytes_refused, 30)
    assert.strictEqual(record.stdout.lines_read, 1)
  })

  test('an unrecognized layout keeps a fixed marker and nothing of its type or method', async () => {
    const rec = recorder({ provider: 'codex' })
    line(rec, codex.unknownMethod)
    line(rec, { method: 'secretMethodCanary/x', params: {} })
    const record = await finish(rec)
    assert.strictEqual(lines(record).length, 2)
    for (const text of lines(record)) {
      assert.match(text, /^\[raw-output: unrecognized frame, \d+ bytes\]$/)
    }
    assert.ok(!record.stdout.text.includes('secretMethodCanary'))
  })

  test('a tool result naming a deferred tool, with a caller on the call, is recognized', async () => {
    const rec = recorder()
    line(rec, {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'toolu_02',
            name: 'ToolSearch',
            input: {},
            caller: { type: 'direct' },
          },
        ],
      },
    })
    line(rec, claude.toolResult([{ type: 'tool_reference', tool_name: 'reply' }]))
    const record = await finish(rec)
    assert.strictEqual(JSON.parse(lines(record)[0]!).message.content[0].caller.type, 'direct')
    assert.strictEqual(
      JSON.parse(lines(record)[1]!).message.content[0].content[0].tool_name,
      'reply',
    )
  })

  test('a Claude frame with an unknown content block or type is unrecognized', async () => {
    const rec = recorder()
    line(rec, { type: 'assistant', message: { content: [{ type: 'mystery_block', text: 'x' }] } })
    line(rec, { type: 'canaryType', text: 'x' })
    const record = await finish(rec)
    assert.ok(lines(record).every((text) => text.startsWith('[raw-output: unrecognized frame')))
    assert.ok(!record.stdout.text.includes('canaryType'))
  })

  test('control replies keep only the fields admission reviews', async () => {
    const rec = recorder()
    line(rec, claude.initializeReply)
    line(rec, claude.mcpStatusReply)
    const record = await finish(rec)
    const [initialize, status] = lines(record).map((text) => JSON.parse(text))
    assert.deepEqual(initialize.response.response, {
      claude_code_version: '2.1.319',
      current_permission_mode: 'default',
      output_style: 'default',
      session_state: 'idle',
      commands: 0,
      agents: ['claude'],
    })
    assert.deepEqual(status.response.response.mcpServers, [
      { name: 'intake', status: 'connected', tools: [{ name: 'status' }] },
    ])
    assert.ok(!record.stdout.text.includes('person@example.test'))
  })

  // 1.2.7 Credential routes.

  test('withheld routes keep totals only', async () => {
    const rec = recorder({ route: { kind: 'withheld' } })
    line(rec, { type: 'system', subtype: 'status', text: CANARY.opaque })
    err(rec, `${CANARY.opaque}\n`)
    const record = await finish(rec)
    assert.strictEqual(record.withheld, 'credentials_unestablished')
    assert.strictEqual(record.stdout.text, '')
    assert.strictEqual(record.stderr.text, '')
    assert.ok(record.stdout.bytes_read > 0)
    assert.strictEqual(record.stderr.bytes_read, CANARY.opaque.length + 1)
    noCanary(record, CANARY.opaque)
  })

  /** Asserts no 10-character run past the token's public prefix is in the record. */
  function noTokenPiece(record: RawOutputCaptureDto, token: string, name: string) {
    const text = JSON.stringify(record)
    const body = token.slice('sk-ant-oat01-'.length)
    for (let at = 0; at + 10 <= body.length; at += 1) {
      assert.ok(!text.includes(body.slice(at, at + 10)), `${name}: a piece of the token leaked`)
    }
  }

  /** A Claude token the recorder was never given, as one saved during the turn is. */
  const UNREGISTERED = 'sk-ant-oat01-Saved_During-Turn0123456789xyz'

  test('a Claude token the recorder was never given is redacted in every printed form', async () => {
    const quoted = JSON.stringify(JSON.stringify({ token: UNREGISTERED }))
    const forms = {
      plain: `token ${UNREGISTERED} end`,
      'after a letter': `x${UNREGISTERED}`,
      'in JSON': JSON.stringify({ env: { TOKEN: UNREGISTERED } }),
      'as a JSON key': JSON.stringify({ [UNREGISTERED]: 1 }),
      'in JSON quoted twice': `out: ${quoted}`,
      'as \\u escapes': unicodeEscaped(UNREGISTERED),
      'as \\u escapes in JSON': `{"token":"${unicodeEscaped(UNREGISTERED)}"}`,
    }
    for (const [name, text] of Object.entries(forms)) {
      const rec = recorder({ secrets: [] })
      line(rec, claude.toolResult(text))
      err(rec, `${text}\n`)
      const record = await finish(rec)
      noTokenPiece(record, UNREGISTERED, name)
      assert.ok(record.stdout.text.includes('[redacted: anthropic key]'), `${name}: stdout`)
      assert.ok(record.stderr.text.includes('[redacted: anthropic key]'), `${name}: stderr`)
      assert.strictEqual(record.incomplete, false)
    }
  })

  test('stderr that ends early partway through an unregistered token keeps none of it', async () => {
    for (let size = 1; size < UNREGISTERED.length; size += 1) {
      const rec = recorder({ secrets: [] })
      err(rec, `token ${UNREGISTERED.slice(0, size)}`)
      rec.stderrChunk(Buffer.from(UNREGISTERED.slice(size)), false)
      const record = await finish(rec)
      assert.strictEqual(record.stderr.text, `token [raw-output: cut: ${size} bytes]`)
    }
  })

  test('an unregistered token across the stderr tail cut leaves no part of itself', async () => {
    // Spaces keep the filler from being base64.
    const filler = 'a '.repeat(32 * KIB)
    for (let shift = 0; shift <= UNREGISTERED.length; shift += 8) {
      const rec = recorder({ secrets: [] })
      // Stderr keeps its last 64 KiB less 64 bytes, so the cut falls inside the token.
      err(rec, `${filler}${UNREGISTERED}${filler.slice(0, 64 * KIB - 64 - shift)}`)
      const record = await finish(rec)
      noTokenPiece(record, UNREGISTERED, `shift ${shift}`)
      assert.ok(record.stderr.bytes_omitted > 0, 'stderr was cut')
    }
  })

  test('an unregistered token across a cut stdout line leaves no part of itself', async () => {
    // Several blocks, as a string over 256 KiB keeps only its size.
    const block = { type: 'text', text: 'a '.repeat(100 * KIB) }
    const before = JSON.stringify(claude.toolResult([block, block, { ...block, text: '' }])).length
    // Steps shorter than the token, over every place the tail's reserve can put the cut.
    for (let reserve = 260; reserve <= 460; reserve += 40) {
      const rec = recorder({ secrets: [] })
      const lead = block.text.slice(0, RAW_OUTPUT_LIMITS.tailBytes - reserve - before)
      line(
        rec,
        claude.toolResult([
          block,
          block,
          { ...block, text: lead + UNREGISTERED + ' b'.repeat(KIB) },
        ]),
      )
      const record = await finish(rec)
      assert.match(record.stdout.text, /\[raw-output: line cut, \d+ bytes before the cut\]/)
      noTokenPiece(record, UNREGISTERED, `reserve ${reserve}`)
    }
  })

  // 1.2.8 Home.

  test('the home directory prefix becomes ~', async () => {
    const rec = recorder()
    line(rec, claude.init)
    err(rec, `open ${HOME}/sessions/x failed; ${HOME}-other kept\n`)
    const record = await finish(rec)
    assert.strictEqual(JSON.parse(lines(record)[0]!).cwd, '~/sessions/provider/sessions/job-1')
    assert.strictEqual(record.stderr.text, `open ~/sessions/x failed; ${HOME}-other kept\n`)
  })

  // 1.2.9 Capture failure.

  test('the live tap never reads the parsed frame; the line is parsed from its bytes at close', async () => {
    const rec = recorder()
    line(rec, claude.result)
    let reads = 0
    const counted = new Proxy(
      { type: 'system' },
      {
        get() {
          reads += 1
          throw new Error('the tap read the frame')
        },
        ownKeys() {
          reads += 1
          throw new Error('the tap read the frame')
        },
      },
    )
    rec.stdoutLine(Buffer.from('{"type":"system","subtype":"status"}'), counted)
    line(rec, claude.result)
    assert.strictEqual(reads, 0)
    const record = await finish(rec)
    assert.strictEqual(record.incomplete, false)
    assert.strictEqual(JSON.parse(lines(record)[0]!).subtype, 'success')
    assert.strictEqual(JSON.parse(lines(record)[1]!).subtype, 'status')
    assert.strictEqual(record.stdout.lines_read, 3)
  })

  // 1.2.10 Tool output.

  /** A value with every object's keys sorted, as `jq -S` prints it. */
  function keysSorted(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map(keysSorted)
    }
    if (value && typeof value === 'object') {
      const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
      return Object.fromEntries(entries.map(([key, item]) => [key, keysSorted(item)]))
    }
    return value
  }

  test('a plain-text transcript excerpt in tool output is kept, as the documented limit', async () => {
    const rec = recorder()
    const excerpt = 'I should check the label first, then compare the datasheet.'
    line(rec, claude.toolResult(excerpt))
    const record = await finish(rec)
    assert.strictEqual(JSON.parse(lines(record)[0]!).message.content[0].content, excerpt)
  })

  // Budgets and the sink.

  test('tool output packed with JSON fragments is bounded by attempts, budget and time', async () => {
    // 200 KiB of short JSON values, each a parse attempt.
    const fragments = Array.from({ length: 12_000 }, (_, n) => `{"n":${n}}`).join('\n')
    const frame = claude.toolResult(fragments.slice(0, 200 * KIB))
    // Each attempt charges its fragment twice, for the preflight and the parse. Charges of that
    // size from the frame's own fields are counted on the same frame without fragments.
    const counted = (value: unknown) => {
      const budget = {
        small: 0,
        charged: 0,
        charge(bytes: number) {
          budget.charged += bytes
          if (bytes >= 7 && bytes <= 16) {
            budget.small += 1
          }
          return budget.charged <= RAW_OUTPUT_LIMITS.workBytes
        },
      }
      const text = frameText('claude', value, 200 * KIB, new Redactor([], []), budget)
      return { text, small: budget.small, charged: budget.charged }
    }
    const baseline = counted(claude.toolResult('x'))
    const started = performance.now()
    const { text, small, charged } = counted(frame)
    assert.ok(performance.now() - started < RAW_OUTPUT_LIMITS.finalizeMs)
    assert.strictEqual(small - baseline.small, 2 * 1000)
    assert.ok(charged <= RAW_OUTPUT_LIMITS.workBytes)
    assert.match(
      JSON.parse(text).message.content[0].content,
      /^\[tool output: \d+ bytes, too much embedded JSON to inspect\]$/,
    )
    // A 4 MiB string is its size, with no attempt.
    const rec = recorder()
    line(rec, claude.toolResult('q'.repeat(4 * KIB * KIB)))
    const record = await finish(rec)
    assert.match(lines(record)[0]!, /^\[raw-output: frame not inspected, \d+ bytes\]$/)
  })

  test('ring entries own an allocation of exactly their length', () => {
    const rec = recorder()
    for (let n = 0; n < 40; n += 1) {
      line(rec, sized(1023, n))
    }
    const one = Buffer.from('{"a":1}')
    rec.stdoutLine(one.subarray(0, 1), { type: 'system' })
    const ring = rec['ring'] as { kind: string; raw?: Buffer }[]
    for (const entry of ring.filter((item) => item.raw)) {
      assert.strictEqual(entry.raw!.buffer.byteLength, entry.raw!.length)
      assert.strictEqual(entry.raw!.byteOffset, 0)
    }
  })

  test('no record when the provider never started or the cutoff has passed', async () => {
    const unstarted = new RawOutputRecorder({
      provider: 'claude',
      route: { kind: 'text' },
      secrets: [],
    })
    assert.strictEqual(
      await unstarted.finalize(
        new AbortController().signal,
        rawOutputCutoff(performance.now() + 1000),
      ),
      undefined,
    )
    const late = recorder()
    line(late, claude.result)
    assert.strictEqual(
      await late.finalize(new AbortController().signal, rawOutputCutoff(performance.now() - 1)),
      undefined,
    )
  })

  test('a slow finalizer past its backstop keeps size markers and is incomplete', async (t) => {
    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const rec = recorder()
    for (let n = 0; n < 200; n += 1) {
      line(rec, sized(1023, n))
    }
    const original = rec['closeEntryText'].bind(rec)
    rec['closeEntryText'] = (...args: Parameters<typeof original>) => {
      clock += 20
      return original(...args)
    }
    const record = await rec.finalize(
      new AbortController().signal,
      rawOutputCutoff(Number.MAX_SAFE_INTEGER),
    )
    assert.ok(record)
    assert.strictEqual(record.incomplete, true)
    assert.ok(lines(record).some((text) => /^\[raw-output: frame not inspected/.test(text)))
  })

  test('the sink starts finalization only after the current task, and take is bounded', async () => {
    const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    const rec = recorder()
    line(rec, claude.result)
    let finalized = false
    const original = rec.finalize.bind(rec)
    rec.finalize = async (...args) => {
      finalized = true
      return original(...args)
    }
    sink.collect(rec)
    assert.strictEqual(finalized, false)
    const record = await sink.take()
    assert.strictEqual(finalized, true)
    assert.strictEqual(JSON.parse(record!.stdout.text).type, 'result')
  })

  test('a stalled capture is given up after the wait, and discard drops it', async () => {
    const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    const rec = recorder()
    line(rec, claude.result)
    rec.finalize = () => new Promise(() => {})
    sink.collect(rec)
    const started = performance.now()
    assert.strictEqual(await sink.take(100), undefined)
    assert.ok(performance.now() - started < 400)
    const dropped = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    const other = recorder()
    line(other, claude.result)
    dropped.collect(other)
    dropped.discard()
    assert.strictEqual(await dropped.take(), undefined)
  })

  test('fixture stderr of both CLIs is kept as written', async () => {
    for (const [provider, text] of [
      ['claude', stderr.claude],
      ['codex', stderr.codex],
    ] as const) {
      const rec = recorder({ provider })
      err(rec, text)
      const record = await finish(rec)
      assert.strictEqual(record.stderr.text, text)
    }
  })

  // Review round 1 regressions.

  /** A JSON text with every character of `value` written as a `\uXXXX` escape. */
  function unicodeEscaped(value: string) {
    return [...value].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')
  }

  test('embedded JSON with escaped secrets in keys and values is redacted', async () => {
    const rec = recorder()
    const escaped = unicodeEscaped(CANARY.capability)
    line(rec, claude.toolResult(`{"${escaped}": "x", "v": "${escaped}"}`))
    line(rec, claude.toolResult(`[{"plain": "${escaped}"}]`))
    const record = await finish(rec)
    noCanary(record, CANARY.capability)
    assert.match(record.stdout.text, /\[redacted: INTAKE_TOOL_CAPABILITY\]/)
  })

  test('a reap or a refused stderr chunk cuts a half-written secret', async () => {
    for (const end of ['reap', 'refused'] as const) {
      const rec = recorder({ secrets: [{ value: CANARY.opaque, label: 'SECRET_X' }] })
      err(rec, `token=${CANARY.opaque.slice(0, 20)}`)
      if (end === 'reap') {
        rec.endedEarly()
      } else {
        rec.stderrChunk(Buffer.from(CANARY.opaque.slice(20)), false)
      }
      const record = await finish(rec)
      noCanary(record, CANARY.opaque)
      assert.match(record.stderr.text, /\[raw-output: cut: \d+ bytes\]$/)
    }
  })

  test('a complete secret with a separator at the end of early output is redacted whole', async () => {
    const secret = 'pass,word-canary-0123456789'
    const rec = recorder({ secrets: [{ value: secret, label: 'DB_PASSWORD' }] })
    err(rec, `password ${secret}`)
    rec.endedEarly()
    const record = await finish(rec)
    assert.ok(!record.stderr.text.includes('pass,'))
    assert.ok(!record.stderr.text.includes('word-canary'))
  })

  test('the early-output cut is linear in a long token that does not end the text', async () => {
    const rec = recorder()
    err(rec, `${'t'.repeat(120 * KIB)}\n`)
    rec.endedEarly()
    const started = performance.now()
    const record = await finish(rec)
    assert.ok(performance.now() - started < 200)
    assert.strictEqual(record.stderr.bytes_read, 120 * KIB + 1)
  })

  // TODO(#931): the wait deadline also rejects this record, so the cutoff comparison is not proved.
  test('a record that arrives after the cutoff is dropped', async (t) => {
    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const sink = new RawOutputSink(rawOutputCutoff(100))
    const late = {
      finalize: async () => {
        clock = 150
        return (await finish(recorder())) as RawOutputCaptureDto
      },
    } as unknown as RawOutputRecorder
    sink.collect(late)
    assert.strictEqual(await sink.take(), undefined)
  })

  test('a finalization under way gives no record once discarded or past the cutoff', async (t) => {
    let now = 0
    useClock(t, { ...systemClock, now: () => now })
    const start = () => {
      const rec = recorder()
      line(rec, claude.result)
      const stop = new AbortController()
      return { stop, finishing: rec.finalize(stop.signal, rawOutputCutoff(50)) }
    }
    const kept = start()
    assert.ok(await kept.finishing)
    const discarded = start()
    discarded.stop.abort()
    assert.strictEqual(await discarded.finishing, undefined)
    const late = start()
    now = 50
    assert.strictEqual(await late.finishing, undefined)
  })

  test('a line over the step limit enters the ring as its size alone', async () => {
    const rec = recorder()
    // The second line doesn't fit beside the first, which closes the head.
    line(rec, sized(40 * KIB, 0))
    line(rec, sized(40 * KIB, 1))
    const big = Buffer.from(JSON.stringify(sized(2 * KIB * KIB, 1)))
    rec.stdoutChunk(big.length + 1)
    rec.stdoutLine(big, undefined)
    const ring = Reflect.get(rec, 'ring') as { kind: string }[]
    const first = Reflect.get(rec, 'ringFirst') as number
    const count = Reflect.get(rec, 'ringCount') as number
    assert.strictEqual(ring[(first + count - 1) % RAW_OUTPUT_LIMITS.ringLines]!.kind, 'sized')
    const record = await finish(rec)
    assert.match(lines(record).at(-1)!, /^\[raw-output: frame not inspected, \d+ bytes\]$/)
  })

  test('every home, plain and JSON-escaped, becomes ~', async () => {
    const rec = recorder({ homes: [HOME, '/Users/runtime'] })
    err(rec, `a ${HOME}/x b /Users/runtime/y c ${HOME.replaceAll('/', '\\/')}\\/z\n`)
    const record = await finish(rec)
    // Escapes are undone before redaction, so the escaped path is shown decoded.
    assert.strictEqual(record.stderr.text, 'a ~/x b ~/y c ~/z\n')
  })

  test('a session turn without HOME still shows the runtime home as ~', async () => {
    const rec = sessionRawOutputRecorder(
      { claudeExecutable: 'c', codexExecutable: 'x', stateRoot: '/s', env: {} },
      { provider: 'claude', authentication: 'api_key', model: 'm' },
      { PATH: '/usr/bin' },
      { variable: 'INTAKE_TOOL_CAPABILITY', value: CANARY.capability },
    )
    rec.providerStarted()
    err(rec, `open ${homedir()}/x\n`)
    const record = await finish(rec)
    assert.strictEqual(record.stderr.text, 'open ~/x\n')
  })

  // Review round 2 regressions.

  test('a JSON value followed by log text on the same line is still scanned', async () => {
    const rec = recorder()
    const escaped = unicodeEscaped(CANARY.capability)
    line(rec, claude.toolResult(`{"token": "${escaped}"} then ordinary log text`))
    line(rec, claude.toolResult(`[1/3 done {"token": "${escaped}"} trailing`))
    const record = await finish(rec)
    noCanary(record, CANARY.capability)
  })

  test('a credential that begins with a known value is redacted whole', async () => {
    const rec = recorder({ secrets: [{ value: CANARY.opaque, label: 'SECRET_X' }] })
    line(rec, claude.toolResult(`Authorization: Bearer ${CANARY.opaque}suffixPart99`))
    err(rec, `Authorization: Bearer ${CANARY.opaque}suffixPart99\n`)
    const record = await finish(rec)
    assert.ok(!record.stdout.text.includes('suffixPart99'))
    assert.strictEqual(record.stderr.text, 'Authorization: [redacted: SECRET_X]')
  })

  test('the early-output cut stays linear with overlapping known values', async () => {
    const rec = recorder({ secrets: [{ value: 'xy'.repeat(10), label: 'SECRET_X' }] })
    err(rec, `${'xy'.repeat(60 * KIB)}x`)
    rec.endedEarly()
    const started = performance.now()
    const record = await finish(rec)
    assert.ok(performance.now() - started < 300)
    assert.ok(!record.stderr.text.includes('xyxy'))
  })

  test('a record whose finalization holds the thread past the wait is dropped', async (t) => {
    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const sink = new RawOutputSink(rawOutputCutoff(60_000))
    const record = await finish(recorder())
    // Finalization that held the thread for 60 ms: the record arrives before the wait's real timer
    // fires, but after the wait it was given.
    const blocking = {
      finalize: async () => {
        clock += 60
        return record
      },
    } as unknown as RawOutputRecorder
    sink.collect(blocking)
    assert.strictEqual(await sink.take(10), undefined)
  })

  test('work stops at the first refused charge', () => {
    let granted = 0
    let afterRefusal = 0
    let refused = false
    const budget: WorkBudget = {
      charge: () => {
        if (refused) {
          afterRefusal += 1
          return false
        }
        if (granted >= 3) {
          refused = true
          return false
        }
        granted += 1
        return true
      },
    }
    const frame = claude.toolResult(`${'{"n":1} '.repeat(50)}${transcriptLine}`)
    const text = frameText('claude', frame, 100, new Redactor([], []), budget)
    assert.match(text, /^\[raw-output: frame not inspected, 100 bytes\]$/)
    assert.ok(refused)
    assert.strictEqual(afterRefusal, 0)
  })

  // Review round 3 regressions.

  test('a known value starting inside another is redacted with it', async () => {
    const rec = recorder({
      secrets: [
        { value: 'abcdefghij-canary', label: 'SECRET_A' },
        { value: 'ghij-canary-klmnop', label: 'SECRET_B' },
      ],
    })
    line(rec, claude.toolResult('x abcdefghij-canary-klmnop y'))
    err(rec, 'x abcdefghij-canary-klmnop y\n')
    const record = await finish(rec)
    assert.ok(!record.stdout.text.includes('klmnop'))
    assert.strictEqual(record.stderr.text, 'x [redacted: SECRET_A] y\n')
  })

  test('Codex tool-output deltas keep only their size', async () => {
    const rec = recorder({ provider: 'codex' })
    line(rec, codex.outputDelta('{"ty'))
    line(rec, codex.outputDelta('pe":"thinking","thinking":"split reasoning"}'))
    const record = await finish(rec)
    assert.ok(!record.stdout.text.includes('split reasoning'))
    assert.ok(lines(record).every((text) => /\[tool output: \d+ bytes\]/.test(text)))
  })

  test('near-threshold base64 runs never hold the thread past the wait', async () => {
    // Runs one byte short of the threshold, which a backtracking matcher retries at every offset.
    const runs = Array.from({ length: 60 }, () => 'A'.repeat(2047)).join(' ')
    let firedAfter = -1
    const scheduled = performance.now()
    setTimeout(() => (firedAfter = performance.now() - scheduled), 10)
    const rec = recorder()
    line(rec, claude.toolResult(runs))
    err(rec, `${runs}\n`)
    const record = await finish(rec)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.ok(firedAfter >= 0 && firedAfter < 300, `the timer fired ${firedAfter} ms late`)
    assert.ok(record.stderr.text.includes('AAAA'))
    assert.ok(!record.stderr.text.includes('[base64'))
  })

  const toolResult = (content: string) => ({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content }] },
  })

  test('JSON Web Tokens are found as the pattern finds them, in one pass', () => {
    const pattern = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g
    let state = 7
    const next = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648
    const pieces = ['eyJ', 'a', 'Z9', '_', '-', '.', ' ', 'eyJhbGciOi', 'xyzxyzxyz', ',']
    for (let round = 0; round < 3000; round += 1) {
      const text = Array.from(
        { length: 1 + Math.floor(next() * 30) },
        () => pieces[Math.floor(next() * pieces.length)],
      ).join(round % 3 === 0 ? '.' : '')
      const expected = [...text.matchAll(pattern)].map((m) => [m.index, m.index + m[0].length])
      assert.deepEqual(jwtSpans(text), expected, JSON.stringify(text))
    }
  })

  test('a long run of token starts with no token in it is scanned within the capture wait', async () => {
    const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    const rec = recorder()
    // Under the tool-string limit, so the text is scanned rather than kept as a size.
    line(rec, toolResult('-eyJ'.repeat(60_000)))
    rec.stderrChunk(Buffer.from('-eyJ'.repeat(30_000)), true)
    line(rec, claude.result)
    sink.collect(rec)
    const started = performance.now()
    const record = await sink.take(500)
    assert.ok(record)
    assert.ok(record.stdout.text.includes('"tool_result"'), 'the frame was walked, not sized')
    assert.ok(performance.now() - started < 500, `took ${performance.now() - started} ms`)
  })

  test('a type naming an inherited property leaves capture running', async () => {
    const rec = recorder()
    line(rec, toolResult(JSON.stringify({ type: 'constructor', message: 'public diagnostic' })))
    line(rec, { type: 'assistant', message: { content: [{ type: 'constructor', text: 'x' }] } })
    line(rec, claude.result)
    const record = (await finish(rec)) as RawOutputCaptureDto
    assert.ok(record.stdout.text.includes('public diagnostic'))
    assert.ok(record.stdout.text.includes('"type":"result"'))
  })

  test('finalizing dense frames yields to the capture wait within a slice', async () => {
    const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    const rec = recorder()
    const dense = JSON.stringify(
      Array.from({ length: 900 }, (_, i) => ({ k: i, v: `value ${i}`, n: [i, { m: 'x' }] })),
    )
    for (let n = 0; n < 60; n += 1) {
      line(rec, toolResult(dense))
    }
    line(rec, claude.result)
    // Finalizing these frames takes far longer than the wait, so a finalization that yields sees
    // the wait end and stops; one that holds the thread finishes its record first.
    let built: RawOutputCaptureDto | undefined
    const original = rec.finalize.bind(rec)
    rec.finalize = async (...args) => (built = await original(...args))
    sink.collect(rec)
    assert.strictEqual(await sink.take(30), undefined)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.strictEqual(built, undefined, 'finalization ran to the end past the wait')
  })

  test('a preview reaching past a token prefix is withheld', async () => {
    const token = 'sk-ant-oat01-PRIVATEtokenvalue123'
    const rec = recorder({ secrets: [{ value: token, label: 'CLAUDE_CODE_OAUTH_TOKEN' }] })
    line(rec, toolResult(`token starts ${token.slice(10, 22)}...`))
    const record = (await finish(rec)) as RawOutputCaptureDto
    assert.ok(!record.stdout.text.includes('01-PRIVATEto'))
    assert.match(record.stdout.text, /line withheld/)
  })

  test('a value escaped twice is found, and one escaped too deeply is not kept', async () => {
    const secret = 'opaque-nested-secret-value'
    let deep = secret
    for (let layer = 0; layer < 6; layer += 1) {
      deep = unicodeEscaped(deep)
    }
    const rec = recorder({ secrets: [{ value: secret, label: 'SECRET' }] })
    line(rec, toolResult(`twice ${unicodeEscaped(unicodeEscaped(secret))}`))
    line(rec, toolResult(`deep ${deep.slice(0, 20_000)}`))
    const record = (await finish(rec)) as RawOutputCaptureDto
    assert.match(record.stdout.text, /twice \[redacted: SECRET\]/)
    // Withheld by whichever check reaches it first; none of its text is kept.
    assert.ok(!record.stdout.text.includes('deep '))
  })

  test('a property name that decodes to __proto__ refuses its frame', async () => {
    const rec = recorder()
    line(rec, toolResult(JSON.stringify({ '__pr\\u006fto__': { a: 1 }, kept: 'sibling' })))
    const record = (await finish(rec)) as RawOutputCaptureDto
    assert.ok(!record.stdout.text.includes('sibling'))
    assert.match(record.stdout.text, /frame not inspected/)
  })

  test('the longest partial ending of a known value is found in one pass', () => {
    const naive = (form: string, text: string) => {
      for (let size = Math.min(form.length - 1, text.length); size > 0; size -= 1) {
        if (text.endsWith(form.slice(0, size))) {
          return size
        }
      }
      return 0
    }
    let state = 11
    const next = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648
    const word = (length: number) =>
      Array.from({ length }, () => 'aab'[Math.floor(next() * 3)]).join('')
    for (let round = 0; round < 3000; round += 1) {
      const form = word(1 + Math.floor(next() * 12))
      const text = word(Math.floor(next() * 20))
      assert.strictEqual(partialEnding(form, text), naive(form, text), JSON.stringify([form, text]))
    }
    const long = 'a'.repeat(200_000)
    const started = performance.now()
    assert.strictEqual(partialEnding(`${long}b`, long), long.length)
    assert.ok(performance.now() - started < 200)
  })

  test('a line whose withheld marker would itself match keeps nothing', async () => {
    const rec = recorder({ secrets: [{ value: 'output: line withheld', label: 'ODD' }] })
    line(rec, toolResult('say output: line withheld'))
    const kept = (await finish(rec)) as RawOutputCaptureDto
    assert.ok(!kept.stdout.text.includes('line withheld'))
  })

  test('an escaped partial value at an early stderr end is cut', async () => {
    const secret = 'opaque-early-escaped-value'
    const rec = recorder({ secrets: [{ value: secret, label: 'SECRET' }] })
    const partial = [...secret.slice(0, 12)]
      .map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
      .join('')
    rec.stderrChunk(Buffer.from(`failed ${partial}`), true)
    rec.endedEarly()
    const kept = (await finish(rec)) as RawOutputCaptureDto
    assert.ok(!kept.stderr.text.includes('opaque-'))
    assert.match(kept.stderr.text, /cut: \d+ bytes/)
  })

  test('streamed message fragments keep only their size', async () => {
    const halves = ['{"type":"thinking","thinking":"', 'SPLITTHOUGHT","signature":"s"}']
    const codex = recorder({ provider: 'codex' })
    for (const delta of halves) {
      line(codex, { method: 'item/agentMessage/delta', params: { itemId: 'm', delta } })
    }
    const claudeRec = recorder()
    for (const text of halves) {
      line(claudeRec, {
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      })
    }
    for (const rec of [codex, claudeRec]) {
      const kept = (await finish(rec)) as RawOutputCaptureDto
      assert.ok(!kept.stdout.text.includes('SPLITTHOUGHT'))
      assert.match(kept.stdout.text, /\[text: \d+ bytes\]/)
    }
  })

  test('a credential written just after an escaped whitespace character is redacted', async () => {
    const key = `sk-${'Q'.repeat(24)}`
    const jwt = `eyJ${'h'.repeat(12)}.${'p'.repeat(12)}.${'s'.repeat(12)}`
    const rec = recorder()
    line(rec, toolResult(JSON.stringify(`\t${key}\n${jwt}\rBearer ${'b'.repeat(20)}`)))
    const kept = (await finish(rec)) as RawOutputCaptureDto
    assert.ok(!kept.stdout.text.includes('QQQQQQQQ'))
    assert.ok(!kept.stdout.text.includes('hhhhhhhh'))
    assert.ok(!kept.stdout.text.includes('bbbbbbbb'))
  })

  test('a credential is redacted whatever character comes before it', async () => {
    const rec = recorder()
    const keys = ['C', 'D', 'F', 'G'].map((letter) => `sk-${letter.repeat(24)}`)
    const bearer = `Bearer ${'H'.repeat(24)}`
    line(
      rec,
      toolResult(`\u001b[31m${keys[0]}\u001b[0m x${keys[1]} _${keys[2]} 9${keys[3]} x${bearer}`),
    )
    const kept = (await finish(rec)) as RawOutputCaptureDto
    for (const letter of ['C', 'D', 'F', 'G', 'H']) {
      assert.ok(!kept.stdout.text.includes(letter.repeat(8)), letter)
    }
  })

  test('collecting a recorder starts no work until the record is taken', async () => {
    const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    const rec = recorder()
    line(rec, claude.result)
    let finalized = false
    const original = rec.finalize.bind(rec)
    rec.finalize = async (...args) => {
      finalized = true
      return original(...args)
    }
    sink.collect(rec)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.strictEqual(finalized, false)
    assert.ok(await sink.take())
    assert.strictEqual(finalized, true)
  })

  test('a credential written just after a colon-form colour code is redacted', async () => {
    const key = `sk-${'E'.repeat(24)}`
    const rec = recorder()
    line(rec, toolResult(`warn \u001b[38:2::255:0:0m${key}\u001b[0m done`))
    const kept = (await finish(rec)) as RawOutputCaptureDto
    assert.ok(!kept.stdout.text.includes('EEEEEEEE'))
    assert.ok(kept.stdout.text.includes('warn'))
    assert.ok(kept.stdout.text.includes('done'))
  })

  test('a sink hands over at most one record, and a discard releases its recorder', async () => {
    const sink = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    const rec = recorder()
    line(rec, claude.result)
    sink.collect(rec)
    const first = sink.take()
    assert.strictEqual(await sink.take(), undefined)
    assert.ok(await first)
    sink.collect(rec)
    assert.strictEqual(await sink.take(), undefined)

    const dropped = new RawOutputSink(rawOutputCutoff(performance.now() + 60_000))
    dropped.collect(rec)
    dropped.discard()
    assert.strictEqual((dropped as unknown as { recorder?: unknown }).recorder, undefined)
  })

  test('a bearer token behind colour codes is redacted, however the codes are damaged', async () => {
    const rec = recorder()
    const tokens = ['J', 'K', 'L'].map((letter) => letter.repeat(24))
    line(
      rec,
      toolResult(
        `\u001b[38:2::255:0:0 Bearer \u001b[0m ${tokens[0]} | Bearer\u001b[1m${tokens[1]} | Bearer\t${tokens[2]}`,
      ),
    )
    const kept = (await finish(rec)) as RawOutputCaptureDto
    for (const letter of ['J', 'K', 'L']) {
      assert.ok(!kept.stdout.text.includes(letter.repeat(8)), letter)
    }
  })

  test('everything within reach of Bearer is redacted, whatever formatting sits there', async () => {
    const rec = recorder({ secrets: [] })
    const token = 'Q'.repeat(30)
    line(rec, toolResult(`before \u001b[38:2::255:0:0 Bearer \u001b[31\t ${token} | after`))
    err(
      rec,
      `trace bearer\u001b[1m\t\t${'R'.repeat(90)}\nnext line kept far below the reach of the word ${'.'.repeat(64)} tail\n`,
    )
    const record = (await finish(rec)) as RawOutputCaptureDto
    assert.ok(!record.stdout.text.includes('QQQQQQQQ'))
    assert.ok(!record.stderr.text.includes('RRRRRRRR'))
    assert.ok(record.stdout.text.includes('before'))
    assert.ok(record.stderr.text.includes('tail'))
    assert.ok(!/bearer/i.test(record.stdout.text + record.stderr.text))
  })

  test('reach spans over a long run of Bearer words are found in one pass', () => {
    const text = `${'Bearer'.repeat(40_000)}${'t'.repeat(400_000)}`
    const started = performance.now()
    const spans = bearerSpans(text)
    // TODO(#1392): a busy machine can take longer than this, which fails the test.
    assert.ok(performance.now() - started < 1000)
    assert.strictEqual(spans.at(-1)![1], text.length)
    assert.ok(spans.every(([start, end]) => start < end))
  })

  test('padding past the reach of Bearer does not push its token out', async () => {
    const rec = recorder({ secrets: [] })
    const tabs = 'S'.repeat(30)
    const spaces = 'T'.repeat(30)
    const colours = 'U'.repeat(30)
    line(rec, toolResult(JSON.stringify(`Authorization: Bearer${'\t'.repeat(40)}${tabs}, kept`)))
    err(rec, `bearer${' '.repeat(200)}${spaces} kept\n`)
    err(rec, `Bearer ${'\u001b[0m'.repeat(30)}${colours}, kept\n`)
    const record = (await finish(rec)) as RawOutputCaptureDto
    for (const letter of ['S', 'T', 'U']) {
      assert.ok(!(record.stdout.text + record.stderr.text).includes(letter.repeat(8)), letter)
    }
    assert.ok(record.stdout.text.includes('kept'))
    assert.strictEqual(record.stderr.text.match(/kept/g)?.length, 2)
  })

  test('reach spans over long padding after many Bearer words are found in one pass', () => {
    const text = `${'Bearer '.repeat(30_000)}${'\\t'.repeat(200_000)}token`
    const started = performance.now()
    const spans = bearerSpans(text)
    // TODO(#1392): a busy machine can take longer than this, which fails the test.
    assert.ok(performance.now() - started < 1000)
    assert.strictEqual(spans.at(-1)![1], text.length)
  })

  // PR-E task 7.1: nothing but bounded copying and counting while the turn runs.

  test('nothing is kept once the capture cutoff has passed; it is only counted', async (t) => {
    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const rec = recorder({ cutoff: rawOutputCutoff(100) })
    line(rec, sized(200, 1))
    err(rec, 'kept before the cutoff\n')
    clock = 100
    line(rec, sized(200, 2))
    err(rec, 'after the cutoff\n')
    const record = await rec.finalize(new AbortController().signal, rawOutputCutoff(1_000))
    assert.ok(record)
    assert.deepEqual(
      lines(record)
        .filter((text) => text.startsWith('{'))
        .map((text) => JSON.parse(text).seq),
      [1],
    )
    assert.strictEqual(record.stdout.lines_read, 2)
    assert.strictEqual(record.stdout.lines_omitted, 1)
    assert.match(record.stdout.text, /1 lines, 200 bytes omitted/)
    assert.strictEqual(record.stderr.text, 'kept before the cutoff\n')
    assert.strictEqual(record.stderr.bytes_refused, utf8('after the cutoff\n'))
  })

  test('a large head frame that becomes a short marker leaves the small lines after it in the record', async () => {
    const rec = recorder()
    line(rec, sized(1000, 1))
    // Past the head by raw size, though its walked text is a short placeholder.
    line(rec, { type: 'system', subtype: 'status', text: 'QUFB'.repeat(12 * KIB) })
    line(rec, sized(300, 2))
    line(rec, sized(300, 3))
    const record = await finish(rec)
    const kept = lines(record)
    assert.strictEqual(JSON.parse(kept[0]!).seq, 1)
    assert.match(kept[1]!, /\[base64: \d+ bytes\]/)
    assert.deepEqual(
      kept.slice(2).map((text) => JSON.parse(text).seq),
      [2, 3],
    )
  })

  test('capture units take turns across recorders, and finalization yields to other callbacks', async () => {
    const order: string[] = []
    async function units(name: string, count: number) {
      for (let index = 0; index < count; index += 1) {
        await nextCaptureUnit()
        order.push(name)
      }
    }
    let ticks = 0
    let ticking = true
    function tick() {
      ticks += 1
      if (ticking) {
        setImmediate(tick)
      }
    }
    setImmediate(tick)
    await Promise.all([units('a', 5), units('b', 5)])
    ticking = false
    assert.deepEqual(order, ['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b', 'a', 'b'])
    // Each unit waited for its own event-loop turn, so other callbacks ran between them.
    assert.ok(ticks >= 10, `${ticks} ticks`)

    const first = recorder()
    const second = recorder()
    for (let seq = 0; seq < 40; seq += 1) {
      line(first, sized(200, seq))
      line(second, sized(200, seq))
    }
    ticks = 0
    ticking = true
    setImmediate(tick)
    const records = await Promise.all([finish(first), finish(second)])
    ticking = false
    assert.strictEqual(records.length, 2)
    // Units of about a millisecond each wait for their own turn, so other callbacks run between.
    assert.ok(ticks >= 2, `finalization gave the loop only ${ticks} turns`)
  })

  test('a Bearer token on the next stderr line, split across chunks, is still replaced', async () => {
    const rec = recorder({ secrets: [] })
    err(rec, 'request failed: Authorization: Bearer\n')
    err(rec, '    opaque-split-canary-')
    err(rec, '7f3a9b2c4d5e6f7081\nnext line\n')
    const record = await finish(rec)
    assert.ok(!record.stderr.text.includes('opaque-split-canary'), record.stderr.text)
    assert.match(record.stderr.text, /\[redacted: authorization\]/)
  })

  test('a Bearer match across the retained stderr tail boundary leaves no part of the token', async () => {
    const rec = recorder({ secrets: [] })
    // The token sits at the start of the kept tail, its Bearer label just before the cut.
    const filler = 'x'.repeat(70 * KIB)
    err(rec, `${filler}\nAuthorization: Bearer\n`)
    err(rec, `opaque-tail-canary-7f3a9b2c4d5e6f7081\n${'y'.repeat(60 * KIB)}\n`)
    const record = await finish(rec)
    assert.ok(!record.stderr.text.includes('opaque-tail-canary'), 'token leaked')
    assert.ok(utf8(record.stderr.text) <= RAW_OUTPUT_LIMITS.stderrBytes)
  })

  function utf8(text: string) {
    return Buffer.byteLength(text, 'utf8')
  }

  test('the live tap redacts nothing: a known value in a line is replaced only at close', async () => {
    const rec = recorder()
    line(rec, { type: 'system', subtype: 'status', text: `capability ${CANARY.capability}` })
    // The tap's work while the turn runs is a copy; the redactor hasn't run yet.
    const redactor = Reflect.get(rec, 'redactor') as Redactor
    assert.strictEqual(redactor.replacements, 0)
    const record = await finish(rec)
    assert.strictEqual(record.redactions, 1)
    noCanary(record, CANARY.capability)
  })

  test("a session recorder is given its turn's capture cutoff", async (t) => {
    let clock = 0
    useClock(t, { ...systemClock, now: () => clock })
    const rec = sessionRawOutputRecorder(
      { claudeExecutable: 'c', codexExecutable: 'x', stateRoot: '/s', env: {} },
      { provider: 'claude', authentication: 'api_key', model: 'm' },
      { HOME },
      { variable: 'INTAKE_TOOL_CAPABILITY', value: CANARY.capability },
      rawOutputCutoff(50),
    )
    rec.providerStarted()
    line(rec, sized(200, 1))
    clock = 50
    line(rec, sized(200, 2))
    const record = await rec.finalize(new AbortController().signal, rawOutputCutoff(1_000))
    assert.ok(record)
    assert.strictEqual(record.stdout.lines_omitted, 1)
  })

  test('the ring releases evicted lines at once and keeps at most its byte limit', async () => {
    const rec = recorder()
    for (let seq = 0; seq < 200; seq += 1) {
      line(rec, sized(200, seq))
    }
    // Lines near the step limit, many times the ring's 8 MiB in all.
    const big = 900 * KIB
    for (let seq = 0; seq < 40; seq += 1) {
      line(rec, sized(big, 1000 + seq))
    }
    const ring = Reflect.get(rec, 'ring') as ({ kind: string; raw?: Buffer } | undefined)[]
    const retained = ring.reduce((sum, entry) => sum + (entry?.raw?.length ?? 0), 0)
    assert.ok(retained <= RAW_OUTPUT_LIMITS.ringBytes, `${retained} bytes still referenced`)
    assert.strictEqual(ring.length, RAW_OUTPUT_LIMITS.ringLines)
    for (let seq = 0; seq < 3 * RAW_OUTPUT_LIMITS.ringLines; seq += 1) {
      line(rec, { type: 'system', subtype: 'status', seq })
    }
    assert.strictEqual(ring.length, RAW_OUTPUT_LIMITS.ringLines)
    const record = await finish(rec)
    assert.strictEqual(JSON.parse(lines(record).at(-1)!).seq, 3 * RAW_OUTPUT_LIMITS.ringLines - 1)
  })

  test('the leak check finds no line before its slicer lets it run', async () => {
    const rec = recorder()
    const text = 'first line\nsecond line\nthird'
    const indexOf = String.prototype.indexOf
    let scans = 0
    String.prototype.indexOf = function (this: string, ...args: Parameters<string['indexOf']>) {
      if (this.valueOf() === text) {
        scans += 1
      }
      return indexOf.apply(this, args)
    }
    try {
      const withheldLines = Reflect.get(rec, 'withheldLines') as (
        text: string,
        slice: () => Promise<boolean>,
        printedBefore: (at: number) => number,
      ) => Promise<unknown[] | undefined>
      // A slicer that refuses at once: nothing of the text may be scanned.
      assert.strictEqual(
        await withheldLines.call(
          rec,
          text,
          async () => false,
          (at) => at,
        ),
        undefined,
      )
      assert.strictEqual(scans, 0)
    } finally {
      String.prototype.indexOf = indexOf
    }
  })

  test('padding escaped more than once past the reach of Bearer does not end its span', async () => {
    const rec = recorder({ secrets: [] })
    const tokens = ['V', 'W', 'X', 'Y', 'Z'].map((letter) => letter.repeat(30))
    const quotedTwice = JSON.stringify(
      JSON.stringify(`Authorization: Bearer${'\t'.repeat(40)}${tokens[0]}, kept`),
    )
    line(rec, toolResult(quotedTwice))
    err(rec, `Bearer${'\\\\t'.repeat(40)}${tokens[1]} kept\n`)
    // The reach counts unescaped characters, so the padding must outrun 64 of them.
    err(rec, `Bearer${'\\\\\\\\n'.repeat(70)}${tokens[2]} kept\n`)
    err(rec, `Bearer${'\\\\u0009'.repeat(70)}${tokens[3]} kept\n`)
    err(rec, `Bearer ${'\\\\u001b[0m'.repeat(10)}${tokens[4]} kept\n`)
    const record = (await finish(rec)) as RawOutputCaptureDto
    const text = record.stdout.text + record.stderr.text
    for (const letter of ['V', 'W', 'X', 'Y', 'Z']) {
      assert.ok(!text.includes(letter.repeat(8)), letter)
    }
    assert.ok(record.stdout.text.includes('kept'))
    assert.strictEqual(record.stderr.text.match(/kept/g)?.length, 4)
  })

  test('a unicode-escaped control sequence quoted again keeps its final letter', async () => {
    const token = 'H'.repeat(30)
    // `ESC [ 6 n` written as `\uXXXX` escapes, then quoted: undoing the unicode first leaves `\n`,
    // which reads as an escaped newline unless the quoting is undone in its own order.
    const sequence = JSON.stringify('\\u001b\\u005b\\u0036\\u006e').slice(1, -1)
    const text = `prefix Bearer${' '.repeat(65)}${sequence}${token} diagnostic tail`
    for (const route of ['stdout', 'stderr', 'early stderr'] as const) {
      const rec = recorder({ secrets: [] })
      if (route === 'stdout') {
        line(rec, toolResult(text))
      } else if (route === 'stderr') {
        err(rec, `${text}\n`)
      } else {
        // The early end cuts only the last token, so the bearer token must go on its own.
        err(rec, text)
        rec.endedEarly()
      }
      const record = (await finish(rec)) as RawOutputCaptureDto
      assert.ok(!(record.stdout.text + record.stderr.text).includes('H'.repeat(8)), route)
      assert.ok((record.stdout.text + record.stderr.text).includes('diagnostic'), route)
    }
  })

  test('a control sequence ending in a backslash does not end a Bearer span', async () => {
    // Read as quoting, the final `\` pairs with the token's first letter and cuts the sequence short.
    const token = 'tJ'.repeat(15)
    for (const sequence of ['\u001b[0\\', JSON.stringify('\u001b[0\\').slice(1, -1)]) {
      const text = `prefix Bearer${' '.repeat(65)}${sequence}${token} diagnostic tail`
      for (const route of ['stdout', 'stderr', 'early stderr'] as const) {
        const rec = recorder({ secrets: [] })
        if (route === 'stdout') {
          line(rec, toolResult(text))
        } else if (route === 'stderr') {
          err(rec, `${text}\n`)
        } else {
          err(rec, text)
          rec.endedEarly()
        }
        const record = (await finish(rec)) as RawOutputCaptureDto
        const kept = record.stdout.text + record.stderr.text
        assert.ok(!kept.includes('tJtJtJtJ'), `${route}, ${JSON.stringify(sequence)}`)
        assert.ok(kept.includes('diagnostic'), `${route}, ${JSON.stringify(sequence)}`)
      }
    }
  })

  test('a token that reads as an escape after a backslash-final sequence is redacted whole', async () => {
    const csi = '\u001b[0\\'
    const token = 'u00e9DemoOpaqueValue876541'
    const variants = {
      raw: `${csi}${token}`,
      'quoted once': JSON.stringify(`${csi}${token}`).slice(1, -1),
      // Padding quoted twice before a sequence and token quoted not at all.
      'mixed depth': `\\\\t${csi}${token}`,
    }
    for (const [name, tailText] of Object.entries(variants)) {
      const text = `prefix Bearer${' '.repeat(65)}${tailText}, diagnostic tail`
      for (const route of ['stdout', 'stderr', 'early stderr'] as const) {
        const rec = recorder({ secrets: [] })
        if (route === 'stdout') {
          line(rec, toolResult(text))
        } else if (route === 'stderr') {
          err(rec, `${text}\n`)
        } else {
          err(rec, text)
          rec.endedEarly()
        }
        const record = (await finish(rec)) as RawOutputCaptureDto
        const kept = record.stdout.text + record.stderr.text
        assert.ok(!kept.includes('Opaque'), `${route}, ${name}`)
        assert.ok(kept.includes('diagnostic'), `${route}, ${name}`)
      }
    }
  })

  test('a colour code escaped as unicode and quoted again does not end a Bearer span', async () => {
    const rec = recorder({ secrets: [] })
    const token = 'G'.repeat(30)
    // `\u001b[0m` quoted once more: undoing the unicode escapes first leaves a backslash
    // before both the escape character and its bracket.
    const colour = JSON.stringify('\\u001b\\u005b0m').slice(1, -1)
    const text = `prefix Bearer${' '.repeat(65)}${colour}${token}, kept`
    line(rec, toolResult(text))
    err(rec, `${text}\n`)
    const record = (await finish(rec)) as RawOutputCaptureDto
    assert.ok(!(record.stdout.text + record.stderr.text).includes('G'.repeat(8)))
    assert.ok(record.stdout.text.includes('kept'))
    assert.ok(record.stderr.text.includes('kept'))
  })

  // Budgets counted as stored bytes.

  test('escaped tool output in the tail is counted as it is stored', async (t) => {
    stopClock(t)
    const rec = recorder()
    for (let n = 0; n < 64; n += 1) {
      line(rec, storedSized(1024, n))
    }
    // Each NUL prints as `\u0000`, 6 bytes, and is stored as `\\u0000`, 7.
    const frames = Array.from({ length: 80 }, (_, n) =>
      toolResult(`${1000 + n} ` + '\u0000'.repeat(1000)),
    )
    const printed = frames.map((frame) => Buffer.byteLength(JSON.stringify(frame)) + 1)
    const sizes = frames.map((frame) => storedLine(JSON.stringify(frame)))
    // The fixture: printed, every line fits the tail; stored, they don't.
    assert.ok(printed.reduce((a, b) => a + b) <= TAIL_LINES_BUDGET)
    assert.ok(sizes.reduce((a, b) => a + b) > TAIL_LINES_BUDGET)
    frames.forEach((frame) => line(rec, frame))
    const record = await finish(rec)
    const kept = lines(record)
    const gapAt = kept.findIndex((text) => text.startsWith('[raw-output:'))
    const tailLines = newestFitting(sizes, TAIL_LINES_BUDGET)
    assert.deepEqual(
      kept.slice(gapAt + 1).map(toolSeq),
      Array.from({ length: tailLines }, (_, n) => 1080 - tailLines + n),
    )
    assert.ok(stored(record.stdout.text) <= 576 * KIB)
  })

  test('an escape-heavy first line that fits the head printed is cut to fit it stored', async () => {
    const rec = recorder()
    // `"a` prints as 3 bytes and is stored as 5: 60 KiB printed, 100 KiB stored.
    const frame = toolResult('"a'.repeat(20 * KIB))
    assert.ok(Buffer.byteLength(JSON.stringify(frame)) < 64 * KIB)
    assert.ok(storedLine(JSON.stringify(frame)) > 64 * KIB)
    line(rec, frame)
    for (let n = 0; n < 700; n += 1) {
      line(rec, storedSized(1024, n))
    }
    const record = await finish(rec)
    const kept = lines(record)
    assert.match(kept[1]!, /^\[raw-output: line cut, \d+ bytes before the cut\]$/)
    const head = kept.slice(0, 2).join('\n')
    assert.ok(stored(head) + 2 <= 64 * KIB, `${stored(head)} stored`)
    assert.ok(stored(head) > 60 * KIB, `${stored(head)} stored`)
  })

  test('an opening image echo over the head is not held for it, though its placeholder is short', async (t) => {
    stopClock(t)
    const rec = recorder()
    const image = Buffer.alloc(75 * KIB, 7).toString('base64')
    line(
      rec,
      claude.toolResult([
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } },
      ]),
    )
    for (let n = 0; n < 700; n += 1) {
      line(rec, storedSized(1024, n))
    }
    const record = await finish(rec)
    // No head: the gap comes first, and the echo was the oldest line left out.
    assert.match(lines(record)[0]!, /^\[raw-output: \d+ lines, \d+ bytes omitted\]$/)
  })

  test('an opening frame over the step limit is admitted to the head as its marker', async (t) => {
    stopClock(t)
    const rec = recorder()
    const bytes = 1536 * KIB
    const echo = (data: string) =>
      claude.toolResult([
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
      ])
    const frame = echo('A'.repeat(bytes - JSON.stringify(echo('')).length))
    line(rec, frame)
    const sizes: number[] = []
    for (let n = 0; n < 700; n += 1) {
      const frame = storedSized(1024, n)
      sizes.push(storedLine(JSON.stringify(frame)))
      line(rec, frame)
    }
    const record = await finish(rec)
    const kept = lines(record)
    assert.match(kept[0]!, /^\[raw-output: frame not inspected, 1572864 bytes\]$/)
    const headLines = newestFitting(sizes.slice(0, 100).reverse(), 64 * KIB - storedLine(kept[0]!))
    assert.deepEqual(
      kept.slice(1, 1 + headLines).map((text) => JSON.parse(text).seq),
      Array.from({ length: headLines }, (_, n) => n),
    )
    assert.match(kept[1 + headLines]!, /^\[raw-output: \d+ lines, \d+ bytes omitted\]$/)
  })

  test('stderr keeps its newest lines when large image echoes spend the work budget', async () => {
    const rec = recorder()
    const image = Buffer.alloc(675 * KIB, 7).toString('base64')
    assert.strictEqual(image.length, 900 * KIB)
    for (let n = 0; n < 12; n += 1) {
      line(
        rec,
        claude.toolResult([
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } },
        ]),
      )
    }
    const stderrLines = Array.from(
      { length: 1800 },
      (_, n) =>
        `stderr line ${String(n).padStart(4, '0')}: retrying the request after a short wait`,
    )
    err(rec, stderrLines.join('\n') + '\n')
    const record = await finish(rec)
    const kept = record.stderr.text.split('\n')
    assert.match(kept[0]!, /^\[raw-output: \d+ bytes omitted\]$/)
    assert.strictEqual(kept.at(-2), stderrLines.at(-1))
    assert.ok(stored(record.stderr.text) <= 64 * KIB)
  })

  test('stderr lines withheld at the cap keep the record within its budget', async () => {
    const rec = recorder()
    // A piece of a known value redaction leaves, which the last check withholds.
    const piece = CANARY.capability.slice(3, 15)
    err(rec, Array.from({ length: 6000 }, (_, n) => `e${n} ${piece}`).join('\n') + '\n')
    const record = await finish(rec)
    assert.match(record.stderr.text, /\[raw-output: line withheld, \d+ bytes\]/)
    assert.ok(stored(record.stderr.text) <= 64 * KIB, `${stored(record.stderr.text)} stored`)
    noCanary(record, CANARY.capability)
  })

  test('stderr of short withheld lines reports no more bytes omitted than were printed', async () => {
    const rec = recorder()
    const piece = CANARY.capability.slice(3, 15)
    const printed = `${piece}\n`.repeat(8000)
    err(rec, printed)
    const record = await finish(rec)
    const [marker, ...kept] = record.stderr.text.split('\n')
    // Every printed line is 13 bytes; the first one kept may be only the end of its marker.
    const keptLines = kept.length - 1
    assert.strictEqual(record.stderr.bytes_omitted, (8000 - keptLines) * 13)
    assert.strictEqual(marker, `[raw-output: ${record.stderr.bytes_omitted} bytes omitted]`)
    assert.ok(record.stderr.bytes_omitted < record.stderr.bytes_read)
  })

  test('stderr that is not UTF-8 reports the bytes printed, not their replacements', async () => {
    const rec = recorder()
    const line = Buffer.concat([Buffer.alloc(63, 0xff), Buffer.from('\n')])
    rec.stderrChunk(Buffer.concat(Array.from({ length: 1500 }, () => line)), true)
    const record = await finish(rec)
    const kept = record.stderr.text.split('\n').slice(1).join('\n')
    // Each replacement character stands for one byte here.
    assert.strictEqual(record.stderr.bytes_omitted, record.stderr.bytes_read - kept.length)
  })

  test('stderr too deeply escaped to keep is omitted whole, as printed', async () => {
    const rec = recorder()
    let escaped = 'x'
    for (let layer = 0; layer < 6; layer += 1) {
      escaped = escaped.replaceAll('\\', '\\u005c').replace('x', '\\u0078')
    }
    rec.stderrChunk(Buffer.concat([Buffer.alloc(9, 0xff), Buffer.from(escaped)]), true)
    const record = await finish(rec)
    const size = record.stderr.bytes_read
    assert.strictEqual(record.stderr.text, `[raw-output: too deeply escaped, ${size} bytes]`)
    assert.strictEqual(record.stderr.bytes_omitted, size)
  })

  test('escape-heavy stderr is cut to its budget as stored', async () => {
    const rec = recorder()
    // Tabs and quotes print as 1 byte and are stored as 2.
    err(rec, Array.from({ length: 4000 }, (_, n) => `${n}\t"x"\t"y"\t"z"`).join('\n') + '\n')
    const record = await finish(rec)
    assert.match(record.stderr.text, /^\[raw-output: \d+ bytes omitted\]\n/)
    assert.ok(stored(record.stderr.text) <= 64 * KIB, `${stored(record.stderr.text)} stored`)
    assert.ok(stored(record.stderr.text) > 60 * KIB, `${stored(record.stderr.text)} stored`)
  })

  // The last check's fast paths, against the scans they replace.

  /** `jwtSpans` as it was before it returned at once on text without `eyJ`. */
  function jwtSpansScanned(text: string) {
    const runs = [...text.matchAll(/[A-Za-z0-9_-]+/g)].map(
      (m) => [m.index, m.index + m[0].length] as const,
    )
    const spans: Array<[number, number]> = []
    for (let index = 0; index + 1 < runs.length; index += 1) {
      const [start, end] = runs[index]!
      const payload = runs[index + 1]!
      const joined = (left: number, right: number) => text[left] === '.' && right === left + 1
      if (!joined(end, payload[0]) || payload[1] - payload[0] < 8 || text[payload[1]] !== '.') {
        continue
      }
      const at = text.slice(start, end).indexOf('eyJ')
      if (at === -1 || start + at + 11 > end) {
        continue
      }
      const signature = runs[index + 2]
      const signed = signature && joined(payload[1], signature[0])
      spans.push([start + at, signed ? signature[1] : payload[1] + 1])
      index += signed ? 2 : 1
    }
    return spans
  }

  /** `Redactor.leaks` as it was before the rolling hash: every window looked up in the set. */
  function leaksScanned(redactor: Redactor, text: string) {
    if (redactor.patternRemains(text)) {
      return true
    }
    const pieces = (Reflect.get(redactor, 'leakPieces') as () => Set<string>).call(redactor)
    for (let index = 0; index + 10 <= text.length; index += 1) {
      if (pieces.has(text.slice(index, index + 10))) {
        return true
      }
    }
    const labels = Reflect.get(redactor, 'labels') as Map<string, string>
    return [...labels.keys()].some((form) => form.length < 10 && text.includes(form))
  }

  test("the last check's fast paths find exactly what the scans they replace find", () => {
    const opaque = 'opaque-later-token-0d9c4b71'
    let state = 4242
    const next = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648
    const pieces = [
      'eyJ',
      'eyJhbGciOi',
      'eyJabcdefgh',
      'abcdefgh',
      'xyzxyzxyz',
      'a',
      'Z9',
      '_',
      '-',
      '.',
      ' ',
      '\\',
      '\\"',
      '\\u00',
      CANARY.capability.slice(0, 10),
      CANARY.capability.slice(7, 19),
      CANARY.capability.slice(-12),
      opaque.slice(4, 16),
      'short',
    ]
    const redactor = new Redactor([
      { value: CANARY.capability, label: 'CAP' },
      { value: opaque, label: 'OPAQUE' },
      { value: 'short', label: 'SHORT' },
    ])
    for (let round = 0; round < 4000; round += 1) {
      // Every third text joins its pieces with dots, so whole tokens form.
      const text = Array.from(
        { length: 1 + Math.floor(next() * 40) },
        () => pieces[Math.floor(next() * pieces.length)],
      ).join('')
      const label = `round ${round}: ${JSON.stringify(text)}`
      assert.deepEqual(jwtSpans(text), jwtSpansScanned(text), label)
      assert.strictEqual(redactor.leaks(text), leaksScanned(redactor, text), label)
    }
  })
})
