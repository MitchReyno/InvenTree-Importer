import type { ExistingPartChange } from '#/execution/effects/existing-part-changes.ts'
import { DRAFTS } from './catalogue-plan.ts'
import { EXISTING_PART } from './effects-run-plan.ts'
import {
  changesCatalogue,
  manufacturerPartAddition,
  parameterChange,
  suppliedBy,
} from './existing-part-changes.ts'
import { fifthEffectsFixture, type FourthEffects } from './fourth-effects.ts'
import { assertModelled } from './part-effects.ts'

/** The parameters and companies of the fixture's existing Part, by what tests call them. */
export const HELD = {
  value: { pk: 5501, template: 11, data: '10 kΩ' },
  grade: { pk: 5502, template: 12, data: 'Commercial' },
  maker: 71,
  otherMaker: 73,
  supplier: 72,
} as const

/** A `/5` fixture whose InvenTree has Part 144 with two parameters, two makers and a supplier. */
export async function existingPartFixture() {
  const f = await fifthEffectsFixture()
  await f.fixture.fake.seedCatalogue({
    templates: [
      { pk: HELD.value.template, name: 'Resistance' },
      { pk: HELD.grade.template, name: 'Grade', choices: 'Commercial,Military' },
    ],
    companies: [
      { pk: HELD.maker, name: 'Intel', is_manufacturer: true, is_supplier: false },
      { pk: HELD.otherMaker, name: 'SEEQ', is_manufacturer: true, is_supplier: false },
      { pk: HELD.supplier, name: 'DigiKey', is_manufacturer: false, is_supplier: true },
    ],
  })
  await seedParameters(f)
  return f
}

function seedParameters(f: FourthEffects) {
  return f.fixture.fake.seedMatch({
    parameters: [HELD.value, HELD.grade].map((row) => ({
      ...row,
      model_type: 'part',
      model_id: Number(EXISTING_PART),
    })),
  })
}

export const changeOf = (
  held: { pk: number; template: number; data: string },
  value: string,
): ExistingPartChange =>
  parameterChange({
    template: String(held.template),
    value,
    expected: { row: String(held.pk), data: held.data },
  })

/** Two new values, a manufacturer part of a maker the batch drafts, and the supplier part of it. */
export function runChanges(): ExistingPartChange[] {
  const maker = manufacturerPartAddition({ company: { draftId: DRAFTS.acme.draftId } })
  return [
    changeOf(HELD.value, '4.7 kΩ'),
    changeOf(HELD.grade, 'Military'),
    maker,
    suppliedBy(maker, { supplier: String(HELD.supplier) }),
  ]
}

/** Reserves a run of `changes`, with the stock line on the Part they change. */
export function reserveChanges(f: FourthEffects, changes: ExistingPartChange[] = runChanges()) {
  return f.reserve({ existingPartChanges: changes, catalogue: changesCatalogue(changes) })
}

/** What the Part holds now, read as the app reads it. */
export async function partHolds(f: FourthEffects) {
  const { pool } = f.fixture.db
  const rows = async (table: string, column: string, company: string) =>
    (
      await pool.query(
        `SELECT ${column} AS number, ${company} AS company FROM ${table} WHERE part = $1 ORDER BY pk`,
        [EXISTING_PART],
      )
    ).rows as { number: string; company: string }[]
  const parameters = await pool.query(
    "SELECT pk, data FROM fake_match_parameter WHERE model_type = 'part' AND model_id = $1",
    [EXISTING_PART],
  )
  return {
    parameters: Object.fromEntries(
      parameters.rows.map((row) => [String(row.pk), row.data as string]),
    ),
    manufacturerParts: await rows('fake_listed_manufacturer_part', 'mpn', 'manufacturer_name'),
    supplierParts: await rows('fake_listed_supplier_part', 'sku', 'supplier_name'),
  }
}

/** Every write sent, by path; each request the fake was asked must be one it models. */
export async function writesSent(f: FourthEffects, runId: string) {
  await assertModelled(f, runId)
  return (await f.requests())
    .filter(({ method }) => method !== 'GET')
    .map(({ method, path }) => `${method} ${path}`)
}
