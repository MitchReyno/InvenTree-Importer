/**
 * What a test reads and changes through a batch's HTTP routes. Each helper takes any fixture with
 * an `http` function, so the Processing and manual fixtures share them.
 */
import { assert } from 'vitest'
import { settingsSave, type SettingsOverrides } from '@invimport/contracts/testing'
import { chosenOn } from './shown-regions.ts'
import {
  emptySettingsIntent,
  validate,
  type BatchMatchDto,
  type CaptureObservationDto,
  type CaptureSnapshotDto,
  type ManualIssueDto,
  type ManualPreviewDto,
  type MatchQuestionDto,
  type OperatorReviewDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'

export interface BatchHttp {
  http(path: string, body?: unknown): Promise<{ status: number; value: unknown }>
}

/** The batch's Capture snapshot. */
export async function snapshotOf(fixture: BatchHttp, batchId: string) {
  const read = await fixture.http(`/batches/${batchId}`)
  assert.strictEqual(read.status, 200, JSON.stringify(read.value))
  return read.value as CaptureSnapshotDto
}

export async function captureRevision(fixture: BatchHttp, batchId: string) {
  return (await snapshotOf(fixture, batchId)).revision
}

/** A lot, the first thing observed of it, and how an output cites that now. */
export async function observedOf(fixture: BatchHttp, batchId: string, lotId: string) {
  const snapshot = await snapshotOf(fixture, batchId)
  const lot = snapshot.lots.find((item) => item.id === lotId)!
  const observation = snapshot.evidence_observations.find(
    (item) => item.id === lot.evidence_observation_ids[0],
  )!
  const cited = {
    kind: 'evidence_observation',
    evidence_observation_id: observation.id,
    revision: observation.revision,
  }
  return { lot, observation, cited }
}

/** A value checked against the Capture snapshot contract. */
export function captureValue(value: unknown): CaptureSnapshotDto {
  validate('CaptureSnapshot', value)
  return value as CaptureSnapshotDto
}

/** Makes one Capture edit at the batch's current revision, and returns the new snapshot. */
export async function edit(fixture: BatchHttp, batchId: string, change: Record<string, unknown>) {
  const shown = await snapshotOf(fixture, batchId)
  const response = await fixture.http(`/batches/${batchId}/edits`, {
    expected_revision: shown.revision,
    change: chosenOn(shown.evidence_observations, change),
  })
  assert.strictEqual(response.status, 200, JSON.stringify(response.value))
  return response.value as CaptureSnapshotDto
}

/** Saves the batch's settings with only Auto tags chosen, as its checkbox does. */
export async function setAutoTags(fixture: BatchHttp, batchId: string, auto: boolean) {
  return edit(
    fixture,
    batchId,
    await settingsOf(fixture, batchId, {
      intent: { ...emptySettingsIntent(), shared_tags: { manual: [], auto } },
    }),
  )
}

/** A save of these of the batch's settings, each over the value it has now. */
export async function settingsOf(fixture: BatchHttp, batchId: string, changed: SettingsOverrides) {
  return settingsSave(await snapshotOf(fixture, batchId), changed)
}

/** Observes an InvenTree record for the batch, as a choice that names it. */
export async function observe<M extends CaptureObservationDto['model']>(
  fixture: BatchHttp,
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

/** The batch's Processing snapshot. */
export async function processingOf(fixture: BatchHttp, batchId: string) {
  const read = await fixture.http(`/batches/${batchId}/processing`)
  assert.strictEqual(read.status, 200, JSON.stringify(read.value))
  return read.value as ProcessingSnapshotDto
}

export async function matchOf(fixture: BatchHttp, batchId: string) {
  const read = await fixture.http(`/batches/${batchId}/match`)
  assert.strictEqual(read.status, 200, JSON.stringify(read.value))
  return read.value as BatchMatchDto
}

/** Sends one of the batch's Match commands, whatever it answers. */
export function matchCommand(fixture: BatchHttp, batchId: string, path: string, body: object) {
  return fixture.http(`/batches/${batchId}/match/${path}`, body)
}

export function openQuestion(match: BatchMatchDto, lotId: string): MatchQuestionDto | undefined {
  return match.questions.find((question) => question.lot_id === lotId && question.state === 'open')
}

/** Reviews and prepares the lots at the batch's current revision. */
export async function prepare(fixture: BatchHttp, batchId: string, lotIds: string[]) {
  const scope = {
    expected_batch_revision: await captureRevision(fixture, batchId),
    selected_lot_ids: lotIds,
  }
  const reviewed = await fixture.http(`/batches/${batchId}/reviews`, scope)
  assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
  const prepared = await fixture.http(`/batches/${batchId}/preparations`, scope)
  assert.strictEqual(prepared.status, 200, JSON.stringify(prepared.value))
  return prepared.value as
    | { status: 'prepared'; preparation: ManualPreviewDto }
    | { status: 'blocked'; issues: ManualIssueDto[] }
}

/** `prepare`, for lots nothing blocks. */
export async function prepared(fixture: BatchHttp, batchId: string, lotIds: string[]) {
  const result = await prepare(fixture, batchId, lotIds)
  assert.strictEqual(result.status, 'prepared', JSON.stringify(result))
  return (result as { preparation: ManualPreviewDto }).preparation
}

/** The body that approves exactly the preview shown. */
export function approval(preview: ManualPreviewDto) {
  return {
    preparation_id: preview.id,
    expected_plan_sha256: preview.plan_sha256,
    expected_review_fingerprint: preview.review_fingerprint,
    selected_lot_ids: preview.selected_lot_ids,
    expected_target_revision: preview.target_revision,
  }
}

/** Approves the preview, returning the response in the fixture's own type. */
export function approve<F extends BatchHttp>(fixture: F, preview: ManualPreviewDto) {
  return fixture.http(`/preparations/${preview.id}/approvals`, approval(preview)) as ReturnType<
    F['http']
  >
}

/** As the operator answers that the batch's Parts for these lots are one Part, where a page asks. */
export async function dismissDuplicateParts(fixture: BatchHttp, batchId: string, lots: string[]) {
  for (const lotId of lots) {
    const { value } = await fixture.http(`/batches/${batchId}/operator-review`)
    const warning = (value as OperatorReviewDto).lots
      .find((item) => item.lot_id === lotId)!
      .issues.find((item) => item.code === 'possible_duplicate_part' && !item.disposition)
    if (!warning) {
      continue
    }
    const { revision } = await snapshotOf(fixture, batchId)
    const dismissed = await fixture.http(`/batches/${batchId}/issue-dispositions`, {
      expected_batch_revision: revision,
      subject_id: warning.subject_id,
      code: warning.code,
      dependency_digest: warning.dependency_digest,
      reason: 'These two Capture subjects intentionally select the same inventory Part.',
    })
    assert.strictEqual(dismissed.status, 200, JSON.stringify(dismissed.value))
  }
}
