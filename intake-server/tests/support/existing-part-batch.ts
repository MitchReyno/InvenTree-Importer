import { randomUUID } from 'node:crypto'
import { assert, type TestContext } from 'vitest'
import type { CompanyPartChoiceDto, ManualPreviewDto } from '@invimport/contracts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { decodeEffectsPlan } from '#/execution/effects/effects-plan.ts'
import { applyInProcess, type InProcessApply } from './in-process-apply.ts'
import { confirmImages, crops } from './stage-images.ts'
import {
  answer,
  decided,
  matchOf,
  observe,
  prepare,
  prepared,
  res0144,
  settle,
  snapshot,
  stageFixture,
  type StageFixture,
} from './stage-preparation.ts'

/** Part 144 as InvenTree holds it: an image, two values, and room for two makers and a supplier. */
export const PART_144 = {
  tolerance: { pk: 3001, template: 211, data: '5%' },
  grade: { pk: 3002, template: 212, data: 'Commercial' },
  /** A key parameter of its category it has no value for. */
  power: 213,
  maker: { pk: 7001, name: 'Yageo' },
  supplier: { pk: 7002, name: 'Mouser' },
} as const

interface Options {
  /** The lots' decision for Part 144. */
  option?: 'add_stock_1' | 'fill_gaps_1'
  version?: 'fourth' | 'fifth'
  reader?: (reader: MatchReader) => MatchReader
}

async function seedPart(fixture: StageFixture) {
  const { tolerance, grade, power, maker, supplier } = PART_144
  await fixture.fake.seedCatalogue({
    templates: [
      { pk: tolerance.template, name: 'Tolerance' },
      { pk: grade.template, name: 'Grade', choices: 'Commercial,Military' },
      { pk: power, name: 'Power' },
    ],
    companies: [
      { ...maker, is_manufacturer: true, is_supplier: false },
      { ...supplier, is_manufacturer: false, is_supplier: true },
    ],
  })
}

/** Two lots of a `/7` batch, both decided as stock for Part 144, each with its stock photo. */
export async function existingPartBatch(
  t: TestContext,
  { option = 'add_stock_1', version = 'fifth', reader }: Options = {},
) {
  const { tolerance, grade, power } = PART_144
  const fixture = await stageFixture(
    t,
    {
      ...res0144('/media/part_images/r.png'),
      parameters: [tolerance, grade].map((row) => ({ ...row, model_type: 'part', model_id: 144 })),
      ...(option === 'fill_gaps_1'
        ? { categoryParameters: [{ pk: 311, category: 90, template: power }] }
        : {}),
    },
    version,
    reader,
  )
  if (version === 'fifth') {
    await seedPart(fixture)
  }
  const { capture, batchId, lots } = await decided(fixture, option)
  for (const lotId of lots) {
    await confirmImages(fixture, batchId, lotId, null, await crops(fixture, batchId, lotId, 1))
  }
  const [a, b] = lots as [string, string]

  /** Someone sets one of the Part's values in InvenTree. */
  const setValue = ({ pk }: { pk: number }, data: string) =>
    fixture.db.pool.query('UPDATE fake_match_parameter SET data = $2 WHERE pk = $1', [pk, data])

  /** Edits the batch at its current revision, and gives the answer. */
  const edit = async (change: object) =>
    fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: (await snapshot(fixture, batchId)).revision,
      change,
    })
  const accepted = async (change: object) => {
    const { status, value } = await edit(change)
    assert.strictEqual(status, 200, JSON.stringify(value))
  }
  const refused = async (change: object) => {
    const { status, value } = await edit(change)
    assert.isAtLeast(status, 400, JSON.stringify(value))
    return (value as { code: string }).code
  }
  const valueChange = (
    held: { pk: number; template: number; data: string },
    value: string | null,
    fields: object = {},
  ) => ({
    kind: 'confirm_fill',
    lot_id: a,
    part_pk: '144',
    template_pk: String(held.template),
    value,
    source: { kind: 'operator' },
    base: null,
    expected: { row_pk: String(held.pk), data: held.data },
    ...fields,
  })
  const companyPart = (
    role: 'manufacturer' | 'supplier',
    choice: CompanyPartChoiceDto | null,
    fields: object = {},
  ) => ({
    kind: 'confirm_company_part',
    lot_id: a,
    part_pk: '144',
    role,
    choice,
    base: null,
    ...fields,
  })
  const company = async ({ pk }: { pk: number }) =>
    observe(fixture, batchId, 'company', String(pk)) as Promise<CompanyPartChoiceDto['company']>

  const plan = async (preview: ManualPreviewDto) => {
    const { rows } = await fixture.db.pool.query(
      'SELECT plan_bytes, plan_digest FROM manual_preparation WHERE id = $1',
      [preview.id],
    )
    return decodeEffectsPlan(rows[0].plan_bytes, rows[0].plan_digest)
  }
  const approve = (preview: ManualPreviewDto) =>
    fixture.http(
      `/preparations/${preview.id}/approvals`,
      {
        preparation_id: preview.id,
        expected_plan_sha256: preview.plan_sha256,
        expected_review_fingerprint: preview.review_fingerprint,
        selected_lot_ids: preview.selected_lot_ids,
        expected_target_revision: preview.target_revision,
      },
      randomUUID(),
    )
  const apply = async (preview: ManualPreviewDto, options?: InProcessApply) => {
    const { status, value } = await approve(preview)
    assert.strictEqual(status, 200, JSON.stringify(value))
    const runId = value.run_id as string
    return { runId, result: await applyInProcess(fixture, runId, options) }
  }
  const issues = async (selected = [a]) => {
    const result = await prepare(fixture, batchId, selected)
    return result.status === 'blocked' ? result.issues : assert.fail('expected a blocked plan')
  }
  const codes = async (selected?: string[]) =>
    (await issues(selected)).map((item) => item.code).sort()
  return {
    fixture,
    fake: fixture.fake,
    capture,
    batchId,
    a,
    b,
    setValue,
    edit,
    accepted,
    refused,
    valueChange,
    companyPart,
    company,
    plan,
    approve,
    apply,
    issues,
    codes,
    prepared: (selected = [a]) => prepared(fixture, batchId, selected),
    /** Decides a lot again after its Match question was asked again. */
    decide: async (lotId: string) => {
      await settle(fixture)
      const open = (await matchOf(fixture, batchId)).questions.some(
        (item) => item.lot_id === lotId && item.state === 'open',
      )
      if (open) {
        await answer(fixture, batchId, lotId, option)
      }
    },
  }
}
