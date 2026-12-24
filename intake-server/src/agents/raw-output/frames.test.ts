import { assert, describe, test } from 'vitest'
import {
  frameText,
  sizeMarker,
  STEP_MAX_BYTES,
  TOOL_STRING_MAX_BYTES,
  utf8Bytes,
  WALK_MAX_DEPTH,
  WALK_MAX_NODES,
  withinWalkLimits,
  type RawOutputProvider,
} from './frames.ts'
import { Redactor } from './redaction.ts'

const SECRET = 'canary-value-1234'
const redactor = new Redactor([{ value: SECRET, label: 'KEY' }], ['/home/node'])
const REDACTED = redactor.redact(SECRET)
const BYTES = 321
const UNRECOGNIZED = '[raw-output: unrecognized frame, 321 bytes]'
const NOT_INSPECTED = '[raw-output: frame not inspected, 321 bytes]'

const kept = (provider: RawOutputProvider, frame: unknown, charge = () => true) =>
  frameText(provider, frame, BYTES, redactor, { charge })
/** A frame that is kept, read back. */
const read = (provider: RawOutputProvider, frame: unknown) =>
  JSON.parse(kept(provider, frame)) as Record<string, unknown>

const claudeMessage = (type: 'assistant' | 'user', ...content: unknown[]) => ({
  type,
  message: { role: type, content },
})
const claudeEvent = (event: unknown) => ({ type: 'stream_event', event })
const codex = (method: string, params: unknown = {}) => ({ method, params })
/** Text this long that is not taken for base64. */
const words = (length: number) => 'q '.repeat(length).slice(0, length)
const nested = (depth: number): unknown => (depth ? [nested(depth - 1)] : 1)

describe('raw-output frames', () => {
  describe('a frame’s layout', () => {
    test('one the provider is known to print is kept as it was', () => {
      for (const [provider, frames] of [
        [
          'claude',
          [
            { type: 'system', subtype: 'init' },
            { type: 'result', subtype: 'success' },
            { type: 'user', message: { role: 'user', content: 'Read the label.' } },
            claudeMessage('assistant', { type: 'text', text: 'Reading.' }),
            claudeMessage('user', { type: 'tool_result', content: 'done' }),
            claudeMessage('user', { type: 'tool_result' }),
            claudeMessage('user', {
              type: 'tool_result',
              content: [{ type: 'text', text: 'done' }],
            }),
            claudeEvent({ type: 'message_start' }),
            claudeEvent({ type: 'content_block_start', content_block: { type: 'text' } }),
          ],
        ],
        [
          'codex',
          [
            { id: 1, result: {} },
            { id: 1, error: { code: -32600, message: 'refused' } },
            codex('warning', { message: 'slow' }),
            codex('item/completed', { item: { type: 'agentMessage', text: 'Done.' } }),
            codex('turn/started', { turn: { id: 't' } }),
            codex('turn/completed', { turn: { items: [{ type: 'plan' }] } }),
            codex('thread/started', { thread: {} }),
            codex('thread/started', { thread: { turns: [{ items: [{ type: 'reasoning' }] }] } }),
          ],
        ],
      ] as const) {
        for (const frame of frames) {
          assert.deepEqual(read(provider, frame), frame, JSON.stringify(frame))
        }
      }
    })

    test('any other keeps only its size', () => {
      const unknown = { type: 'new_kind', text: SECRET }
      for (const [provider, frames] of [
        [
          'claude',
          [
            null,
            [],
            'text',
            unknown,
            { type: 'assistant' },
            { type: 'assistant', message: { content: [unknown] } },
            { type: 'assistant', message: { content: 7 } },
            claudeMessage('user', { type: 'tool_result', content: [unknown] }),
            claudeEvent(undefined),
            claudeEvent(unknown),
            claudeEvent({ type: 'content_block_start', content_block: unknown }),
            claudeEvent({ type: 'content_block_delta', delta: unknown }),
            { type: 'control_response' },
            { type: 'control_response', response: { response: { other: SECRET } } },
          ],
        ],
        [
          'codex',
          [
            {},
            { id: 1 },
            { id: 1, method: 'item/tool/call', params: { note: SECRET } },
            codex('item/completed', { item: unknown }),
            codex('item/started'),
            codex('turn/completed', { turn: { items: [unknown] } }),
            codex('thread/started', { thread: { turns: [{ items: [unknown] }] } }),
            codex('thread/started', { thread: { turns: 'all' } }),
          ],
        ],
      ] as const) {
        for (const frame of frames) {
          assert.strictEqual(kept(provider, frame), UNRECOGNIZED, JSON.stringify(frame))
        }
      }
    })

    test('a control reply is reduced to what admission checks', () => {
      const reply = (response: unknown, extra = {}) => ({
        type: 'control_response',
        response: { subtype: 'success', request_id: 'r1', response, ...extra },
      })

      assert.deepEqual(
        read(
          'claude',
          reply(
            {
              mcpServers: [
                {
                  name: 'bench',
                  status: 'connected',
                  config: { token: SECRET },
                  tools: [{ name: 'read_lot', description: SECRET }],
                },
                { name: 'other', status: 'failed' },
              ],
            },
            { pending_permission_requests: [{ tool: SECRET }] },
          ),
        ),
        reply(
          {
            mcpServers: [
              { name: 'bench', status: 'connected', tools: [{ name: 'read_lot' }] },
              { name: 'other', status: 'failed', tools: [] },
            ],
          },
          { pending_permission_requests: 1 },
        ),
      )
      assert.deepEqual(
        read(
          'claude',
          reply({
            claude_code_version: '2.1.319',
            session_state: 'idle',
            commands: [{ name: SECRET }, { name: 'help' }],
            agents: [{ name: 'explore', prompt: SECRET }],
            account: { email: SECRET },
          }),
        ),
        reply({
          claude_code_version: '2.1.319',
          session_state: 'idle',
          commands: 2,
          agents: ['explore'],
        }),
      )
    })
  })

  describe('redaction', () => {
    test('reaches every string, property name and JSON held in a string', () => {
      const frame = claudeMessage('user', {
        type: 'tool_result',
        content: `log ${JSON.stringify({ [SECRET]: [{ token: SECRET, n: 1 }] })} at /home/node/x`,
        [SECRET]: { list: [SECRET, 1, null, true] },
      })

      assert.notInclude(kept('claude', frame), SECRET)
      assert.deepEqual(
        read('claude', frame),
        claudeMessage('user', {
          type: 'tool_result',
          content: `log ${JSON.stringify({ [REDACTED]: [{ token: REDACTED, n: 1 }] })} at ~/x`,
          [REDACTED]: { list: [REDACTED, 1, null, true] },
        }),
      )
    })

    test('leaves embedded JSON as printed where nothing in it was secret', () => {
      const printed = 'a } then [1, 2 } and {"a" : 1}, "quoted [" and { "open": '
      const frame = claudeMessage('user', { type: 'tool_result', content: printed })

      assert.deepEqual(read('claude', frame), frame)
    })

    test('two names that become one keep nothing, nor does one that sets a prototype', () => {
      const named = (text: string) =>
        kept('claude', JSON.parse(`{"type":"system",${text}}`) as unknown)

      assert.strictEqual(named(`"${SECRET}":1,"${REDACTED}":2`), NOT_INSPECTED)
      assert.strictEqual(named('"__proto__":{"a":1}'), NOT_INSPECTED)
      const embedded = JSON.stringify(`{"${SECRET}":1,"${REDACTED}":2}`)
      assert.strictEqual(named(`"text":${embedded}`), NOT_INSPECTED)
    })
  })

  describe('text kept as its size', () => {
    test('encrypted reasoning and stream fragments are, where the provider writes them', () => {
      assert.deepEqual(
        read(
          'claude',
          claudeMessage(
            'assistant',
            { type: 'thinking', thinking: 'Hm.', signature: 'abcd' },
            { type: 'redacted_thinking', data: 'abcdef' },
          ),
        ),
        claudeMessage(
          'assistant',
          { type: 'thinking', thinking: 'Hm.', signature: '[encrypted reasoning: 4 bytes]' },
          { type: 'redacted_thinking', data: '[encrypted reasoning: 6 bytes]' },
        ),
      )
      for (const [delta, sized] of [
        [{ type: 'text_delta', text: 'é' }, { text: '[text: 2 bytes]' }],
        [{ type: 'input_json_delta', partial_json: '{"a' }, { partial_json: '[text: 3 bytes]' }],
        [{ type: 'thinking_delta', thinking: 'Hm.' }, { thinking: '[reasoning: 3 bytes]' }],
        [
          { type: 'signature_delta', signature: 'abcd' },
          { signature: '[encrypted reasoning: 4 bytes]' },
        ],
      ]) {
        assert.deepEqual(
          read('claude', claudeEvent({ type: 'content_block_delta', delta })),
          claudeEvent({ type: 'content_block_delta', delta: { ...delta, ...sized } }),
        )
      }
      for (const [method, kind] of [
        ['item/agentMessage/delta', 'text'],
        ['item/reasoning/textDelta', 'reasoning'],
        ['item/commandExecution/outputDelta', 'tool output'],
      ] as const) {
        assert.deepEqual(
          read('codex', codex(method, { itemId: 'i', delta: 'abc' })),
          codex(method, { itemId: 'i', delta: `[${kind}: 3 bytes]` }),
        )
      }
    })

    test('the same shapes in a tool’s input are ordinary text', () => {
      const frame = claudeMessage('assistant', {
        type: 'tool_use',
        input: { type: 'thinking', signature: 'abcd' },
      })

      assert.deepEqual(read('claude', frame), frame)
    })

    test('a string too long to keep names whether a tool printed it', () => {
      const long = words(TOOL_STRING_MAX_BYTES + 1)
      const tool = `[tool output: ${long.length} bytes]`
      const at = (provider: RawOutputProvider, frame: unknown) =>
        JSON.stringify(read(provider, frame))

      for (const frame of [
        claudeMessage('user', { type: 'tool_result', content: long }),
        claudeMessage('user', { type: 'tool_result', content: [{ type: 'text', text: long }] }),
        { type: 'user', message: { content: 'x' }, tool_use_result: { stdout: long } },
      ]) {
        assert.include(at('claude', frame), tool)
      }
      for (const item of [
        { type: 'commandExecution', aggregatedOutput: long },
        { type: 'mcpToolCall', result: { content: long } },
        { type: 'fileChange', changes: [{ diff: long }] },
      ]) {
        assert.include(at('codex', codex('item/completed', { item })), tool)
      }
      assert.include(
        at('claude', claudeMessage('assistant', { type: 'text', text: long })),
        `[text: ${long.length} bytes]`,
      )
      const fits = claudeMessage('user', { type: 'tool_result', content: long.slice(1) })
      assert.deepEqual(read('claude', fits), fits)
    })
  })

  describe('limits', () => {
    test('a line is measured without parsing it, brackets in strings aside', () => {
      const deep = (depth: number) => '['.repeat(depth) + ']'.repeat(depth)
      const wide = (values: number) => `[${'1,'.repeat(values - 2)}1]`

      assert.isTrue(withinWalkLimits(deep(WALK_MAX_DEPTH)))
      assert.isFalse(withinWalkLimits(deep(WALK_MAX_DEPTH + 1)))
      assert.isTrue(withinWalkLimits(wide(WALK_MAX_NODES)))
      assert.isFalse(withinWalkLimits(Buffer.from(wide(WALK_MAX_NODES + 1))))
      assert.isTrue(withinWalkLimits(JSON.stringify(`"\\${'['.repeat(WALK_MAX_DEPTH + 1)}`)))
    })

    test('a frame too deep, or too large once walked, keeps only its size', () => {
      const system = (value: unknown) => kept('claude', { type: 'system', value })

      assert.notStrictEqual(system(nested(WALK_MAX_DEPTH - 1)), NOT_INSPECTED)
      assert.strictEqual(system(nested(WALK_MAX_DEPTH)), NOT_INSPECTED)
      const part = words(TOOL_STRING_MAX_BYTES)
      assert.notStrictEqual(system(Array.from({ length: 3 }, () => part)), NOT_INSPECTED)
      const parts = Array.from({ length: STEP_MAX_BYTES / TOOL_STRING_MAX_BYTES }, () => part)
      assert.strictEqual(system(parts), NOT_INSPECTED)
    })

    test('a frame whose first or last work is over the budget keeps only its size', () => {
      const frame = claudeMessage('user', { type: 'tool_result', content: '{"a":1}' })
      let charges = 0
      assert.notStrictEqual(
        kept('claude', frame, () => {
          charges += 1
          return true
        }),
        NOT_INSPECTED,
      )

      for (const refused of [1, charges - 1, charges]) {
        let at = 0
        const text = kept('claude', frame, () => {
          at += 1
          return at !== refused
        })
        assert.strictEqual(text, NOT_INSPECTED, `charge ${refused} of ${charges}`)
      }
    })
  })

  test('a marker gives the size in bytes and why', () => {
    assert.strictEqual(utf8Bytes('é'), 2)
    assert.strictEqual(sizeMarker(12, 'invalid'), '[raw-output: line not valid JSON, 12 bytes]')
  })
})
