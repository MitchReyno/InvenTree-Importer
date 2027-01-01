import { canonical } from '@invimport/contracts/json'
import { assert, describe, test } from 'vitest'
import { cataloguePlan, DRAFTS, type CatalogueRecords } from '#test/support/catalogue-plan.ts'
import { id } from '#test/support/effects-run-plan.ts'
import { sha256 } from '#/digest.ts'
import { catalogueSpecDigest, type CatalogueRecord } from './catalogue-plan.ts'
import {
  decodeEffectsPlan,
  partSpecDigest,
  type EffectOperation,
  type EffectsPlan,
} from './effects-plan.ts'

const PRIOR = { runId: id(901), intentId: id(902), pk: '610' }

const decode = (value: unknown) => {
  const bytes = Buffer.from(canonical(value))
  return decodeEffectsPlan(bytes, sha256(bytes))
}
/** A plan built from changed drafts, whose digests, creates and order all fit them. */
const built = (records: CatalogueRecords) => () => cataloguePlan(records).plan

describe('catalogue-decode', () => {
  test('a plan with every kind of draft reads back as it was built', () => {
    for (const records of [{}, { priors: { eprom: PRIOR, acme: PRIOR } }, { partPrior: PRIOR }]) {
      const { plan } = cataloguePlan(records)
      assert.deepEqual(decode(plan), plan)
    }
  })

  test('a draft InvenTree would store differently or refuse is refused', () => {
    const { memory, resistance, acme, grade } = DRAFTS
    const template = (spec: object) => ({
      drafts: { resistance: { ...resistance, spec: { ...resistance.spec, ...spec } } },
    })
    const changed: [string, CatalogueRecords][] = [
      ['padded', { drafts: { acme: { ...acme, spec: { name: ' Acme' } } } }],
      ['HTML', { drafts: { acme: { ...acme, spec: { name: '<b>Acme</b>' } } } }],
      ['empty', { drafts: { memory: { ...memory, spec: { name: '', parent: null } } } }],
      ['long', { drafts: { acme: { ...acme, spec: { name: 'a'.repeat(101) } } } }],
      ['long units', template({ units: 'o'.repeat(26) })],
      ['checkbox units', template({ checkbox: true })],
      ['choice with a comma', template({ choices: ['a,b'] })],
      ['equal choices', template({ choices: ['a', 'a'] })],
      ['many choices', template({ choices: Array.from({ length: 49 }, (_, n) => `c${n}`) })],
      [
        'twin template',
        { drafts: { grade: { ...grade, spec: { ...grade.spec, name: 'PULL-UP' } } } },
      ],
    ]
    for (const [name, records] of changed) {
      const code =
        name === 'twin template' ? 'duplicate_catalogue_record' : 'unsupported_catalogue_spec'
      assert.throws(built(records), code, undefined, name)
    }
  })

  test('a plan is refused when its drafts, their order or their creates were changed', () => {
    const { plan } = cataloguePlan()
    const catalogue = plan.catalogue!
    const spec = (index: number, change: object) => {
      const next = { ...catalogue[index]!.spec, ...change } as CatalogueRecord['spec']
      return catalogue.map((item, at) =>
        at === index ? { ...item, spec: next, specDigest: catalogueSpecDigest(next) } : item,
      )
    }
    const { catalogue: _catalogue, ...without } = plan
    const first = (change: object) => ({
      ...plan,
      catalogue: catalogue.map((item, at) => (at === 0 ? { ...item, ...change } : item)),
    })
    const effects = (change: (effect: EffectOperation) => EffectOperation[]) => ({
      ...plan,
      effects: plan.effects.flatMap(change),
    })
    const changed: [string, object, string][] = [
      ['no catalogue', without, 'invalid_effects_plan'],
      ['no drafts', { ...plan, catalogue: [] }, 'catalogue_draft_missing'],
      ['reversed', { ...plan, catalogue: [...catalogue].reverse() }, 'catalogue_index_mismatch'],
      [
        'a renamed draft',
        { ...plan, catalogue: spec(0, { name: 'Memories' }) },
        'effect_index_mismatch',
      ],
      ['a moved draft', { ...plan, catalogue: spec(0, { parent: null }) }, 'effect_index_mismatch'],
      ['another digest', first({ specDigest: 'a'.repeat(64) }), 'unsupported_catalogue_spec'],
      ['a claimed prior', first({ prior: PRIOR }), 'effect_index_mismatch'],
      ['an unknown kind', first({ kind: 'location' }), 'unsupported_catalogue_spec'],
      [
        'one draft twice',
        { ...plan, catalogue: [catalogue[0]!, ...catalogue] },
        'unsupported_catalogue_spec',
      ],
      [
        'a create left out',
        effects((effect) => (effect.kind === 'create_manufacturer' ? [] : [effect])),
        'effect_index_mismatch',
      ],
      [
        'a create that waits for nothing',
        effects((effect) =>
          effect.kind === 'create_category' ? [{ ...effect, dependencies: [] }] : [effect],
        ),
        'effect_index_mismatch',
      ],
    ]
    for (const [name, value, expected] of changed) {
      assert.throws(() => decode(value), expected, undefined, name)
    }
  })

  test('a reference to another kind of draft, or a link for another pair, is refused', () => {
    const { resistanceLink, eprom, memory, resistance, acme, gradeLink } = DRAFTS
    const link = (spec: object) => ({
      drafts: { resistanceLink: { ...resistanceLink, spec: { ...resistanceLink.spec, ...spec } } },
    })
    const changed: [string, CatalogueRecords][] = [
      [
        'a category in a template',
        {
          drafts: {
            eprom: { ...eprom, spec: { name: 'EPROM', parent: { draftId: resistance.draftId } } },
          },
        },
      ],
      [
        'a template as the category of an earlier Part',
        {
          partPrior: PRIOR,
          spec: { category: { draft_id: resistance.draftId, kind: 'category' } },
        },
      ],
      ['a link for the parent category', link({ category: { draftId: memory.draftId } })],
      ['a link for another template', link({ template: { pk: '11' } })],
      ['a link for a manufacturer', link({ template: { draftId: acme.draftId } })],
      [
        'two links for one pair',
        {
          drafts: { gradeLink: { ...gradeLink, spec: resistanceLink.spec } },
        },
      ],
    ]
    for (const [name, records] of changed) {
      assert.throws(built(records), /catalogue_|duplicate_/, undefined, name)
    }
  })

  test('a Part may not pair a new category with a link InvenTree already has', () => {
    const { plan } = cataloguePlan()
    const mapping = {
      observation_id: id(31),
      target_context_id: id(3),
      model: 'category_parameter',
      pk: '31',
    } as const
    const parameters = plan.parts[0]!.spec.parameters.slice(0, 1)
    const spec = { parameters: [{ ...parameters[0]!, category_mapping: mapping }] }
    assert.throws(built({ spec }), 'catalogue_link_incompatible')
  })

  test('an earlier version’s Part can’t name a draft', () => {
    const { plan } = cataloguePlan()
    const part = plan.parts[0]!
    const { catalogue: _catalogue, ...fields } = plan
    const fourth = {
      ...fields,
      version: 'bench-effects-plan/4',
      parts: [{ ...part, specDigest: partSpecDigest(part.spec) }],
    } as unknown as EffectsPlan
    assert.throws(() => decode(fourth))
  })
})
