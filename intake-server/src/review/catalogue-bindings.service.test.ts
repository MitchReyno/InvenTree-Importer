import type { PoolClient } from 'pg'
import { validate, type ManualIssueDto } from '@invimport/contracts'
import { assert, describe, expect, test } from 'vitest'
import {
  cataloguePlan,
  draftBindings,
  DRAFTS,
  draftedPart,
  draftReference,
  lotEffect,
  partBinding,
  SMALL,
  type CatalogueRecords,
} from '#test/support/catalogue-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { id, SOURCE } from '#test/support/effects-run-plan.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { everyChange } from '#test/support/existing-part-changes.ts'
import { onCreate, type Instead } from '#test/support/fake-inventory.ts'
import {
  SUPPLIER,
  supplierBinding,
  suppliedPlan,
  suppliedSpec,
} from '#test/support/new-supplier.ts'
import { catalogueSpecDigest } from '#/execution/effects/catalogue-plan.ts'
import type { PartBinding } from '#/execution/effects/effects-plan.ts'
import {
  approvedCatalogueBindings,
  catalogueFor,
  knownCatalogueBindings,
  lotOfDraft,
  partCategoryPk,
  priorDraftIssues,
  priorSupplierIssues,
  repeatedDraftIssues,
  staffTemplateIssues,
} from './catalogue-bindings.service.ts'
import { draftIssue } from './catalogue-material.ts'
import type { ManualMaterial } from './model.ts'

useSystemClock()

const LOTS = [id(101), id(102)]

/** What of Review's material says which lots use a draft. */
type DraftUsers = Pick<ManualMaterial, 'effects' | 'partChanges'>

/** The drafts as Review reads them from the batch. */
function material(
  records: CatalogueRecords = {},
): Pick<ManualMaterial, 'catalogue' | 'companies' | 'effects' | 'partChanges'> {
  const catalogue = [...draftBindings(records).values()].map(
    ({ specDigest: _digest, prior: _prior, ...record }) => ({ record, names: [] }),
  )
  const effects = LOTS.map((lot) => lotEffect(lot, draftedPart(records).binding))
  return { catalogue, companies: [], effects, partChanges: new Map() }
}

/** The source after a run that made the small plan's category, or tried to. */
async function afterRun(instead?: Instead) {
  const { plan, keys } = cataloguePlan(SMALL.memory)
  const run = await effectsRun(plan, instead)
  await run.apply()
  const source = { targetId: plan.targetId, originalSourceKey: SOURCE }
  const args = (records: CatalogueRecords = {}) =>
    [
      run.client as unknown as PoolClient,
      source,
      material(records),
      cataloguePlan(records).plan.parts,
    ] as const
  return { ...run, keys, args }
}

/** The effect of a lot of a Part InvenTree already has. */
const existingEffect = (lotId: string) =>
  ({ lot_id: lotId, part_id: '41' }) as ManualMaterial['effects'][number]

describe('catalogue-bindings.service', () => {
  test('a draft an earlier run made is used by its PK, and the rest are new', async () => {
    const { args, keys, state } = await afterRun()
    const { createIntentId } = await state(keys.memory)

    const { catalogue: all, refused } = await knownCatalogueBindings(...args())
    assert.isEmpty(refused)
    assert.deepEqual(await approvedCatalogueBindings(...args()), all)

    assert.deepEqual(
      all.map(({ draftId, prior }) => [draftId, prior?.pk ?? null]),
      cataloguePlan().plan.catalogue!.map(({ draftId }) => [
        draftId,
        draftId === DRAFTS.memory.draftId ? '14001' : null,
      ]),
    )
    assert.deepEqual(all[0]!.prior, { runId: RUN.runId, intentId: createIntentId, pk: '14001' })
    assert.strictEqual(partCategoryPk(cataloguePlan(SMALL.memory).plan.parts[0]!, all), '14001')
  })

  test('a manufacturer drafted for an existing Part is needed without any new Part', async () => {
    const { client } = await afterRun()
    const source = { targetId: 'target', originalSourceKey: SOURCE }
    const bought = {
      role: 'manufacturer' as const,
      company: { draft_id: DRAFTS.acme.draftId },
      name: 'Acme',
      number: 'MPN-1',
    }
    const changed = { part_pk: '144', parameters: [], companies: [bought] }
    const drafted = { ...material(), partChanges: new Map([[LOTS[0]!, changed]]) }
    const read = (from: typeof drafted) =>
      knownCatalogueBindings(client as unknown as PoolClient, source, from, [])
    const { catalogue } = await read(drafted)
    assert.deepEqual(
      catalogue.map(({ draftId, prior }) => [draftId, prior]),
      [[DRAFTS.acme.draftId, null]],
    )
    assert.isEmpty((await read({ ...drafted, partChanges: new Map() })).catalogue)
  })

  test('a plan keeps only the drafts its Parts and changes still need', () => {
    const { catalogue = [], parts } = cataloguePlan().plan
    const kept = (...args: Parameters<typeof catalogueFor>) =>
      catalogueFor(...args).map(({ draftId }) => draftId)
    assert.deepEqual(
      kept(catalogue, parts),
      catalogue.map(({ draftId }) => draftId),
    )
    assert.deepEqual(kept(catalogue, [], everyChange()), [DRAFTS.acme.draftId])
    assert.isEmpty(kept(catalogue, []))
  })

  test('one whose create isn’t settled, or that was changed since, is named', async () => {
    const lost = await afterRun(onCreate('create_category', 'drop'))
    const { args } = await afterRun()
    const memory = { ...DRAFTS.memory, spec: { ...DRAFTS.memory.spec, name: 'Memories' } }
    for (const [call, code, said] of [
      [lost.args(), 'prior_record_unconfirmed', 'The new category “Memory” was used by'],
      [
        args({ drafts: { memory } }),
        'prior_record_spec_changed',
        'The new category “Memories” was changed',
      ],
    ] as const) {
      const known = await knownCatalogueBindings(...call)
      const [issue, ...others] = priorDraftIssues(material(), call[3], known)
      validate('ManualIssue', issue)
      assert.isEmpty(others)
      assert.deepInclude(issue, { code, lot_id: LOTS[0] })
      assert.strictEqual(issue!.catalogue!.draft_id, DRAFTS.memory.draftId)
      assert.include(issue!.message, said)
      await expect(approvedCatalogueBindings(...call)).rejects.toMatchObject({ message: code })
    }
  })

  test('a supplier only Parts name that can’t be used again is named on a lot that needs it', () => {
    const { parts } = suppliedPlan().plan
    const [needs] = parts
    const prior = { pk: '8101', runId: RUN.runId, intentId: id(403) }
    const made: PartBinding = { ...needs!, subjectId: id(402), prior }
    // The first lot is of a Part an earlier round made, with its supplier part.
    const effects = [lotEffect(LOTS[0]!, made), lotEffect(LOTS[1]!, needs!)]
    const binding = supplierBinding({ onlyForParts: true })
    const code = 'prior_record_spec_changed' as const
    const issues = (of: Partial<ManualMaterial>, own = binding) =>
      priorSupplierIssues(
        { effects, partChanges: new Map(), ...of },
        [made, needs!],
        [{ binding: own, code }],
      )

    const [issue, ...others] = issues({})
    validate('ManualIssue', issue)
    assert.isEmpty(others)
    assert.deepInclude(issue, { code, lot_id: LOTS[1] })
    assert.match(issue!.message, /^The new supplier “Rockby” was changed .*choose another supplier/)
    const company = { draft_id: SUPPLIER.draftId, kind: 'company' }
    const partChanges = new Map([
      [LOTS[0]!, { companies: [{ role: 'supplier', company }] }],
    ]) as unknown as ManualMaterial['partChanges']
    const changed = { effects: [existingEffect(LOTS[0]!), effects[1]!], partChanges }
    assert.strictEqual(issues(changed)[0]!.lot_id, LOTS[0], 'its existing Part needs it')
    assert.isEmpty(issues({}, supplierBinding()), 'the batch’s own')
  })

  test('a draft’s issue is on a lot whose Part is still to be made from it, if there is one', () => {
    const prior = { runId: RUN.runId, intentId: id(403), pk: '8101' }
    const { binding: made } = draftedPart({ partPrior: prior, subjectId: id(402) })
    const { binding: needs, catalogue } = draftedPart()
    // The made Part's lot comes first, and still names the category its stock checks.
    const effects = [lotEffect(LOTS[0]!, made), lotEffect(LOTS[1]!, needs)]
    const lot = (
      draft: { draftId: string },
      parts = [made, needs],
      material: DraftUsers = { effects, partChanges: new Map() },
    ) => lotOfDraft(material, parts, catalogue, draft.draftId)

    for (const draft of [DRAFTS.eprom, DRAFTS.memory, DRAFTS.gradeLink, DRAFTS.acme]) {
      assert.strictEqual(lot(draft), LOTS[1], draft.kind)
    }
    assert.strictEqual(lot(DRAFTS.memory, [made]), LOTS[0], 'only a made Part uses it')
    const company = { draft_id: DRAFTS.acme.draftId, kind: 'manufacturer' }
    const changed = {
      effects: [existingEffect(LOTS[0]!), effects[1]!],
      partChanges: new Map([[LOTS[0]!, { companies: [{ role: 'manufacturer', company }] }]]),
    } as unknown as DraftUsers
    assert.strictEqual(lot(DRAFTS.acme, [needs], changed), LOTS[0], 'its existing Part needs it')
  })

  test('a Part an earlier run made must have its category', () => {
    const [part] = cataloguePlan().plan.parts
    assert.throws(
      () => partCategoryPk(part!, [...draftBindings().values()]),
      'prior_record_unconfirmed',
    )
    const { category } = SMALL.acme.spec!
    assert.strictEqual(partCategoryPk({ spec: { ...part!.spec, category: category! } }, []), '81')
  })

  test('a new parameter a staff user must create is named, unless it has an issue already', () => {
    const { grade } = DRAFTS
    const issues = (records: CatalogueRecords, found: ManualIssueDto[]) =>
      staffTemplateIssues(
        material(records),
        [draftedPart(records).binding],
        [...draftBindings(records).values()],
        found,
      )
        .filter(({ catalogue }) => catalogue?.draft_id === grade.draftId)
        .map(({ code, lot_id }) => [code, lot_id])

    assert.deepEqual(issues({}, []), [['template_needs_staff', LOTS[0]]])
    const existing = draftIssue('catalogue_record_exists', '', grade, LOTS[0]!)
    assert.isEmpty(issues({}, [existing]))
    const made = { runId: id(901), intentId: id(902), pk: '620' }
    assert.isEmpty(issues({ priors: { grade: made } }, []), 'an earlier run made it')
  })

  test('two drafts that would be one record are named, once each', () => {
    const { grade, acme } = DRAFTS
    const prior = { runId: id(901), intentId: id(902), pk: '620' }
    const repeats = (
      records: CatalogueRecords,
      names: string[] = [],
      { made = [], changed = [] }: { made?: string[]; changed?: string[] } = {},
    ) => {
      // The first is the batch's own. Each other is there because a Part names it.
      const suppliers = [...made, ...names].map((name, index) =>
        supplierBinding({
          draftId: id(850 + index),
          spec: { ...SUPPLIER.spec, name },
          prior: index < made.length ? prior : null,
          ...(index ? { onlyForParts: true as const } : {}),
        }),
      )
      const supplied = suppliers
        .slice(1)
        .map(({ draftId }, index) => partBinding(suppliedSpec(draftId), null, id(860 + index)))
      const catalogue = [...draftBindings(records).values()]
      /** Those of a name in `changed`, each changed since an earlier run made it. */
      const refusedOf = <Draft extends { spec: object }>(drafts: Draft[]) =>
        drafts
          .filter(({ spec }) => 'name' in spec && changed.includes(String(spec.name)))
          .map((binding) => ({ binding, code: 'prior_record_spec_changed' as const }))
      const { effects, partChanges } = material(records)
      const more = supplied.map((part, index) => lotEffect(id(870 + index), part))
      return repeatedDraftIssues(
        { effects: [...effects, ...more], partChanges },
        [draftedPart(records).binding, ...supplied],
        { catalogue, refused: refusedOf(catalogue) },
        { companies: suppliers, refused: refusedOf(suppliers) },
      )
    }
    const issues = (...args: Parameters<typeof repeats>) =>
      repeats(...args).map((issue) => [issue.code, issue.catalogue?.draft_id, issue.lot_id])

    assert.isEmpty(issues({}))
    const twin = { ...grade, spec: { ...grade.spec, name: 'PULL-UP' } }
    const repeated = (draftId: string) => [['catalogue_draft_repeated', draftId, LOTS[0]]]
    assert.deepEqual(issues({ drafts: { grade: twin } }), repeated(grade.draftId))
    assert.deepEqual(issues({}, ['Acme']), repeated(acme.draftId))
    assert.include(repeats({}, ['Acme'])[0]!.message, 'Create it there as both')
    assert.include(repeats({ drafts: { grade: twin } })[0]!.message, 'Use one draft for both')
    // InvenTree keeps one company of a name, so two new suppliers of it can't both be made.
    const twice = issues({ drafts: { acme: { ...acme, spec: { name: 'Zeta' } } } }, ['A', 'B', 'A'])
    assert.deepEqual(twice, [['supplier_draft_repeated', undefined, null]])
    // InvenTree may have renamed one an earlier run made, so its own records tell of a clash.
    assert.isEmpty(issues({}, [], { made: ['Acme'] }))
    assert.isEmpty(issues({}, ['Rockby'], { made: ['Rockby'] }))
    // One changed since has its own refusal, whichever of the two it is.
    assert.deepEqual(issues({}, ['Acme\u200e']), repeated(acme.draftId))
    assert.isEmpty(issues({}, ['Acme\u200e'], { changed: ['Acme'] }))
    assert.isEmpty(issues({}, ['Acme\u200e'], { changed: ['Acme\u200e'] }))
  })

  test('a category drafted beside one inside a made parent is that one again', () => {
    // `Memory` was made, so a category drafted in it by its PK is the same place as inside it.
    const memory = { runId: id(901), intentId: id(902), pk: '610' }
    const spec = { name: 'EPROM', parent: { pk: '610' } }
    const beside = { draftId: id(809), kind: 'category', spec } as const
    const { binding: inside } = draftedPart()
    const other = partBinding(
      { ...inside.spec, ...SMALL.memory.spec, category: draftReference(beside) },
      null,
      id(402),
    )
    const issues = repeatedDraftIssues(
      {
        effects: [lotEffect(LOTS[0]!, inside), lotEffect(LOTS[1]!, other)],
        partChanges: new Map(),
      },
      [inside, other],
      {
        catalogue: [
          ...draftBindings({ priors: { memory } }).values(),
          { ...beside, specDigest: catalogueSpecDigest(spec), prior: null },
        ],
        refused: [],
      },
      { companies: [], refused: [] },
    )
    assert.deepEqual(
      issues.map(({ code, catalogue, lot_id }) => [code, catalogue?.draft_id, lot_id]),
      [['catalogue_draft_repeated', beside.draftId, LOTS[1]]],
    )
  })
})
