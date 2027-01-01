import { readMatchWork } from '#/processing/match/work.service.ts'
import { activeSubjectJobs, countStageWork, liveLotIds, retiredLotIds } from '#/processing/steps.ts'
import type { Pool, PoolClient } from 'pg'
import {
  DEFAULT_DECISION_SETTINGS,
  lotLocationGroups,
  fetchedCopiesOf,
  largeVersionsOf,
  mediaKindsOf,
  projectRecords,
  stillOffered,
  type BatchRecordsDto,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type LotPartRounds,
} from '@invimport/contracts'
import { readTransaction } from '#/db/read-transaction.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { fail, type CaptureBinding } from '#/capture/model.ts'
import { readsExecutorRuns } from '#/capture/reads.service.ts'
import { croppedVersion } from '#/media/selected-crop.ts'
import { currentImageSelections } from '#/media/image-selections/image-selections.service.ts'
import { mediaSnapshot } from '#/media/read.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { batchMatchIn } from '#/processing/match/read.service.ts'
import { companyPartChoices, snapshotTargets } from '#/capture/existing-part-choices.service.ts'
import { claimsReader } from '#/execution/claims.service.ts'
import { batchMadeRecords } from '#/review/made-records.service.ts'
import { batchLotRounds, type LotRounds } from '#/review/round-outcomes.service.ts'
import {
  datasheetVersions,
  fillsOf,
  parameterConfirmations,
  partAttachmentModes,
} from './fills.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { ProcessingError } from '#/processing/model.ts'
import { keyedFailureRun } from '#/events/failure-run.ts'
import { processingSnapshot } from '#/processing/read.service.ts'
import { batchFieldQuestions } from '#/processing/field-questions.service.ts'
import { openLotFlags } from '#/processing/flags/lot-flags.service.ts'
import { readAgentSettings } from '#/agents/settings.service.ts'

export interface RecordsReadOptions {
  /**
   * Whether there is a deployment to apply changes, read in the snapshot; absent means there is
   * none, so Review never promises an effect preparation would refuse.
   */
  deployed?: (client: PoolClient) => Promise<boolean>
  /** Test seam: runs between the Capture read and the rest, inside the read's snapshot. */
  afterCapture?: () => Promise<void>
}

/**
 * Reads capture state, Processing (for each field's proposing step), Match, fill confirmations
 * and media (for group locations) in one repeatable-read snapshot, so an edit committing during
 * the read can't attach one Part's Match decision to another's record. Processing that cannot be
 * read leaves origins as the operator's, not a failure.
 */
export function recordsReader(
  pool: Pool,
  binding: CaptureBinding,
  processingConfig: ProcessingConfig | undefined,
  mediaEnabled: boolean,
  options: RecordsReadOptions = {},
) {
  // Attention (`withProcessing`) needs each job's questions; Records alone reads no session table,
  // so a `sessions` hint needn't refresh it.
  const read = async (client: PoolClient, batchId: string, requireProcessing: boolean) => {
    await prepareMediaTransaction(client)
    const capture = await captureInTransaction(client, binding, batchId)
    const snapshot = capture.snapshot
    await options.afterCapture?.()
    const { records, processing, match, settings } = await recordsIn(
      client,
      { binding, processingConfig, mediaEnabled, options },
      snapshot,
      requireProcessing,
    )
    // The stage counts, live lots and Match work count from this transaction alone, so a row's
    // parts agree.
    // Attention lists field questions and flags beside the agents' questions; Records alone
    // needs none.
    const fieldQuestions =
      requireProcessing && processing
        ? await batchFieldQuestions(client, binding, snapshot, processing, match, settings)
        : []
    const flags =
      requireProcessing && processing ? (await openLotFlags(client, snapshot)).flags : []
    const live = liveLotIds(snapshot)
    const jobs = processing ? activeSubjectJobs(processing.jobs, retiredLotIds(snapshot)) : []
    const stageWork = processing
      ? {
          lots: live.size,
          archived: snapshot.archived,
          steps: countStageWork(jobs, live, fieldQuestions.length),
        }
      : undefined
    const matchWork =
      match && processing
        ? await readMatchWork(
            client,
            binding,
            batchId,
            {
              lots: match.lots,
              questions: match.questions,
              jobs,
              liveLotIds: live,
            },
            snapshot.archived,
          )
        : undefined
    return { records, processing, fieldQuestions, flags, match, matchWork, stageWork }
  }

  const standalone = async (batchId: string): Promise<BatchRecordsDto> =>
    (await readTransaction(pool, (client) => read(client, batchId, false))).records

  return Object.assign(standalone, {
    /** With what attention counts, in the caller's `readTransaction`, beside its other reads. */
    withProcessing: (client: PoolClient, batchId: string) => read(client, batchId, true),
    /**
     * The lots and Parts one record is about, in the caller's transaction, which holds the batch's
     * lock; null when the batch is past `revision` or has no such record.
     */
    subjectsOf: async (client: PoolClient, batchId: string, key: string, revision: string) => {
      await prepareMediaTransaction(client)
      const { snapshot } = await captureInTransaction(client, binding, batchId)
      if (snapshot.revision !== revision) {
        return null
      }
      const { records } = await recordsIn(
        client,
        { binding, processingConfig, mediaEnabled, options },
        snapshot,
      )
      const record = records.records.find((candidate) => candidate.key === key)
      return record ? new Set([...record.part_ids, ...record.lot_ids]) : null
    },
    /**
     * Refuses an edit that confirms a proposed value the records no longer offer, or can't be read
     * to offer, in the caller's transaction. It holds the batch's lock, which publishing a proposal takes too.
     */
    checkProposed: async (
      client: PoolClient,
      snapshot: CaptureSnapshotDto,
      change: CaptureEditDto['change'],
    ) => {
      await prepareMediaTransaction(client)
      const { records, processing, match } = await recordsIn(
        client,
        { binding, processingConfig, mediaEnabled, options },
        snapshot,
      )
      if (!stillOffered(records, change)) {
        const unread = processingConfig && !(processing && match)
        fail(unread ? 'proposed_values_unavailable' : 'proposal_changed', 409)
      }
    },
  })
}

export interface RecordsSource {
  binding: CaptureBinding
  processingConfig: ProcessingConfig | undefined
  mediaEnabled: boolean
  options?: RecordsReadOptions
}

/** Records of a snapshot the caller's transaction read, with what they were worked out from. */
export async function recordsIn(
  client: PoolClient,
  { binding, processingConfig, mediaEnabled, options = {} }: RecordsSource,
  snapshot: CaptureSnapshotDto,
  requireProcessing = false,
) {
  const batchId = snapshot.id
  const readProcessing = processingConfig
    ? () =>
        processingSnapshot(client, processingConfig, snapshot, {
          sessions: requireProcessing,
          // Neither Records nor attention says how a session goes on.
          continuations: false,
        })
    : undefined
  const processing = readProcessing
    ? requireProcessing
      ? await readProcessing()
      : await optional(client, batchId, 'records_processing', readProcessing)
    : undefined
  const match =
    processingConfig && processing
      ? await optional(client, batchId, 'records_match', () => batchMatchIn(client, snapshot))
      : undefined
  const lotIds = snapshot.lots.map((lot) => lot.id)
  const confirmed = match ? await parameterConfirmations(client, batchId, lotIds) : []
  const chosen = match
    ? await companyPartChoices(client, batchId, snapshotTargets(snapshot, lotIds))
    : []
  // A lot's values are used by the settings as they are now.
  const settings = match ? await readAgentSettings(client, binding) : DEFAULT_DECISION_SETTINGS
  const media = mediaEnabled ? await mediaOf(client, binding, snapshot) : undefined
  const { rounds, made } = await roundsIn(client, binding, snapshot)
  const deployed = (await options.deployed?.(client)) ?? false
  const records = projectRecords({
    capture: snapshot,
    processing,
    withoutAgents: !processingConfig,
    lotGroups: media ? lotLocationGroups(media.snapshot.evidence) : null,
    // Which cited versions are photos; without media every version counts as a document.
    ...(media ? { mediaKinds: mediaKindsOf(media.snapshot) } : {}),
    ...(match ? { match } : {}),
    partImages: media ? partImagesOf(media) : [],
    ...(media
      ? {
          datasheets: [...datasheetVersions(media.snapshot)].map(([subjectId, versionId]) => ({
            subjectId,
            versionId,
          })),
          largeVersions: largeVersionsOf(media.snapshot),
          partAttachments: partAttachmentModes(media.snapshot),
        }
      : {}),
    ...(media && processingConfig ? { fetchedCopies: fetchedCopiesOf(media.snapshot) } : {}),
    fillConfirmations: fillsOf(confirmed),
    changeConfirmations: confirmed.flatMap(({ expected, ...value }) =>
      expected ? [{ ...value, expected }] : [],
    ),
    companyParts: chosen.map(({ lotId, partPk, role, choice }) => ({
      lot_id: lotId,
      part_pk: partPk,
      role,
      choice,
    })),
    lotRounds: rounds.map((lot) => partRounds(lot, chosenFiles(snapshot, media))),
    madeRecords: made,
    existingPartChanges: deployed,
    stageEffects: deployed,
    catalogueCreation: deployed,
    stockDetails: deployed,
    settings,
  })

  return { records, processing, match, settings, media }
}

/** What the batch's rounds did, told whether or not Processing can be read. */
async function roundsIn(client: PoolClient, binding: CaptureBinding, snapshot: CaptureSnapshotDto) {
  // A Capture-only deployment has no rounds, and its role can't read their tables.
  if (!(await readsExecutorRuns(client))) {
    return { rounds: [], made: [] }
  }
  // Both read each run once.
  const claims = claimsReader(client)
  return {
    rounds: await batchLotRounds(client, binding, snapshot.id, snapshot.lots, claims),
    made: await batchMadeRecords(client, binding, snapshot, claims),
  }
}

type Media = Awaited<ReturnType<typeof mediaOf>>

/** Each lot's confirmed Part image, uploaded as its crop. */
function partImagesOf({ snapshot, images }: Media) {
  return images.flatMap((selection) =>
    selection.images.flatMap((image) => {
      if (image.role !== 'part_image') {
        return []
      }
      const crop = croppedVersion(snapshot, image, selection.lotId)
      return 'versions' in crop
        ? [{ lotId: selection.lotId, versionId: crop.versions[0].versionId }]
        : []
    }),
  )
}

/** Whether a file a lot's round planned is still the one chosen for its Part. */
function chosenFiles({ lots }: CaptureSnapshotDto, media: Media | undefined) {
  const images = media ? partImagesOf(media) : []
  const datasheets = media ? datasheetVersions(media.snapshot) : new Map<string, string>()

  return (lotId: string, kind: 'part_image' | 'datasheet', versionId: string) => {
    if (kind === 'part_image') {
      return images.some((image) => image.lotId === lotId && image.versionId === versionId)
    }
    const part = lots.find((lot) => lot.id === lotId)?.part_subject_id
    return (datasheets.get(lotId) ?? (part && datasheets.get(part))) === versionId
  }
}

/** A lot's rounds as Records reads them: each step by the field it is for. */
function partRounds(
  { steps, ...lot }: LotRounds,
  chosen: ReturnType<typeof chosenFiles>,
): LotPartRounds {
  return {
    ...lot,
    steps: steps.map(({ key, round }) => {
      const changed = 'versionId' in key && !chosen(lot.lot_id, key.kind, key.versionId)
      return {
        kind: key.kind === 'company' ? (`${key.role}_part` as const) : key.kind,
        part_pk: key.part,
        ...(key.kind === 'parameter' ? { template_pk: key.template } : {}),
        round: changed ? { ...round, confirmed_since: true } : round,
      }
    }),
  }
}

async function mediaOf(client: PoolClient, binding: CaptureBinding, snapshot: CaptureSnapshotDto) {
  return {
    snapshot: await mediaSnapshot(client, binding, snapshot.id),
    images: await currentImageSelections(client, snapshot.id),
  }
}

/** Shared by every reader in the process, since preparing a batch reads its records too. */
const leftOut = keyedFailureRun({
  failed: 'records_part_left_out',
  recovered: 'records_part_readable_again',
})

/**
 * A read that may fail as Processing that cannot be read, in a savepoint so the snapshot's
 * other reads go on; any other failure fails the whole read.
 */
async function optional<T>(
  client: PoolClient,
  batchId: string,
  name: string,
  read: () => Promise<T>,
) {
  const key = `${batchId} ${name}`
  const fields = { batch_id: batchId, part: name }
  await client.query(`SAVEPOINT ${name}`)
  try {
    const value = await read()
    await client.query(`RELEASE SAVEPOINT ${name}`)
    leftOut.succeeded(key, fields)
    return value
  } catch (error) {
    if (error instanceof ProcessingError) {
      await client.query(`ROLLBACK TO SAVEPOINT ${name}`)
      leftOut.failed(key, { ...fields, error })
      return undefined
    }
    throw error
  }
}
