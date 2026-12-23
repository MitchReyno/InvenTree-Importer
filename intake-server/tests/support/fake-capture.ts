import type { CaptureEditDto, CapturePartSpecDto, CaptureSnapshotDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { STOCK_PLAN } from './fake-executor.ts'
import { chosen, fakeManualBatch, LOTS, observation } from './fake-manual-batch.ts'
import { BATCH } from './fake-manual-run.ts'
import { captureService, type CaptureHooks } from '#/capture/capture.service.ts'

export const [FIRST, SECOND] = LOTS as [string, string]
export const CATEGORY = testId('8', 20)
export const PLACE = chosen(testId('8', 3), 'location', '43')
export const SHELF = { ...PLACE, value: { ...PLACE.value, model: 'location' as const } }
export const COMPANY = testId('8', 21)
export const OTHER_PART = testId('8', 22)
export const set = (value: string) => ({ mode: 'set' as const, value })

export type Change = CaptureEditDto['change']

export function reference<M extends 'category' | 'company'>(
  observation_id: string,
  model: M,
  pk: string,
) {
  return { observation_id, target_context_id: STOCK_PLAN.contextId, model, pk }
}
export const SPEC: CapturePartSpecDto = {
  name: '10k resistor',
  category: reference(CATEGORY, 'category', '5'),
  parameters: [],
  manufacturer: { company: reference(COMPANY, 'company', '6'), mpn: 'R-10K' },
  supplier: null,
  tags: [],
}

export function capture(hooks?: CaptureHooks) {
  const world = fakeManualBatch()
  world.tables.capture_observation!.push(
    observation(CATEGORY, 'category', '5', 'Resistors', { kind: 'category' }),
    observation(COMPANY, 'company', '6', 'Maker', {
      kind: 'company',
      manufacturer: true,
      supplier: true,
    }),
    observation(OTHER_PART, 'part', '30', 'Capacitor'),
  )
  const service = captureService(world.pool, world.config, hooks)
  const revision = () => String(world.tables.capture_batch![0]!.revision)
  const edit = (change: Change, key = `edit ${revision()}`, extra: object = {}) =>
    service.edit(BATCH, key, {
      expected_revision: revision(),
      change,
      ...extra,
    }) as Promise<CaptureSnapshotDto>
  const refusal = async (change: Change) => {
    try {
      await edit(change, `refused ${JSON.stringify(change)}`)
      return 'accepted'
    } catch (error) {
      return (error as { code?: string }).code
    }
  }
  return { ...world, edit, refusal, revision, service }
}
export const lotOf = (snapshot: CaptureSnapshotDto, id: string) =>
  snapshot.lots.find((lot) => lot.id === id)!
