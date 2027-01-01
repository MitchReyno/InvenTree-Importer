import { assert, describe, expect, test } from 'vitest'
import type { AgentChild } from '#/agents/child/child.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { childRpc, codexVersion, listCodexModels, readCodexCliModels } from './cli-readers.ts'

/** An app-server child that prints `frames` in turn, or fails with an error among them. */
function child(...frames: unknown[]) {
  const sent: Record<string, unknown>[] = []
  const calls: string[] = []
  const fake = {
    send: async (message: Record<string, unknown>) => {
      sent.push(message)
    },
    next: async () => {
      const frame = frames.shift()
      if (frame instanceof Error) {
        throw frame
      }
      return frame
    },
    endInput: () => calls.push('endInput'),
    close: async () => {
      calls.push('close')
    },
  }
  return { fake: fake as unknown as AgentChild, sent, calls }
}

const initialized = { id: 1, result: { userAgent: 'bench_intake/0.166.0 (linux)' } }
const failsWith = (code: string) => expect.objectContaining({ code })

describe('cli-readers', () => {
  test('a reply is the one to its own request, and an empty result is an empty record', async () => {
    const { fake, sent } = child(
      { method: 'account/updated' },
      { id: 7, result: { other: true } },
      { id: 1, result: { ok: true } },
      { id: 2, result: null },
    )
    const rpc = childRpc(fake)

    assert.deepEqual(await rpc.request('first', { a: 1 }), { ok: true })
    assert.deepEqual(await rpc.request('second', {}), {})
    assert.deepEqual(sent, [
      { id: 1, method: 'first', params: { a: 1 } },
      { id: 2, method: 'second', params: {} },
    ])
  })

  test('an error reply is unavailable and keeps what the CLI said, and other output is malformed', async () => {
    const refused = childRpc(child({ id: 1, error: { code: -32600 } }).fake)
    await expect(refused.request('m', {})).rejects.toMatchObject({
      code: 'unavailable',
      context: { cli_error: '{"code":-32600}' },
    })
    for (const frame of [undefined, [], 'text']) {
      await expect(childRpc(child(frame).fake).request('m', {})).rejects.toEqual(
        failsWith('malformed'),
      )
    }
  })

  test('model pages are read by cursor until one names no next', async () => {
    const asked: unknown[] = []
    const pages = [
      { data: [1], nextCursor: 'b' },
      { data: [2], nextCursor: null },
    ]
    const rpc = {
      request: async (_method: string, params: unknown) => {
        asked.push(params)
        return pages[asked.length - 1]!
      },
    }

    assert.deepEqual(await listCodexModels(rpc), pages)
    assert.deepEqual(asked, [{}, { cursor: 'b' }])
  })

  test('ten pages are read at most, and a cursor is text', async () => {
    let asked = 0
    const endless = {
      request: async () => {
        asked += 1
        return { data: [], nextCursor: 'more' }
      },
    }
    let page = 0
    const ten = { request: async () => ({ nextCursor: ++page < 10 ? 'more' : null }) }

    assert.lengthOf(await listCodexModels(ten), 10)
    await expect(listCodexModels(endless)).rejects.toEqual(failsWith('malformed'))
    assert.strictEqual(asked, 10)
    await expect(listCodexModels({ request: async () => ({ nextCursor: 5 }) })).rejects.toEqual(
      failsWith('malformed'),
    )
  })

  test("Codex's version is read from this client's own user agent", () => {
    assert.strictEqual(codexVersion('bench_intake/0.166.0 (linux)'), '0.166.0')
    assert.strictEqual(codexVersion('bench_intake/0.166.0'), '0.166.0')
    for (const other of [
      'codex/0.166.0',
      'bench_intake/0.166.0-beta',
      'bench_intake/12345.0.0',
      5,
    ]) {
      assert.isNull(codexVersion(other))
    }
  })

  test('Codex is initialized, listed, told there is no more input and closed', async () => {
    const page = { data: [], nextCursor: null }
    const { fake, sent, calls } = child(initialized, { id: 2, result: page })

    assert.deepEqual(await readCodexCliModels(() => fake), { cliVersion: '0.166.0', raw: [page] })
    assert.deepEqual(
      sent.map(({ method }) => method),
      ['initialize', 'initialized', 'model/list'],
    )
    assert.deepEqual(calls, ['endInput', 'close'])
  })

  test("a child's failure is one fixed code, and the child is still closed", async () => {
    for (const [error, code] of [
      [new NativeSessionError('agent_cancelled'), 'timeout'],
      [new NativeSessionError('agent_frame_capacity'), 'malformed'],
      [new NativeSessionError('agent_process_failed'), 'unavailable'],
      [new Error('agent_cancelled'), 'unavailable'],
    ] as const) {
      const { fake, calls } = child(initialized, error)
      await expect(readCodexCliModels(() => fake)).rejects.toMatchObject({ code, cause: error })
      assert.deepEqual(calls, ['close'])
    }
    await expect(
      readCodexCliModels(() => {
        throw new NativeSessionError('agent_process_unavailable')
      }),
    ).rejects.toEqual(failsWith('unavailable'))
  })
})
