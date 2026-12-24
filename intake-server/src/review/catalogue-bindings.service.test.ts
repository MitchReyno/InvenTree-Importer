import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import {
  cataloguePlan,
  draftBindings,
  DRAFTS,
  SMALL,
  type CatalogueRecords,
} from '#test/support/catalogue-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { id, SOURCE } from '#test/support/effects-run-plan.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { onCreate, type Instead } from '#test/support/fake-inventory.ts'
import {
  knownCatalogueBindings,
  lotOfDraft,
  partCategoryPk,
  repeatedDraftIssues,
} from './catalogue-bindings.service.ts'
import type { ManualMaterial } from './model.ts'

useSystemClock()

const LOTS = [id(101), id(102)]

/** The drafts as Review reads them from the batch. */
function material(records: CatalogueRecords = {}): Pick<ManualMaterial, 'catalogue' | 'companies'> {
  const catalogue = [...draftBindings(records).values()].map(
    ({ specDigest: _digest, prior: _prior, ...record }) => ({ record, lotIds: LOTS, names: [] }),
  )
  return { catalogue, companies: [] }
}

/** The source after a run that made the small plan's category, or tried to. */
async function afterRun(instead?: Instead) {
  const { plan, keys } = cataloguePlan(SMALL.memory)
  const run = await effectsRun(plan, instead)
  await run.apply()
  const source = { targetId: plan.targetId, originalSourceKey: SOURCE }
  const bindings = (records: CatalogueRecords = {}) =>
    knownCatalogueBindings(
      run.client as unknown as PoolClient,
      source,
      material(records),
      cataloguePlan(records).plan.parts,
    )
  return { ...run, keys, bindings }
}

describe('catalogue-bindings.service', () => {
  test('a draft an earlier run made is used by its PK, and the rest are new', async () => {
    const { bindings, keys, state } = await afterRun()
    const { createIntentId } = await state(keys.memory)

    const all = await bindings()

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

  test('one whose create isn’t settled, or that was changed since, stops the preparation', async () => {
    const lost = await afterRun(onCreate('create_category', 'drop'))
    await expect(lost.bindings()).rejects.toMatchObject({ message: 'prior_record_unconfirmed' })

    const { bindings } = await afterRun()
    const memory = { ...DRAFTS.memory, spec: { ...DRAFTS.memory.spec, name: 'Memories' } }
    await expect(bindings({ drafts: { memory } })).rejects.toMatchObject({
      message: 'prior_record_spec_changed',
    })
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

  test('two drafts that would be one record are named, once each', () => {
    const { grade, acme, eprom } = DRAFTS
    const issues = (records: CatalogueRecords, companies: string[] = []) =>
      repeatedDraftIssues(
        {
          ...material(records),
          companies: companies.map((name) => ({ spec: { name } })) as ManualMaterial['companies'],
        },
        [...draftBindings(records).values()],
      ).map((issue) => [issue.code, issue.catalogue?.draft_id, issue.lot_id])

    assert.isEmpty(issues({}))
    const twin = { ...grade, spec: { ...grade.spec, name: 'PULL-UP' } }
    const repeated = (draftId: string) => [['catalogue_draft_repeated', draftId, LOTS[0]]]
    assert.deepEqual(issues({ drafts: { grade: twin } }), repeated(grade.draftId))
    assert.deepEqual(issues({}, ['Acme']), repeated(acme.draftId))
    // `Memory` was made, so a category drafted beside it by its PK is the same place as inside it.
    const memory = { runId: id(901), intentId: id(902), pk: '610' }
    const beside = {
      ...DRAFTS.gradeLink,
      kind: 'category',
      spec: { name: 'EPROM', parent: { pk: '610' } },
    } as const
    assert.deepEqual(
      issues({ priors: { memory }, drafts: { gradeLink: beside } }),
      repeated(beside.draftId),
    )
    assert.strictEqual(lotOfDraft(material(), eprom.draftId), LOTS[0])
  })
})
