import { assert, describe, test } from 'vitest'
import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'
import { decodeEffectsPlan } from './effects-plan.ts'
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
const detailed = () => newRecordsPlan({ makes: 'stock', details: DETAILS, stockTags: TAGS })

const decode = (value: unknown) => {
  const bytes = Buffer.from(canonical(value))
  return decodeEffectsPlan(bytes, sha256(bytes))
}

describe('stock details in an effects plan', () => {
  test('a line holds its details and tags, and is linked, tagged, noted, then given its files', () => {
    const { plan, keys } = detailed()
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
    const { plan } = newRecordsPlan({ makes: 'stock' })
    assert.deepInclude(plan.operations[0], { details: {}, tags: [] })
    assert.notInclude(
      plan.effects.map(({ kind }) => kind),
      'stock_tags',
    )
    assert.deepEqual(decode(plan), plan)
  })

  test('a plan is refused when a line’s details, tags or tags step were changed', () => {
    const { plan } = detailed()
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

  // An approval seals these bytes, so a change to them needs a plan version of its own.
  const DIGESTS = {
    plan: '78b49df6f5b5ed80e5ac44920b064157d1e5cde05718d47dca97d98c5196e374',
    'owned-fake-effects/5': '576d7f65661524c60aa64e17928d58dccdbc4c645506cf4187aea10ae9e879ca',
    'inventree-effects/2': 'ed69456fc368743bd11fa27c5f3b7183005b55bc6a8702d6248789bd96c7fbaa',
  }

  test('the bytes of a plan and of each manifest are the ones approvals hold', () => {
    const { plan } = newRecordsPlan()
    assert.deepEqual(
      {
        plan: sha256(canonical(plan)).toString('hex'),
        'owned-fake-effects/5': effectsManifestDigestFor('owned-fake-effects/5'),
        'inventree-effects/2': effectsManifestDigestFor('inventree-effects/2'),
      },
      DIGESTS,
    )
  })
})
