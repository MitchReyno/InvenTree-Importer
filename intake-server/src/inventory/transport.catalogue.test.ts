import { assert, describe, expect, test } from 'vitest'
import type { EffectsCapability } from '#/execution/effects/effects-capability.ts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { useSystemClock } from '#test/support/clocks.ts'

useSystemClock()

const BINDING = { targetId: 'owned-fixture', contextId: 'owned-context' }
const ORIGIN = 'http://127.0.0.1:9'
const PATHS = {
  create_category: '/api/part/category/',
  create_template: '/api/parameter/template/',
  create_category_link: '/api/part/category/parameters/',
  create_manufacturer: '/api/company/',
} as const
const KINDS = Object.keys(PATHS) as (keyof typeof PATHS)[]

function transportWith(effectsCapability?: EffectsCapability) {
  const sent: string[] = []
  const transport = inventoryTransport(
    {
      ...BINDING,
      kind: 'owned-disposable',
      origin: ORIGIN,
      protectedOrigins: ['https://protected.invalid'],
      credential: 'fake-only',
      effectsCapability,
    },
    async (url, init) => {
      sent.push(`${init?.method} ${String(url).slice(ORIGIN.length)}`)
      return new Response('{}', { status: 201 })
    },
  )
  return { transport, sent }
}

describe('transport', () => {
  test('a catalogue create is sent to its own list, and read back from its detail', async () => {
    const { transport, sent } = transportWith('owned-fake-effects/5')
    for (const kind of KINDS) {
      await transport.sendSupported(BINDING, kind, '{}')
      await transport.readSupported(BINDING, kind, '12')
    }
    assert.deepEqual(
      sent,
      KINDS.flatMap((kind) => [`POST ${PATHS[kind]}`, `GET ${PATHS[kind]}12/`]),
    )
  })

  test('one is refused without the capability its profile’s kind holds', async () => {
    for (const capability of [undefined, 'inventree-effects/2'] as const) {
      const { transport, sent } = transportWith(capability)
      for (const kind of KINDS) {
        await expect(transport.sendSupported(BINDING, kind, '{}')).rejects.toThrow(
          'effects_capability_refused',
        )
        await expect(transport.readSupported(BINDING, kind, '12')).rejects.toThrow(
          'effects_read_refused',
        )
      }
      assert.isEmpty(sent)
    }
  })
})
