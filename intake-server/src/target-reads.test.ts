import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import type { inventoryTransport } from '#/inventory/transport.ts'
import { targetReads } from './target-reads.ts'

useSystemClock()

const BINDING = { targetId: 'target', contextId: 'context' }
const SIGNAL = new AbortController().signal

/** A transport that answers nothing useful and keeps what it was asked. */
function recordingTransport() {
  const asked: { method: string; binding: unknown; rest: unknown[] }[] = []
  const transport = new Proxy({} as ReturnType<typeof inventoryTransport>, {
    get:
      (_target, method: string) =>
      async (binding: unknown, ...rest: unknown[]) => {
        asked.push({ method, binding, rest })
        return new Response(null, { status: 503 })
      },
  })
  return { transport, asked }
}

describe('targetReads', () => {
  const file = { pk: '7', partPk: '29', path: '/media/a.pdf' }
  type Reads = ReturnType<typeof targetReads>
  const READS: Record<
    string,
    { ask: (reads: Reads) => Promise<unknown>; sends: { method: string; rest: unknown[] } }
  > = {
    record: {
      ask: (reads) => reads.record({ kind: 'get_part', pk: '29' }),
      sends: { method: 'read', rest: [{ kind: 'get_part', pk: '29' }] },
    },
    probe: {
      ask: (reads) => reads.probe(SIGNAL),
      sends: { method: 'probe', rest: [SIGNAL] },
    },
    serverVersion: {
      ask: (reads) => reads.serverVersion(SIGNAL),
      sends: { method: 'serverVersion', rest: [SIGNAL] },
    },
    'attachment metadata': {
      ask: (reads) => reads.attachments.metadata('29'),
      sends: { method: 'readPartAttachmentMetadata', rest: ['29'] },
    },
    'attachment file': {
      ask: (reads) => reads.attachments.file(file),
      sends: { method: 'readPartAttachmentFile', rest: [file] },
    },
  }

  for (const [name, { ask, sends }] of Object.entries(READS)) {
    test(`${name} is asked of the one target`, async () => {
      const { transport, asked } = recordingTransport()
      await ask(targetReads(transport, BINDING))
      assert.deepEqual(asked, [{ ...sends, binding: BINDING }])
    })
  }

  const READERS: Record<string, [method: string, ask: (reads: Reads) => Promise<unknown>]> = {
    capture: ['read', (reads) => reads.capture({ model: 'part', pk: '29' })],
    catalogue: ['list', (reads) => reads.catalogue.search('location', 'drawer')],
    match: [
      'matchList',
      (reads) =>
        reads.match.list({ kind: 'search_parts', search: '10k', limit: 5, offset: 0 }, 1000),
    ],
    lookups: ['list', (reads) => reads.lookups.catalogue.search('location', 'drawer')],
    orders: ['readOrders', (reads) => reads.orders.order('5', 1000)],
  }

  for (const [name, [method, ask]] of Object.entries(READERS)) {
    test(`the ${name} reader reads the one target`, async () => {
      const { transport, asked } = recordingTransport()
      // The answer is unusable, and each reader says so in its own way.
      await ask(targetReads(transport, BINDING)).catch(() => undefined)
      assert.isNotEmpty(asked)
      assert.deepEqual(
        asked.filter((call) => call.method !== method || call.binding !== BINDING),
        [],
      )
    })
  }
})
