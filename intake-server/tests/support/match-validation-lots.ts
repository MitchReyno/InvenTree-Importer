import { assert, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type { CaptureObservationDto } from '@invimport/contracts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import type { MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { manualFixture } from './manual.ts'

export type Fixture = Awaited<ReturnType<typeof manualFixture>>

export const MPN = 'RC0603FR-0710KL'

export const MAKER = '61'

/** RES-0144 under the lot's MPN and maker; its category isn't one a draft uses. */
export const RES_0144: MatchFakeRecords = {
  categories: [{ pk: 90, name: 'Passives' }],
  parts: [{ pk: 144, name: '10k resistor 0603', ipn: 'RES-0144', category: 90, image: '/m/r.png' }],
  manufacturerParts: [
    { pk: 501, part: 144, mpn: MPN, manufacturer: 61, manufacturer_name: 'Company 61' },
  ],
  categoryParameters: [{ pk: 311, category: 90, template: 201 }],
}

export function processing(fixture: Fixture) {
  return fixture.config as unknown as ProcessingConfig
}

/** A `/7` manual fixture whose fake also serves Match's reads, holding the records given. */
export async function matchFixture(
  t: TestContext,
  records: MatchFakeRecords = {},
  wrapMatchReader?: (reader: MatchReader) => MatchReader,
) {
  const fixture = await manualFixture({ effects: true, match: true, wrapMatchReader })
  testCleanup(t).after(() => fixture.dispose())
  await fixture.fake.seedMatch(records)
  return fixture
}

export async function observe<M extends 'category' | 'company' | 'part'>(
  fixture: Fixture,
  batchId: string,
  model: M,
  pk: string,
) {
  const response = await fixture.http(`/batches/${batchId}/observations`, { model, pk })
  assert.strictEqual(response.status, 201, JSON.stringify(response.value))
  const observed = response.value as CaptureObservationDto
  return {
    observation_id: observed.id,
    target_context_id: observed.target_context_id,
    model,
    pk: observed.pk,
  }
}

/**
 * The fixture's two operator lots, each on a draft Part the operator confirms with an MPN and
 * maker (or only a name when the MPN is null). Lots given the same MPN share one draft.
 */
export async function draftLots(fixture: Fixture, mpns: { a: string | null; b: string | null }) {
  const capture = await fixture.seedCapture()
  const batchId = capture.batch.id
  const category = await observe(fixture, batchId, 'category', '81')
  const company = await observe(fixture, batchId, 'company', MAKER)
  const spec = (mpn: string | null, name: string) => ({
    mode: 'create' as const,
    spec: {
      name,
      category,
      parameters: [],
      manufacturer: mpn ? { company, mpn } : null,
      supplier: null,
      tags: [],
    },
  })
  await capture.edit({
    kind: 'part',
    id: capture.partId,
    choice: spec(mpns.a, mpns.a ?? 'Mystery'),
  })
  if (mpns.b !== mpns.a) {
    await capture.edit({ kind: 'add_part', label: 'Second draft' })
    const second = capture.batch.parts.find((part) => part.label === 'Second draft')!
    await capture.edit({ kind: 'part', id: second.id, choice: spec(mpns.b, mpns.b ?? 'Unknown') })
    await capture.edit({ kind: 'lot', id: capture.b.id, part_subject_id: second.id })
  }
  return capture
}

/** A search request for a lot of the batch with the keys given, as a settled one would hold. */
export function requestFor(batchId: string, lotId: string, keys: unknown[]) {
  return {
    schema_version: 'bench-intake-match-request/1' as const,
    batch_id: batchId,
    lot_id: lotId,
    generation: '1',
    identity: { kind: 'operator' as const, revision: '1' },
    keys: keys as never,
    reason: 'operator' as const,
  }
}
