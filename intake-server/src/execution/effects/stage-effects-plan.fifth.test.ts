import { assert, describe, test } from 'vitest'
import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'
import { decodeEffectsPlan, effectsVersionFor, maxCatalogueEffects } from './effects-plan.ts'
import { effectsManifestDigestFor } from './effects-capability.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { linkEffectKey, noteEffectKey, stockAttachmentKey, tagsEffectKey } from './stock-steps.ts'

const DETAILS = {
  batch: '9402',
  packaging: 'Tube, sealed',
  status: '50',
  notes: 'Quantity is approximate.\n\nBent lead',
  purchase_price: '0.35',
  purchase_price_currency: 'AUD',
}
const TAGS = ['NOS', 'nsn:5961-00-123-4567']
const fifth = () =>
  newRecordsPlan({ version: 5, makes: 'stock', details: DETAILS, stockTags: TAGS })

const decode = (value: unknown) => {
  const bytes = Buffer.from(canonical(value))
  return decodeEffectsPlan(bytes, sha256(bytes))
}

describe('fifth-effects-plan', () => {
  test('a line holds its details and tags, and is linked, tagged, noted, then given its files', () => {
    const { plan, keys } = fifth()
    assert.strictEqual(plan.version, 'bench-effects-plan/5')
    assert.strictEqual(plan.build, 'bench-effects/5')
    assert.deepInclude(plan.operations[0], { details: DETAILS, tags: TAGS })
    const link = linkEffectKey(keys.newStock)
    assert.deepEqual(
      plan.effects.slice(0, 4).map((effect) => [effect.operationKey, effect.dependencies]),
      [
        [link, [keys.newStock]],
        [tagsEffectKey(keys.newStock), [keys.newStock, link]],
        [noteEffectKey(keys.newStock), [keys.newStock, link]],
        [keys.photo, [keys.newStock, link]],
      ],
    )
    assert.strictEqual(keys.photo, stockAttachmentKey(plan.attachments[0]!.artifactKey))
    assert.deepEqual(plan.effects[1]!.input, {
      tag_count: '2',
      tags_sha256: sha256(canonical(TAGS)).toString('hex'),
    })
    assert.deepEqual(plan.effects[2]!.input, {
      title: 'Import notes',
      content_sha256: sha256('<p>Quantity is approximate.</p><p>Bent lead</p>').toString('hex'),
    })
    assert.deepEqual(decode(plan), plan)
  })

  test('a line with no detail and no tag holds both empty, and has no tags step', () => {
    const { plan } = newRecordsPlan({ version: 5, makes: 'stock' })
    assert.deepInclude(plan.operations[0], { details: {}, tags: [] })
    assert.notInclude(
      plan.effects.map(({ kind }) => kind),
      'stock_tags',
    )
    assert.deepEqual(decode(plan), plan)
  })

  test('a plan is refused when a line’s details, tags or tags step were changed', () => {
    const { plan } = fifth()
    const line = (fields: object) => ({
      ...plan,
      operations: plan.operations.map((operation, index) =>
        index ? operation : { ...operation, ...fields },
      ),
    })
    const { details: _details, ...bare } = plan.operations[0]!
    const changed = [
      line({ details: { ...DETAILS, status: '60' } }),
      line({ details: { ...DETAILS, serial: '1' } }),
      line({ details: { ...DETAILS, notes: 'Other' } }),
      line({ details: { ...DETAILS, purchase_price_currency: undefined } }),
      line({ tags: ['NOS'] }),
      line({ tags: [...TAGS].reverse() }),
      line({ tags: Array.from({ length: 33 }, (_, index) => `tag ${index}`) }),
      { ...plan, operations: [bare, ...plan.operations.slice(1)] },
      { ...plan, effects: plan.effects.filter(({ kind }) => kind !== 'stock_tags') },
      { ...plan, build: 'bench-effects/4' },
      { ...plan, capability: 'owned-fake-effects/4' },
      { ...plan, manifestDigest: effectsManifestDigestFor('inventree-effects/2') },
    ]
    for (const [index, value] of changed.entries()) {
      const known = JSON.parse(JSON.stringify(value)) as unknown
      assert.throws(() => decode(known), undefined, undefined, `change ${index}`)
    }
  })

  test('an earlier version’s line can hold neither details nor tags', () => {
    const { plan } = newRecordsPlan({ version: 4, makes: 'stock' })
    for (const fields of [{ details: {} }, { tags: [] }, { details: {}, tags: [] }]) {
      const operations = plan.operations.map((operation) => ({ ...operation, ...fields }))
      assert.throws(() => decode({ ...plan, operations }))
    }
  })

  test('both capabilities encode this version, whose catalogue budget alone is larger', () => {
    assert.strictEqual(effectsVersionFor('owned-fake-effects/5'), 'bench-effects-plan/5')
    assert.strictEqual(effectsVersionFor('inventree-effects/2'), 'bench-effects-plan/5')
    assert.strictEqual(maxCatalogueEffects('bench-effects-plan/5'), 300)
    for (const version of [1, 2, 3, 4] as const) {
      assert.strictEqual(maxCatalogueEffects(`bench-effects-plan/${version}`), 100)
    }
  })

  // Taken from the build before `/5` existed, so a change to an earlier plan's bytes fails here.
  const EARLIER_DIGESTS = {
    third: '7044a47d67f0b3148683abd92a3f923b29022098bc213ea60e213f24db87fcc6',
    fourth: '0e10424c631c274d829cdfb05371d6934972b7826c77b7819ecadf859242c410',
    'owned-fake-effects/4': '6ea1f2905c2271fdbbfcaabbfe593efde4684530dea76faeecbd56b373e11a46',
    'inventree-effects/1': 'f405c2a6f95d7bc33e38861ceb439416029781560ddca4c60496c4830f0634fb',
  }

  test('/3 and /4 plan bytes and /4 manifests are unchanged by /5', () => {
    const digest = (version: 3 | 4) =>
      sha256(canonical(newRecordsPlan({ version }).plan)).toString('hex')
    assert.deepEqual(
      {
        third: digest(3),
        fourth: digest(4),
        'owned-fake-effects/4': effectsManifestDigestFor('owned-fake-effects/4'),
        'inventree-effects/1': effectsManifestDigestFor('inventree-effects/1'),
      },
      EARLIER_DIGESTS,
    )
  })
})
