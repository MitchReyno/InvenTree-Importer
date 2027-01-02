import type {
  CaptureEditDto,
  CaptureObservationDto,
  CaptureSettingsIntentDto,
  CaptureSnapshotDto,
  ApprovalDto,
  ManualAcceptedDto,
  ManualIssueDto,
  ManualPreparationResultDto,
  ManualPreviewDto,
  ManualRecoveryCommandDto,
  ManualRunCommandDto,
  ManualRunDto,
} from '@invimport/contracts'
import { emptySettingsIntent, savedBatchSettings, settingsEdit } from '@invimport/contracts'
import { atRevision, type AppApi } from './app-api.ts'
import { until } from './wait.ts'

export type Observable = CaptureObservationDto['model']

/** A reference to a record of InvenTree's, by what Capture last read of it. */
export interface ObservedRecord<Model extends Observable> {
  observation_id: string
  target_context_id: string
  model: Model
  pk: string
}

/** One batch of the qualification's own, edited through the app's API. */
export interface QualificationBatch {
  id: string
  partId: string
  lotIds: string[]
  edit(change: object): Promise<void>
  /** Saves the batch's settings, keeping its title and place. */
  settings(intent: CaptureSettingsIntentDto, orderNote?: string): Promise<void>
  /** A record of InvenTree's, as Capture's pickers hand it to an edit. */
  observe<Model extends Observable>(model: Model, pk: string): Promise<ObservedRecord<Model>>
}

/** A batch with one Part and `lots` counted lots of it, all at the location. */
export async function openBatch(
  app: AppApi,
  { title, location, lots = 1 }: { title: string; location: string; lots?: number },
): Promise<QualificationBatch> {
  let batch = await app.send<CaptureSnapshotDto>('/batches', { title, note: 'Qualification' })
  // Before any photo is added: a session would edit the batch, and may ask a real provider.
  await app.send(`/batches/${batch.id}/agents/pause`, { paused: true }, 'PUT')

  const edit = async (change: object) => {
    const { id } = batch
    batch = await atRevision(
      () => app.get<CaptureSnapshotDto>(`/batches/${id}`),
      (revision) =>
        app.send<CaptureSnapshotDto>(`/batches/${id}/edits`, {
          expected_revision: revision,
          change: change as CaptureEditDto['change'],
        }),
    )
  }

  const observe = async <Model extends Observable>(model: Model, pk: string) => {
    const seen = await app.send<CaptureObservationDto>(`/batches/${batch.id}/observations`, {
      model,
      pk,
    })
    return {
      observation_id: seen.id,
      target_context_id: seen.target_context_id,
      model,
      pk: seen.pk,
    }
  }

  await edit({ kind: 'add_part', label: 'Part' })
  const partId = batch.parts[0]!.id
  const place = await observe('location', location)

  const settings = async (intent: CaptureSettingsIntentDto, orderNote: string | null = null) => {
    const saved = savedBatchSettings(batch)
    const change = settingsEdit(saved, {
      settings: {
        ...saved.settings,
        default_location: { mode: 'set', value: place },
        supplier: intent.supplier,
        order_number: intent.order.reference,
        purchase_date: intent.order.purchase_date,
        shared_tags: intent.shared_tags.manual,
        auto_tags: intent.shared_tags.auto,
        purchase_order: intent.purchase_order ?? null,
        order_note: orderNote,
      },
      drafts: saved.drafts,
    })
    if (change) {
      await edit(change)
    }
  }

  await settings(emptySettingsIntent())
  // In the order they were added, which the batch doesn't list them in.
  const lotIds: string[] = []
  for (let lot = 1; lot <= lots; lot += 1) {
    const label = `Packet ${lot}`
    await edit({ kind: 'add_lot', label, note: `${lot} counted.`, part_subject_id: partId })
    const { id } = batch.lots.find((each) => each.label === label)!
    await edit({ kind: 'lot', id, quantity: { mode: 'set', value: String(lot) } })
    lotIds.push(id)
  }
  return { id: batch.id, partId, lotIds, edit, settings, observe }
}

/** Which of a batch's lots a round adds, and whether it finishes the batch's order. */
export interface RoundScope {
  lotIds?: string[]
  finishesOrder?: boolean
}

/**
 * Reviews and prepares the batch's lots until `wanted`: Match and the photo decoder work on their
 * own time, and preparation is blocked while they do.
 */
async function prepare(
  app: AppApi,
  batch: QualificationBatch,
  what: string,
  wanted: (result: ManualPreparationResultDto) => boolean,
  { lotIds = batch.lotIds, finishesOrder }: RoundScope = {},
) {
  return until(
    what,
    () =>
      atRevision(
        () => app.get<CaptureSnapshotDto>(`/batches/${batch.id}`),
        async (revision) => {
          const scope = { expected_batch_revision: revision, selected_lot_ids: lotIds }
          await app.send(`/batches/${batch.id}/reviews`, scope)
          return app.send<ManualPreparationResultDto>(`/batches/${batch.id}/preparations`, {
            ...scope,
            ...(finishesOrder === undefined ? {} : { finishes_order: finishesOrder }),
          })
        },
      ),
    wanted,
    { everyMs: 2000 },
  )
}

/** What stops the batch once `code` does. */
export async function blockedBy(app: AppApi, batch: QualificationBatch, code: string) {
  const result = await prepare(
    app,
    batch,
    `${code} blocking the lots`,
    (each) => each.status === 'blocked' && each.issues.some((issue) => issue.code === code),
  )
  return (result as { issues: ManualIssueDto[] }).issues.map((issue) => issue.code)
}

/** What the operator sees before approving a round of the batch. */
export async function prepared(
  app: AppApi,
  batch: QualificationBatch,
  scope?: RoundScope,
): Promise<ManualPreviewDto> {
  const result = await prepare(
    app,
    batch,
    'the lots being ready to approve',
    (each) => each.status === 'prepared',
    scope,
  )
  return (result as { preparation: ManualPreviewDto }).preparation
}

/** Approves what was shown, and resolves with the run, not yet started. */
export async function approvePrepared(app: AppApi, preparation: ManualPreviewDto) {
  const approval: ApprovalDto = {
    preparation_id: preparation.id,
    expected_plan_sha256: preparation.plan_sha256,
    expected_review_fingerprint: preparation.review_fingerprint,
    selected_lot_ids: preparation.selected_lot_ids,
    expected_target_revision: preparation.target_revision,
  }
  const { run_id } = await app.send<ManualAcceptedDto>(
    `/preparations/${preparation.id}/approvals`,
    approval,
  )
  return run_id
}

/** Prepares and approves the batch's lots, and resolves with the run, not yet started. */
export const approve = async (app: AppApi, batch: QualificationBatch) =>
  approvePrepared(app, await prepared(app, batch))

export const readRun = (app: AppApi, runId: string) => app.get<ManualRunDto>(`/runs/${runId}`)

/** Sends one of the run's commands at the revision it has now. */
export async function command(app: AppApi, runId: string, action: 'start' | 'attach-record-files') {
  const { revision } = await readRun(app, runId)
  const at: ManualRunCommandDto = { expected_run_revision: revision }
  await app.send(`/runs/${runId}/${action}`, at)
}

type Recovery = ManualRecoveryCommandDto extends infer Each
  ? Each extends unknown
    ? Omit<Each, 'expected_run_revision'>
    : never
  : never

/** Sends one of the operator's recoveries at the revision it is given. */
const recover = (app: AppApi, runId: string, recovery: Recovery) => (revision: string) => {
  const at = { expected_run_revision: revision, ...recovery } as ManualRecoveryCommandDto
  return app.send(`/runs/${runId}/recover`, at)
}

/**
 * Tells the app which record an unknown effect made. The runner changes the run once more after it
 * settles with one unknown, which nothing read shows, and the answer stays right.
 */
export async function nameRecord(app: AppApi, runId: string, effectKey: string, pk: string) {
  const answer = { kind: 'name_record' as const, remote_pk: pk }
  const name = recover(app, runId, { effect_key: effectKey, answer })
  await atRevision(() => still(app, runId), name)
  return settled(app, runId)
}

/** Resumes the steps a run left unsent, one after another as each lets the next be sent. */
export async function resumeAll(app: AppApi, runId: string) {
  let run = await settled(app, runId)
  const seen = new Set<string>()
  for (;;) {
    const next = run.supported_effects?.find(
      ({ operation_key: key, recovery_action: action }) =>
        action === 'resume_effect' && !seen.has(key),
    )
    if (!next) {
      return run
    }
    seen.add(next.operation_key)
    const { revision } = await still(app, runId)
    await recover(app, runId, { effect_keys: [next.operation_key] })(revision)
    run = await settled(app, runId)
  }
}

const SETTLED = new Set(['settled_complete', 'settled_incomplete', 'recovery_required'])

export const isSettled = (run: ManualRunDto) =>
  SETTLED.has(run.state) && run.dispatch_state !== 'queued' && run.dispatch_state !== 'running'

export const filesEnded = (run: ManualRunDto) => run.record_files?.state === 'ended'

/** Whether the run's writes are over, and its files too unless an unknown step holds them back. */
const isStill = (run: ManualRunDto) =>
  isSettled(run) && ['waiting', 'ended'].includes(run.record_files?.state ?? 'ended')

/**
 * The run once it can be recovered. Its files go out after each settled dispatch, even with steps
 * left to resume, and each change of theirs is a new revision.
 */
const still = (app: AppApi, runId: string) =>
  until('the run being still', () => readRun(app, runId), isStill)

/** The run once its writes are over, or wait for the operator. */
export const settled = (app: AppApi, runId: string) =>
  until('the run settling', () => readRun(app, runId), isSettled)

/** The run once its writes are over and its provenance files too. */
export async function finished(app: AppApi, runId: string): Promise<ManualRunDto> {
  await settled(app, runId)
  return until('its provenance files ending', () => readRun(app, runId), filesEnded)
}
