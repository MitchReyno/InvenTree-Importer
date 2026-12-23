import { testId } from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import type { ManualPreparationResultDto, ManualScopeDto } from '@invimport/contracts'
import type { CaptureRead } from '#/capture/routes.ts'
import { approvePreparation, type ApprovalInput } from '#/review/approve-preparation.service.ts'
import { markReviewed } from '#/review/mark-reviewed.service.ts'
import { prepareSelection } from '#/review/prepare-selection.service.ts'
import { RUN, STOCK_PLAN, type FakeExecutor } from './fake-executor.ts'
import { BATCH, fakeManualRun, LOT, PART } from './fake-manual-run.ts'
import type { Row, Tables } from './fake-tables.ts'

export const LOTS = STOCK_PLAN.operations.map((line) => line.operationKey)
const [PART_READ, LOCATION_READ] = [testId('8', 2), testId('8', 3)]
const AT = new Date('2026-01-01T00:00:00.000Z')

const observation = (id: string, model: string, pk: string, label: string): Row => ({
  id,
  batch_id: BATCH,
  target_id: STOCK_PLAN.targetId,
  target_context_id: STOCK_PLAN.contextId,
  model,
  pk,
  label,
  observed_at: AT,
  mapping: null,
})

/** A setting the operator chose, as a capture edit keeps it. */
export function selection(
  n: number,
  subject: string,
  field: string,
  value: { mode: string; value?: unknown },
  version = '1',
): Row {
  return {
    id: testId('8', 100 + n),
    batch_id: BATCH,
    subject_id: subject,
    field,
    version,
    value,
    observation_id:
      (value.value as { observation_id?: string } | undefined)?.observation_id ?? null,
    actor_id: RUN.actorId,
    created_at: AT,
  }
}
/** A record chosen from the read `observation_id`. */
export const chosen = (observation_id: string, model: 'part' | 'location', pk: string) => ({
  mode: 'set' as const,
  value: { observation_id, target_context_id: STOCK_PLAN.contextId, model, pk },
})

const lot = (id: string, contributionKey: string): Row => ({
  ...LOT,
  batch_id: BATCH,
  id,
  source_id: STOCK_PLAN.sourceId,
  contribution_key: contributionKey,
  part_subject_id: PART,
})

const subject = (id: string, kind: string, label: string): Row => ({
  batch_id: BATCH,
  id,
  kind,
  label,
  revision: '1',
  agent_session_id: null,
})

/** The operator's two lots of one existing Part, at an existing location. */
function captureTables(): Tables {
  return {
    capture_subject: [
      subject(PART, 'part', 'Resistor'),
      ...LOTS.map((id, index) => subject(id, 'lot', `Lot ${index + 1}`)),
    ],
    capture_part: [{ batch_id: BATCH, id: PART, kind: 'part' }],
    capture_lot: STOCK_PLAN.operations.map((line) => lot(line.operationKey, line.contributionKey)),
    // Without a photo, what supports each lot is what the operator noted about it.
    capture_note: LOTS.map((id, index) => ({
      id: testId('8', 200 + index),
      batch_id: BATCH,
      subject_id: id,
      text: 'Counted by hand.',
      actor_id: RUN.actorId,
      created_at: AT,
    })),
    capture_observation: [
      observation(PART_READ, 'part', '29', 'Resistor'),
      observation(LOCATION_READ, 'location', '43', 'Shelf'),
    ],
    capture_selection: [
      selection(1, PART, 'choice', chosen(PART_READ, 'part', '29')),
      ...LOTS.flatMap((id, index) => [
        selection(2 + 2 * index, id, 'quantity', { mode: 'set', value: '10' }),
        selection(3 + 2 * index, id, 'location', chosen(LOCATION_READ, 'location', '43')),
      ]),
    ],
  }
}

/** The operator's target reads, naming each record as `labels` gives it. */
export const targetReads =
  (labels: Record<string, string> = {}): CaptureRead =>
  async ({ model, pk }) => ({
    model,
    pk,
    label: { part: 'Resistor', location: 'Shelf', ...labels }[model as string]!,
  })

/**
 * A batch ready to review, and the commands that take it to an approved run. What each command
 * leaves is what the next one reads.
 */
export function fakeManualBatch({ plan, routes = [] }: Pick<FakeExecutor, 'plan' | 'routes'> = {}) {
  // The store has no rollback, so a savepoint's is kept here.
  let saved: Tables = {}
  const copy = (tables: Tables) =>
    Object.fromEntries(
      Object.entries(tables).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]),
    )
  const savepoints: Route[] = [
    {
      match: /^SAVEPOINT /,
      reply: () => {
        saved = copy(run.tables)
        return []
      },
    },
    {
      match: /^ROLLBACK TO SAVEPOINT /,
      reply: () => {
        Object.assign(run.tables, copy(saved))
        return []
      },
    },
  ]
  const run = fakeManualRun({
    plan,
    approved: false,
    activeRun: null,
    tables: captureTables(),
    routes: [...routes, ...savepoints],
  })
  const { config, pool, tables } = run
  for (const name of Object.keys(tables).filter((table) => table.startsWith('manual_'))) {
    tables[name] = []
  }
  const scope: ManualScopeDto = { expected_batch_revision: '1', selected_lot_ids: [...LOTS] }
  const review = (key = 'review', input = scope) => markReviewed(pool, config, BATCH, key, input)
  const prepare = (
    read: CaptureRead | undefined = targetReads(),
    key = 'prepare',
    input = scope,
  ): Promise<ManualPreparationResultDto> =>
    prepareSelection(pool, config, read, BATCH, key, input, undefined)
  /** The operator counts the lot again: the capture edit's selection and its new revisions. */
  const recount = (lotId: string, quantity: string) => {
    const [batch] = tables.capture_batch!
    const edited = tables.capture_subject!.find((row) => row.id === lotId)!
    batch!.revision = String(Number(batch!.revision) + 1)
    edited.revision = String(Number(edited.revision) + 1)
    tables.capture_selection!.push(
      selection(
        50 + Number(batch!.revision),
        lotId,
        'quantity',
        { mode: 'set', value: quantity },
        batch!.revision as string,
      ),
    )
  }
  /** Reviewed and prepared, with the approval of exactly what was shown. */
  const prepared = async (input = scope) => {
    await review(`review ${input.selected_lot_ids.length}`, input)
    const result = await prepare(targetReads(), `prepare ${input.selected_lot_ids.length}`, input)
    if (result.status !== 'prepared') {
      throw new Error(`not prepared: ${JSON.stringify(result.issues)}`)
    }
    const { preparation } = result
    const approval: ApprovalInput = {
      preparation_id: preparation.id,
      expected_plan_sha256: preparation.plan_sha256,
      expected_review_fingerprint: preparation.review_fingerprint,
      selected_lot_ids: preparation.selected_lot_ids,
      expected_target_revision: preparation.target_revision,
    }
    const approve = (key = 'approve', change: Partial<ApprovalInput> = {}) =>
      approvePreparation(pool, config, key, { ...approval, ...change })
    return { preparation, approve }
  }
  return { ...run, scope, review, prepare, prepared, recount }
}
