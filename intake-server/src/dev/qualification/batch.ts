import type {
  CaptureEditDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
  ApprovalDto,
  ManualAcceptedDto,
  ManualIssueDto,
  ManualPreparationResultDto,
  ManualPreviewDto,
  ManualRunCommandDto,
  ManualRunDto,
} from '@invimport/contracts'
import { emptySettingsIntent } from '@invimport/contracts'
import { atRevision, type AppApi } from './app-api.ts'
import { until } from './wait.ts'

export type Observable = CaptureObservationDto['model']

/** One batch of the qualification's own, edited through the app's API. */
export interface QualificationBatch {
  id: string
  partId: string
  lotIds: string[]
  edit(change: object): Promise<void>
  /** A record of InvenTree's, as Capture's pickers hand it to an edit. */
  observe(model: Observable, pk: string): Promise<{ model: string; pk: string }>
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

  const observe = async (model: Observable, pk: string) => {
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
  await edit({
    kind: 'batch_settings',
    title: batch.title,
    default_location: { mode: 'set', value: await observe('location', location) },
    intent: emptySettingsIntent(),
    notes: { batch: null, order: null },
    drafts: [],
  })
  for (let lot = 1; lot <= lots; lot += 1) {
    const label = `Packet ${lot}`
    await edit({ kind: 'add_lot', label, note: `${lot} counted.`, part_subject_id: partId })
    const { id } = batch.lots.find((each) => each.label === label)!
    await edit({ kind: 'lot', id, quantity: { mode: 'set', value: String(lot) } })
  }
  return { id: batch.id, partId, lotIds: batch.lots.map(({ id }) => id), edit, observe }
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
) {
  return until(
    what,
    () =>
      atRevision(
        () => app.get<CaptureSnapshotDto>(`/batches/${batch.id}`),
        async (revision) => {
          const scope = { expected_batch_revision: revision, selected_lot_ids: batch.lotIds }
          await app.send(`/batches/${batch.id}/reviews`, scope)
          return app.send<ManualPreparationResultDto>(`/batches/${batch.id}/preparations`, scope)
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

/** Prepares and approves the batch's lots, and resolves with the run, not yet started. */
export async function approve(app: AppApi, batch: QualificationBatch): Promise<string> {
  const result = await prepare(
    app,
    batch,
    'the lots being ready to approve',
    (each) => each.status === 'prepared',
  )
  const { preparation } = result as { preparation: ManualPreviewDto }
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

export const readRun = (app: AppApi, runId: string) => app.get<ManualRunDto>(`/runs/${runId}`)

/** Sends one of the run's commands at the revision it has now. */
export async function command(app: AppApi, runId: string, action: 'start' | 'attach-record-files') {
  const { revision } = await readRun(app, runId)
  const at: ManualRunCommandDto = { expected_run_revision: revision }
  await app.send(`/runs/${runId}/${action}`, at)
}

const SETTLED = new Set(['settled_complete', 'settled_incomplete', 'recovery_required'])

export const isSettled = (run: ManualRunDto) =>
  SETTLED.has(run.state) && run.dispatch_state !== 'queued' && run.dispatch_state !== 'running'

export const filesEnded = (run: ManualRunDto) => run.record_files?.state === 'ended'

/** The run once its writes are over and its provenance files too. */
export async function finished(app: AppApi, runId: string): Promise<ManualRunDto> {
  await until('the run settling', () => readRun(app, runId), isSettled)
  return until('its provenance files ending', () => readRun(app, runId), filesEnded)
}
