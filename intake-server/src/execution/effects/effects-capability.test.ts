import { assert, test, describe } from 'vitest'
import {
  CAPABILITY_GATES,
  DESIGNATED_EFFECTS_MANIFEST,
  DESIGNATED_FIFTH_EFFECTS_MANIFEST,
  FIFTH_EFFECTS_MANIFEST,
  FOURTH_EFFECTS_MANIFEST,
  capabilityAdmits,
  capabilityHeldBy,
  catalogueCreationAdmitted,
  effectsManifestDigestFor,
  datasheetPlacementAdmitted,
  existingPartChangesAdmitted,
  stageEffectsAdmitted,
  stockDetailsAdmitted,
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

  const FOURTH: CapabilityKind[] = [
    ...BASE,
    ...RECORD,
    ...STAGE,
    'stock_attachment',
    'link_stock_barcode',
  ]
  const FIFTH: CapabilityKind[] = [
    ...FOURTH,
    'stock_details',
    'stock_tags',
    'catalogue_create',
    'existing_part_change',
  ]

  /** The spec's "Target effect capability gating" table, written out independently. */
  const EXPECTED: Record<string, { holder: string; admits: CapabilityKind[] }> = {
    'owned-fake-media/1': { holder: 'owned-disposable', admits: ['stock_attachment'] },
    'owned-fake-effects/1': { holder: 'owned-disposable', admits: BASE },
    'owned-fake-effects/2': { holder: 'owned-disposable', admits: [...BASE, ...RECORD] },
    'owned-fake-effects/3': { holder: 'owned-disposable', admits: [...BASE, ...RECORD, ...STAGE] },
    'owned-fake-effects/4': {
      holder: 'owned-disposable',
      admits: FOURTH,
    },
    'owned-fake-effects/5': { holder: 'owned-disposable', admits: FIFTH },
    'inventree-effects/2': { holder: 'designated-inventree', admits: FIFTH },
    'inventree-effects/1': {
      holder: 'designated-inventree',
      admits: FOURTH,
    },
  }
  const EVERY_KIND = FIFTH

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
    for (const capability of [undefined, '', 'owned-fake-stock/1', 'inventree-effects/3']) {
      for (const kind of EVERY_KIND) {
        assert.strictEqual(capabilityAdmits(capability, kind), false, `${capability} ${kind}`)
      }
      assert.strictEqual(capabilityHeldBy(capability, 'owned-disposable'), false)
    }
  })

  test('only the fifth version adds stock details, a batch’s drafts, existing-Part changes and datasheets', () => {
    for (const capability of ['owned-fake-effects/5', 'inventree-effects/2']) {
      assert.ok(stockDetailsAdmitted(capability))
      assert.ok(stageEffectsAdmitted(capability))
      assert.ok(catalogueCreationAdmitted(capability))
      assert.ok(existingPartChangesAdmitted(capability))
      assert.ok(datasheetPlacementAdmitted(capability))
    }
    for (const capability of [undefined, 'owned-fake-effects/4', 'inventree-effects/1']) {
      assert.ok(!stockDetailsAdmitted(capability))
      assert.ok(!catalogueCreationAdmitted(capability))
      assert.ok(!existingPartChangesAdmitted(capability))
      assert.ok(!datasheetPlacementAdmitted(capability))
    }
  })

  test('each fifth manifest is the fourth’s scope with its own name, build and additions', () => {
    const added = {
      version: 'bench-effects-capability/5',
      build: 'bench-effects/5',
      stockDetails: 'batch_packaging_status_notes_price_on_create',
      stockTags: 'read_set_after_link_read_back',
      catalogueEffectsPerPlan: '300',
      categoryTemplateCompanyCreation: true as const,
      catalogueCreation: 'category_template_link_manufacturer_from_batch_drafts' as const,
      existingPartChange: 'parameter_expected_value_or_absent_company_part' as const,
      manufacturerPartDatasheet: 'attachment_commented_datasheet_when_none' as const,
      provenanceFiles: 'json_attachment_per_written_record_after_the_round' as const,
    }
    assert.deepEqual(FIFTH_EFFECTS_MANIFEST, {
      ...FOURTH_EFFECTS_MANIFEST,
      ...added,
      capability: 'owned-fake-effects/5',
    })
    assert.deepEqual(DESIGNATED_FIFTH_EFFECTS_MANIFEST, {
      ...DESIGNATED_EFFECTS_MANIFEST,
      ...added,
      capability: 'inventree-effects/2',
    })
    const keys = ['owned-fake-effects/4', 'owned-fake-effects/5', 'inventree-effects/2'] as const
    assert.strictEqual(new Set(keys.map(effectsManifestDigestFor)).size, 3)
  })

  test('designation lists the supported InvenTree API versions in the designated manifest', () => {
    assert.deepEqual(CAPABILITY_GATES['inventree-effects/1'].apiVersions, [530])
    assert.deepEqual(CAPABILITY_GATES['inventree-effects/2'].apiVersions, [530])
  })
})
