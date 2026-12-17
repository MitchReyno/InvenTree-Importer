import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import {
  CAPABILITY_GATES,
  capabilityAdmits,
  capabilityHeldBy,
  type CapabilityKind,
} from '#/execution/effects/effects-capability.ts'

describe('effects-capability', () => {
  const BASE: CapabilityKind[] = [
    'create_part',
    'parameter',
    'manufacturer',
    'supplier',
    'create_stock',
    'part_attachment',
  ]
  const RECORD: CapabilityKind[] = ['create_location', 'create_company']
  const STAGE: CapabilityKind[] = ['part_image', 'datasheet_fill', 'parameter_fill']

  /** The spec's "Target effect capability gating" table, written out independently. */
  const EXPECTED: Record<string, { holder: string; admits: CapabilityKind[] }> = {
    'owned-fake-media/1': { holder: 'owned-disposable', admits: ['stock_attachment'] },
    'owned-fake-effects/1': { holder: 'owned-disposable', admits: BASE },
    'owned-fake-effects/2': { holder: 'owned-disposable', admits: [...BASE, ...RECORD] },
    'owned-fake-effects/3': { holder: 'owned-disposable', admits: [...BASE, ...RECORD, ...STAGE] },
    'owned-fake-effects/4': {
      holder: 'owned-disposable',
      admits: [...BASE, ...RECORD, ...STAGE, 'stock_attachment', 'link_stock_barcode'],
    },
    'inventree-effects/1': {
      holder: 'designated-inventree',
      admits: [...BASE, ...RECORD, ...STAGE, 'stock_attachment', 'link_stock_barcode'],
    },
  }
  const EVERY_KIND = [
    ...new Set(Object.values(EXPECTED).flatMap((entry) => entry.admits)),
  ] as CapabilityKind[]

  test('each capability admits exactly the kinds the gating table lists', () => {
    assert.deepEqual(Object.keys(CAPABILITY_GATES).sort(), Object.keys(EXPECTED).sort())
    for (const [capability, expected] of Object.entries(EXPECTED)) {
      for (const kind of EVERY_KIND) {
        assert.strictEqual(
          capabilityAdmits(capability, kind),
          expected.admits.includes(kind),
          `${capability} ${kind}`,
        )
      }
    }
  })

  test('a capability is held only by its profile kind', () => {
    for (const [capability, expected] of Object.entries(EXPECTED)) {
      for (const profile of ['owned-disposable', 'designated-inventree', 'protected-read-only']) {
        assert.strictEqual(
          capabilityHeldBy(capability, profile),
          expected.holder === profile,
          `${capability} on ${profile}`,
        )
      }
    }
  })

  test('a barcode link needs the fourth effects version; unknown capabilities admit nothing', () => {
    assert.strictEqual(capabilityAdmits('owned-fake-effects/3', 'link_stock_barcode'), false)
    assert.strictEqual(capabilityAdmits('owned-fake-effects/4', 'link_stock_barcode'), true)
    for (const capability of [undefined, '', 'owned-fake-stock/1', 'inventree-effects/2']) {
      for (const kind of EVERY_KIND) {
        assert.strictEqual(capabilityAdmits(capability, kind), false, `${capability} ${kind}`)
      }
      assert.strictEqual(capabilityHeldBy(capability, 'owned-disposable'), false)
    }
  })

  test('designation lists the supported InvenTree API versions in the designated manifest', () => {
    assert.deepEqual(CAPABILITY_GATES['inventree-effects/1'].apiVersions, [530])
  })
})
