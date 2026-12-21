import { clock, sleep } from '#/time/clock.ts'
import {
  evidenceDescription,
  evidenceVersionSource,
  versionDigests,
  versionPreviewPages,
} from '#/media/reads.service.ts'
import { channelToken } from '#/processing/attempts/attempts.service.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import {
  Id,
  examineRecordIssues,
  FIELD_QUESTION_PROJECTION_BYTES,
  questionMaterialCount,
  MAX_ANSWER_SUMMARY_BYTES,
  conforms,
  validate,
  validationIssues,
  type ProcessingMediaSourceDto,
  type ProposeLotArgsDto,
  type RecordObservationArgsDto,
  type RegroupArgsDto,
  type ProcessingSourceDto,
  type SessionPhotoViewDto,
  type SessionProposalDto,
  type WebPageSourceDto,
  type ProcessingRelianceDto,
  type RetainedSessionProposalDto,
  type AskingField,
  type QuestionFigureDto,
  MATERIAL_FACTS,
  type SealedMatchDto,
  type SessionAskArgsV2Dto,
  type SessionStageAskArgsDto,
  type SessionStageProposeArgsDto,
  type SessionReadBriefBatchArgsDto,
  type SessionReadLotArgsDto,
  type SessionReadInboxArgsDto,
  type SessionReadGuideArgsDto,
  type SessionReadVocabularyArgsDto,
  type SessionFetchEvidenceArgsDto,
  type SessionInspectRegionArgsDto,
  type SessionMatchLogoArgsDto,
  type SessionPreviewImagesArgsDto,
  type SessionProposeImagesArgsDto,
  type SessionToolImageDto,
  type ProcessingInputV7Dto,
  type SessionToolErrorDto,
  type SessionToolResultDto,
  webPageUrlAccepted,
} from '@invimport/contracts'
import { cancelRunningStatement, transaction } from '#/db/database.ts'
import { notCurrent, recordIdentityBasis } from '#/processing/identity-basis.service.ts'
import {
  builtOn,
  earlierIdentities,
  lotRetired,
  onLeadIdentity,
  pinnedIdentityCurrent,
  proposalKinds,
  reliedObservationSet,
  supersedeEarlierFacts,
} from '#/processing/stable-identity.service.ts'
import { appendEvent } from '#/db/authority.ts'
import {
  lockCaptureForAgentWrite,
  lockCaptureForInputSettlement,
} from '#/capture/capture.service.ts'
import { CaptureError } from '#/capture/model.ts'
import {
  leadBatchView,
  proposeLot,
  recordLotEstimate,
  recordObservation,
  regroup,
  type LotFormingResult,
} from '#/capture/evidence-observations.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { ProcessingError, sealed } from '#/processing/model.ts'
import { MAX_JOB_RESULTS, SESSION_RESULT_BUDGET_BYTES } from '#/processing/limits.ts'
import {
  deliveredSourceCheck,
  examineReferences,
  proposalCitations,
  referenceRelied,
} from '#/processing/provenance.ts'
import { storableText } from '#/db/storable-text.ts'
import { lockProcessingAttempt } from '#/processing/state.service.ts'
import { decodeMediaInputs } from '#/media/inputs.service.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { sha256 } from '#/db/authority.ts'
import {
  capabilityDigest,
  principalForLot,
  resolveSessionCapability,
  type SessionPrincipal,
} from './capability.service.ts'
import { refuse, ToolRefusal } from './refusal.ts'
import { foreignFieldRefusal, stageOutputRefusal } from './stage-outputs.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { recordIdentityWork } from '#/processing/match/identity-work.service.ts'
import {
  effectiveMatch,
  markModesContinued,
  reliesOnMovedOutcome,
} from '#/processing/match/modes.service.ts'
import { readMatch } from '#/processing/match/state.service.ts'
import type { MatchStage } from '#/processing/match-outcome.ts'
import {
  coveringQuestion,
  fieldAskedTwice,
  questionSubject,
  storeQuestionBasis,
  type QuestionBasis,
} from './question-dedupe.service.ts'
import { releasedPages } from './photo-release.service.ts'
import {
  readBriefPage,
  retainBriefView,
  stagePrincipal,
  type BriefRead,
} from './brief-read.service.ts'
import { readGuide, readVocabulary } from './stage-reads.service.ts'
import { appendSessionOutbox, lastStatusAt } from './outbox.service.ts'
import sharp from 'sharp'
import { regionCropCache } from '#/media/region-crops.ts'
import {
  lockInboxBatch,
  pendingSessionInbox,
  readSessionInbox,
  sessionInboxItem,
} from './inbox.service.ts'
import { memberWork } from '#/agents/session/group/group-turn.service.ts'
import {
  deliveryLineages,
  groupPendingInbox,
  readGroupInbox,
} from '#/agents/session/lot-delivery.service.ts'
import { stepRefusal, subjectRefusal } from './question-checks.ts'
import { resolveFigures, type ResolvedFigure } from './figures.service.ts'
import {
  enqueueFigureRenders,
  figureRecipeDigest,
  MAX_PENDING_PREVIEWS,
  pendingPreviewCount,
  previewRenders,
  type PreviewRow,
} from '#/media/figure-renders/figure-renders.service.ts'
import { removedVersionIds } from '#/media/removal/removal.service.ts'
import { DecoderDispatcherBusyError } from '#/media/dispatcher-client.ts'
import { MEDIA_PREVIEW_MAX_BYTES, PREVIEW_MAX_PAGES } from '@invimport/contracts/media'
import {
  lotEvidenceIds,
  namedToolPage,
  recipePages,
  requireDecoderLabel,
  requireRegionInPage,
  type DeliverableVersion,
  type SessionImageOperations,
  type ToolPage,
} from './image-tools.service.ts'
import {
  activeLotMember,
  activeNamedMembers,
  anyLotRetired,
  batchStream as captureBatchStream,
  changedObservation,
  lockBatchStreamShared,
  lotInBatch,
  movedLot,
  observationInBatch,
} from '#/capture/reads.service.ts'
import {
  proposalJobId,
  batchResultBytes,
  attemptLastSequence,
  runningCurrentAttempt,
  currentMember,
  attemptProposalCount,
  jobQuestionCount,
  proposalStaleRow,
  jobQuestionForUpdate,
} from '#/processing/reads.service.ts'
import {
  addSessionMessage,
  addProposal,
  addProposalFigure,
  addProposalImage,
  addProposalMatch,
  addQuestionFigure,
  addQuestion,
  addQuestionReplacement,
  setSessionLastSequence,
  setQuestionState,
} from '#/processing/writes.service.ts'
import { FIGURE_PROJECTION_BYTES, RESULT_PROJECTION_BYTES } from '#/processing/model.ts'
import { lockRunningSession, selectRunningSession } from '#/agents/session/sessions.repository.ts'
import { lockInboxReply, selectReplyForItem } from './outbox.repository.ts'
import { selectEvidenceItems, selectEvidenceVersions } from './inbox.repository.ts'
import { selectRemovedSources, selectReplacedNote } from './evidence-reads.repository.ts'

export const SESSION_IMAGE_BUDGET_BYTES = 8 * 1024 * 1024

export function evidenceImageMode(value: string | undefined) {
  if (value === undefined || value === '' || value === 'preview') {
    return 'preview'
  }
  if (value === 'original') {
    return 'original'
  }
  throw new Error('invalid_vm_evidence_image')
}

export interface SessionToolContext {
  /**
   * How a tool-capable VM guest presents images. Omitted means `file`: the guest writes
   * a path and the run's byte budget does not count or withhold the image. `inline`
   * keeps the image in the tool response and counts it. A session with no VM bridge
   * sets `inline`, because it has no guest file.
   */
  evidenceDelivery?: 'file' | 'inline'
  pool: Pool
  /** The `agent_writer` pool for the Examine lead session's capture writes. */
  writerPool?: Pool
  config: ProcessingConfig
  store?: BlobStore
  statusIntervalMs: number
  /** Image bytes already returned, by provider run (capability digest). */
  imageBudget: Map<string, number>
  /** Media versions and pages actually returned to each job's session by fetch_evidence. */
  deliveredMedia: DeliveredMedia
  /** Private directory for region crops, outside the blob store. */
  cropCacheDir?: string
  /** How long an `ask` preview waits for its renders; `FIGURE_PREVIEW_WAIT_MS` by default. */
  figurePreviewWaitMs?: number
  /** The decoder operations behind the image tools; without them those tools are unavailable. */
  imageOperations?: SessionImageOperations
  /** Image tool calls this worker is running now; beyond `IMAGE_TOOLS_AT_ONCE` one is refused. */
  imageToolsRunning?: { count: number }
}

/** An `ask` preview waits at most this long for the media worker to render its figures. */
export const FIGURE_PREVIEW_WAIT_MS = 20_000
/** How often a waiting preview checks its renders. */
const FIGURE_PREVIEW_POLL_MS = 200
/**
 * A preview's images together stay within this, so five of them in base64 fit the VM relay's
 * evidence frame (`evidenceReplyLimit`) with room for the result text.
 */
export const FIGURE_PREVIEW_MAX_BYTES = 6 * 1024 * 1024

/** The lead session's evidence: originals pinned in its manifest plus versions sent as notices. */
/** A session's fetchable versions: its pinned media plus versions sent to it as notices. */
async function deliverableVersions(client: PoolClient, principal: SessionPrincipal) {
  // The lead session works from originals; a lot session may also be pinned derived versions.
  const examine = (principal.manifest.stage as string) === 'examine'
  const pinned = decodeMediaInputs(
    Buffer.from(principal.manifest.media.manifest, 'utf8'),
    Buffer.from(principal.manifest.media.sha256, 'hex'),
  ).versions.filter((item) => !examine || item.kind === 'original')
  const notices = await selectEvidenceItems(client, principal.lineageId)
  return [
    ...pinned.map((item) => ({ evidence_id: item.evidenceId, version_id: item.versionId })),
    ...notices.rows,
  ]
}

/** Lead-session previews are downscaled to this long edge before they reach the agent. */
export const LEAD_PREVIEW_LONG_EDGE = 768

/**
 * Every image an agent receives fits this long edge: Claude's high-resolution maximum, which it
 * downscales anything larger to, and inside every provider's per-image pixel and size limits.
 */
export const AGENT_IMAGE_LONG_EDGE = 2576

/**
 * The most one encoded agent image may be. Its base64 stays inside the smallest relay frame a
 * tool reply crosses (about 2 MiB) and far inside every provider's per-image size limit.
 */
export const AGENT_IMAGE_MAX_BYTES = 1_310_720

/** JPEG qualities tried in turn until an image fits `AGENT_IMAGE_MAX_BYTES`. */
const JPEG_QUALITIES = [90, 80, 70, 60]
const SCALE_DECIMALS = 10_000

interface DeliveredImage {
  bytes: Buffer
  mediaType: 'image/png' | 'image/jpeg'
  width: number
  height: number
  scale: number
}

/**
 * The image no larger than `longEdge` and `AGENT_IMAGE_MAX_BYTES`, or null when even the
 * lowest JPEG quality is too large. A lossless request tries PNG first. `scale` is the
 * delivered long edge per source long edge, so a reader can map positions back.
 */
async function boundedImage(
  source: Buffer,
  size: { width: number; height: number },
  longEdge: number,
  lossless: boolean,
): Promise<DeliveredImage | null> {
  const sourceLongEdge = Math.max(size.width, size.height)
  const decoded = sharp(source, { limitInputPixels: false })
  const fitted =
    sourceLongEdge > longEdge
      ? decoded.resize({ width: longEdge, height: longEdge, fit: 'inside' })
      : decoded
  const { data, info } = await fitted.raw().toBuffer({ resolveWithObject: true })

  const pixels = () =>
    sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })

  const scale =
    sourceLongEdge > longEdge
      ? Math.round((Math.max(info.width, info.height) / sourceLongEdge) * SCALE_DECIMALS) /
        SCALE_DECIMALS
      : 1

  const delivered = (bytes: Buffer, mediaType: DeliveredImage['mediaType']) => ({
    bytes,
    mediaType,
    width: info.width,
    height: info.height,
    scale,
  })

  if (lossless) {
    const png = await pixels().png().toBuffer()
    if (png.length <= AGENT_IMAGE_MAX_BYTES) {
      return delivered(png, 'image/png')
    }
  }
  for (const quality of JPEG_QUALITIES) {
    const jpeg = await pixels()
      .flatten({ background: '#ffffff' })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer()
    if (jpeg.length <= AGENT_IMAGE_MAX_BYTES) {
      return delivered(jpeg, 'image/jpeg')
    }
  }
  return null
}

/**
 * A session's evidence, using its configured whole-photo rendition or a decoded page preview.
 * A whole page comes back bounded (the lead session's overview smaller still); a region is cut
 * from the full preview, then bounded. Every answer lists each page's full preview size, which
 * regions are measured against, and describes the image actually delivered.
 */
async function fetchEvidenceImage(
  context: SessionToolContext,
  token: string,
  run: string,
  args: unknown,
): Promise<SessionToolOutput> {
  let plan:
    | {
        batchId: string
        jobId: string
        attemptId: string
        versionId: string
        source: ProcessingMediaSourceDto
        preview: { id: string; page: number; width: number; height: number; digest: string }
        examine: boolean
        /** A `/7` session cites a view only once its release is recorded, so it learns the view. */
        stageInput: boolean
        region?: {
          x: number
          y: number
          width: number
          height: number
          source_width: number
          source_height: number
        }
      }
    | undefined
  const authorized = await withMediaSession<SessionFetchEvidenceArgsDto>(
    context,
    token,
    'SessionFetchEvidenceArgs',
    args,
    async (client, principal, request) => {
      const delivered = await deliverableVersions(client, principal)
      const version = delivered.find(
        (item) =>
          item.evidence_id === request.evidence_id &&
          (request.version_id === undefined || item.version_id === request.version_id),
      )
      if (!version) {
        refuse('source_not_delivered', 'That evidence was not delivered to this session.')
      }
      await refuseRemovedVersions(client, principal.batchId, [version!.version_id])
      const previews = await versionPreviewPages(client, principal.batchId, version!.version_id)
      const page = request.page ?? 1
      const preview = previews.rows.find((row) => row.page === page)
      if (!preview) {
        refuse('validation_failed', 'That page has no preview yet.')
      }
      if (
        request.region &&
        (request.region.source_width !== preview!.width ||
          request.region.source_height !== preview!.height ||
          request.region.x + request.region.width > preview!.width ||
          request.region.y + request.region.height > preview!.height)
      ) {
        refuse('validation_failed', 'The region must lie within the page preview it names.')
      }
      const sources = await evidenceVersionSource(
        client,
        principal.batchId,
        version!.version_id,
        request.evidence_id,
      )
      const original = sources.rows[0]
      if (!original) {
        refuse('source_not_delivered', 'That evidence version is outside this session.')
      }
      plan = {
        source: {
          kind: 'media_version',
          evidence_id: request.evidence_id,
          version_id: version!.version_id,
          sha256: original!.sha256,
        },
        batchId: principal.batchId,
        jobId: principal.jobId,
        attemptId: principal.attemptId,
        versionId: version!.version_id,
        preview: preview!,
        region: request.region,
        examine: (principal.manifest.stage as string) === 'examine',
        stageInput: principal.manifest.schema_version === 'bench-intake-input/7',
      }
      const described = await evidenceDescription(client, principal.batchId, request.evidence_id)
      const note = described.rows[0]?.note?.trim()
      return ok(client, principal, {
        id: version!.version_id,
        pages: previews.rows.map(({ page: number, width, height }) => ({
          page: number,
          width,
          height,
        })),
        evidence_label: described.rows[0]?.label,
        ...(note ? { evidence_note: note } : {}),
      })
    },
  )
  // Without a store or a private crop cache the agent gets page sizes but no image.
  if (!plan || !authorized.result.ok || !context.store || (plan.region && !context.cropCacheDir)) {
    return authorized
  }
  const { preview, region, batchId, versionId } = plan

  const source = () => context.store!.read(preview.digest)

  const delivered = region
    ? await boundedImage(
        (
          await regionCropCache(context.cropCacheDir!).crop(
            { versionId: plan.versionId, page: preview.page },
            { kind: 'pixels', ...region },
            source,
          )
        ).bytes,
        region,
        AGENT_IMAGE_LONG_EDGE,
        region.width <= AGENT_IMAGE_LONG_EDGE && region.height <= AGENT_IMAGE_LONG_EDGE,
      )
    : plan.examine
      ? await boundedImage(await source(), preview, LEAD_PREVIEW_LONG_EDGE, true)
      : await boundedImage(
          await source(),
          preview,
          AGENT_IMAGE_LONG_EDGE,
          preview.width <= AGENT_IMAGE_LONG_EDGE && preview.height <= AGENT_IMAGE_LONG_EDGE,
        )
  // An image too large to send at any quality comes back as metadata, like an exhausted budget.
  // The budget is reserved before the final transaction, so concurrent fetches can't overspend.
  const image =
    delivered && reserveImageBudget(context, run, delivered.bytes.length) ? delivered : null
  const view: SessionPhotoViewDto | null = image
    ? {
        evidence_id: plan.source.evidence_id,
        version_id: versionId,
        page: preview.page,
        ...(region
          ? { region: { x: region.x, y: region.y, width: region.width, height: region.height } }
          : {}),
        delivered: {
          width: image.width,
          height: image.height,
          media_type: image.mediaType,
          sha256: sha256(image.bytes).toString('hex'),
        },
      }
    : null
  // A refusal or a known rollback sends nothing, so it releases the reservation. An unknown
  // commit keeps it: the view may exist for the withheld image.
  let finished: FinalFetchOutcome
  try {
    finished = await finishEvidenceFetch(
      context,
      token,
      { batchId, versionId, jobId: plan.jobId },
      view,
    )
  } catch (error) {
    if (image) {
      releaseImageBudget(context, run, image.bytes.length)
    }
    throw error
  }
  if (finished.kind === 'refused') {
    if (image) {
      releaseImageBudget(context, run, image.bytes.length)
    }
    return finished.output
  }
  if (finished.kind === 'uncertain') {
    return {
      result: {
        ok: false,
        error: 'outcome_uncertain',
        message:
          'The image was withheld because recording this view was not confirmed. Fetch it again if you still need it.',
        pending_inbox: finished.pending,
      },
    }
  }
  if (!image || !view) {
    return { result: { ...authorized.result, pending_inbox: finished.pending } }
  }
  // A `/7` citation needs the view's recorded release instead.
  if (!plan.stageInput) {
    recordMediaDelivery(context.deliveredMedia, plan.jobId, plan.versionId, {
      attemptId: plan.attemptId,
      page: preview.page,
    })
  }
  return {
    result: {
      ...authorized.result,
      pending_inbox: finished.pending,
      ...(plan.stageInput && finished.viewSeq ? { view_seq: finished.viewSeq } : {}),
      source: plan.source,
      delivered: {
        page: preview.page,
        width: image.width,
        height: image.height,
        scale: image.scale,
        ...(view.region ? { region: view.region } : {}),
        media_type: image.mediaType,
        sha256: view.delivered.sha256,
      },
    },
    images: [{ mediaType: image.mediaType, base64: image.bytes.toString('base64') }],
  }
}

/** The pages of one version each attempt's conversation was given, by attempt ID. */
export type DeliveredPages = Map<string, Set<number>>

/**
 * Media actually given to each job's session: version, then the pages each attempt was given.
 * Versions prove citations for the job; pages belong to the attempt that saw them, so a Start
 * fresh conversation, a new attempt of the same job, must fetch a page again to show it.
 */
export type DeliveredMedia = Map<string, Map<string, DeliveredPages>>

/** A delivered page and the attempt whose conversation was given it. */
export interface DeliveredPage {
  attemptId: string
  page: number
}

/** Records a delivered version and page. */
export function recordMediaDelivery(
  media: DeliveredMedia,
  job: string,
  version: string,
  delivered: DeliveredPage,
) {
  const versions = media.get(job) ?? new Map<string, DeliveredPages>()
  const attempts = versions.get(version) ?? new Map<string, Set<number>>()
  const pages = attempts.get(delivered.attemptId) ?? new Set<number>()
  pages.add(delivered.page)
  attempts.set(delivered.attemptId, pages)
  versions.set(version, attempts)
  media.set(job, versions)
}

/**
 * Only explicit inline delivery shares the 8 MiB run budget, because those bytes travel
 * in the provider request. The default is file delivery: the guest writes a path and the
 * model opens it with its own tool, so those bytes are not counted or withheld here.
 * One reply still has to fit the evidence frame.
 */
function imageBudgetApplies(context: SessionToolContext) {
  return context.evidenceDelivery === 'inline'
}

/** Reserves image bytes for a provider run; false when they would exceed its budget. */
function reserveImageBudget(context: SessionToolContext, run: string, bytes: number) {
  if (!imageBudgetApplies(context)) {
    return true
  }
  const used = context.imageBudget.get(run) ?? 0
  if (bytes > SESSION_IMAGE_BUDGET_BYTES - used) {
    return false
  }
  context.imageBudget.set(run, used + bytes)
  return true
}

function releaseImageBudget(context: SessionToolContext, run: string, bytes: number) {
  if (!imageBudgetApplies(context)) {
    return
  }
  const remaining = (context.imageBudget.get(run) ?? 0) - bytes
  if (remaining > 0) {
    context.imageBudget.set(run, remaining)
  } else {
    context.imageBudget.delete(run)
  }
}

type FinalFetchOutcome =
  | { kind: 'committed'; pending: number; viewSeq: string | null }
  | { kind: 'refused'; output: SessionToolOutput }
  | { kind: 'uncertain'; pending: number }

/**
 * The fetch's final decision, after the read and encoding: the session may have ended, or the
 * operator removed the evidence, meanwhile. Under the batch, job, attempt and session locks it
 * re-checks what every tool call checks and records the view, so a removal, revocation,
 * cancellation or supersession either commits first and refuses the fetch or waits for it.
 */
async function finishEvidenceFetch(
  context: SessionToolContext,
  token: string,
  target: { batchId: string; versionId: string; jobId: string },
  view: SessionPhotoViewDto | null,
): Promise<FinalFetchOutcome> {
  // Set once the transaction's work has returned: a throw after it came from COMMIT, whose
  // outcome is unknown; a throw before it rolled back.
  let workReturned = false
  let pendingBeforeCommit = 0
  let viewSeq: string | null = null
  try {
    const pending = await transaction(context.pool, async (client) => {
      const resolved =
        (await resolveSessionCapability(client, token)) ??
        refuse('capability_refused', 'This session capability is not valid.')
      // A lot group's image is sent only while the lot it was fetched for is still held.
      const found =
        principalForLot(
          resolved,
          resolved.lots?.find((lot) => lot.jobId === target.jobId)?.lotId,
        ) ?? refuse('capability_refused', 'This session no longer serves that lot.')
      const streamId = await shareBatchStream(client, found.batchId)
      await requireRunningSession(client, token, found)
      await requireLiveMediaLot(client, found)
      if (
        !(await deliverableVersions(client, found)).some(
          (item) => item.version_id === target.versionId,
        )
      ) {
        refuse('source_not_delivered', 'That evidence is outside this lot’s scope.')
      }
      await refuseRemovedVersions(client, target.batchId, [target.versionId])
      if (view) {
        const seq = await appendSessionOutbox(client, found.attemptId, {
          kind: 'photo_view',
          payload: view,
        })
        viewSeq = seq.toString()
        await appendEvent(client, streamId, 'session_changed', {
          batch_id: found.batchId,
        })
      }
      const count = await principalPending(client, found)
      pendingBeforeCommit = count
      workReturned = true
      return count
    })
    return { kind: 'committed', pending, viewSeq }
  } catch (error) {
    // The fetch doesn't touch the inbox or its cursor, so the count read before COMMIT holds.
    if (workReturned && view) {
      return { kind: 'uncertain', pending: pendingBeforeCommit }
    }
    if (error instanceof ToolRefusal) {
      return { kind: 'refused', output: await refusalOutput(context, token, error) }
    }
    throw error
  }
}

export interface SessionToolOutput {
  result: SessionToolResultDto
  images?: { mediaType: string; base64: string }[]
}

/** Listing the issues can compile a large validator, so it waits until the transaction ends. */
function validated<T>(name: Parameters<typeof validate>[0], value: unknown): T {
  if (!conforms(name, value)) {
    throw new ToolRefusal(
      'validation_failed',
      `Arguments do not match ${name}. Correct the listed fields and retry.`,
      () => validationIssues(name, value),
    )
  }
  return value as T
}

async function batchStream(client: PoolClient, batchId: string) {
  const rows = await captureBatchStream(client, batchId)
  return rows[0].streamId
}

/** Takes the batch row's share lock, first in the global lock order, and returns its stream. */
async function shareBatchStream(client: PoolClient, batchId: string) {
  const rows = await lockBatchStreamShared(client, batchId)
  return rows[0].streamId
}

type LockedCapture = Awaited<ReturnType<typeof lockCaptureForInputSettlement>>

const subjectIdPattern = new RegExp(Id.pattern!)

/** Resolve a grouped publication's subject, retaining schema diagnostics for malformed arguments. */
function publicationLot(
  principal: SessionPrincipal,
  args: unknown,
  tool: 'propose' | 'propose_images' | 'ask',
) {
  if (!principal.group) {
    return undefined
  }
  const envelope = args as { subject_id?: unknown; proposal?: { subject_id?: unknown } } | null
  const subject = tool === 'ask' ? envelope?.subject_id : envelope?.proposal?.subject_id
  if (typeof subject !== 'string' || !subjectIdPattern.test(subject)) {
    throw new ToolRefusal('validation_failed', 'Choose the lot this call is about.', [
      {
        path: tool === 'ask' ? '/subject_id' : '/proposal/subject_id',
        rule: subject === undefined ? 'required' : 'schema',
        reason: 'Name one lot from this session’s brief.',
      },
    ])
  }
  return subject
}

/** Validate the media request once, after authenticating and before resolving its lot. */
function withMediaSession<T extends { lot_id?: string }>(
  context: SessionToolContext,
  token: string,
  schema: Parameters<typeof validate>[0],
  args: unknown,
  work: (
    client: PoolClient,
    principal: SessionPrincipal,
    request: T,
  ) => Promise<SessionToolOutput['result']>,
) {
  let request: T
  return withSession(
    context,
    token,
    {
      capture: false,
      lot: (principal, client) => {
        request = validated<T>(schema, args)
        return lotForEvidence(client, principal, request)
      },
    },
    (client, principal) => work(client, principal, request),
  )
}

/**
 * The group lot whose sealed media holds every evidence version an evidence or image tool's
 * arguments name. Shared media requires an explicit lot. A call naming versions of no one lot
 * is refused, since a lot's tools read only its own scope.
 */
async function lotForEvidence(
  client: PoolClient,
  principal: SessionPrincipal,
  args: { lot_id?: string },
) {
  const evidence = new Set<string>()
  const versions = new Set<string>()

  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }
    if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        if (key === 'evidence_id' && typeof inner === 'string') {
          evidence.add(inner)
        } else if (
          (key === 'version_id' || key === 'source_version_id') &&
          typeof inner === 'string'
        ) {
          versions.add(inner)
        } else {
          visit(inner)
        }
      }
    }
  }

  const requested = args.lot_id
  if (!principal.group) {
    if (requested !== undefined && requested !== principal.subjectId) {
      refuse('validation_failed', 'That lot is outside this session’s scope.')
    }
    return undefined
  }
  if (requested !== undefined && !principal.lots?.some((lot) => lot.lotId === requested)) {
    refuse('validation_failed', 'That lot is no longer served by this session.')
  }
  visit(args)
  let selected: string | undefined
  for (const lot of principal.lots ?? []) {
    if (requested !== undefined && requested !== lot.lotId) {
      continue
    }
    const scope = await deliverableVersions(client, principalForLot(principal, lot.lotId)!)
    if (
      [...versions].every((id) => scope.some((item) => item.version_id === id)) &&
      [...evidence].every((id) => scope.some((item) => item.evidence_id === id))
    ) {
      if (selected !== undefined) {
        refuse('validation_failed', 'Several lots share this media. Pass lot_id to choose one.')
      }
      selected = lot.lotId
    }
  }
  return (
    selected ?? refuse('source_not_delivered', 'No selected lot holds all the requested media.')
  )
}

/**
 * Runs one tool call in its own transaction, under the same locks as session lifecycle changes:
 * capture (when publishing), then job and attempt, then the session row. The capability and the
 * running state are checked again under those locks, so a call racing a revoke, cancel or
 * settlement is refused with no change.
 */
async function withSession(
  context: SessionToolContext,
  token: string,
  options: {
    capture: boolean
    leadWriter?: boolean
    batchShare?: boolean
    /** The lot a call is about, for a lot group's session, which then acts as that lot. */
    lot?: (
      principal: SessionPrincipal,
      client: PoolClient,
    ) => string | null | undefined | Promise<string | undefined>
  },
  work: (
    client: PoolClient,
    principal: SessionPrincipal,
    capture: LockedCapture | undefined,
    writer: boolean,
  ) => Promise<SessionToolOutput['result'] | SessionToolOutput>,
): Promise<SessionToolOutput> {
  try {
    // The Examine lead session's results can queue its lots' successors, which only the
    // agent_writer role may create; every other session writes as the runner.
    let writer = false
    if (options.leadWriter && context.writerPool) {
      const found = await resolveSessionCapability(context.pool, token)
      writer = found !== undefined && found !== null && found.subjectId === null
    }
    return await transaction(writer ? context.writerPool! : context.pool, async (client) => {
      const resolved =
        (await resolveSessionCapability(client, token)) ??
        refuse('capability_refused', 'This session capability is not valid.')
      // A lot group's session acts as the lot a call names; one it doesn't serve is refused.
      const found =
        (options.lot ? principalForLot(resolved, await options.lot(resolved, client)) : resolved) ??
        refuse(
          'validation_failed',
          'That lot isn’t one this session serves now; work only on the lots in your brief.',
        )
      const capture = options.capture
        ? await lockCaptureForInputSettlement(client, context.config, found.batchId)
        : undefined
      // Before the job, as everywhere: orders a read against an ungroup's withdrawal.
      if (options.batchShare && !capture) {
        await lockInboxBatch(client, found.lineageId!)
      }
      await requireRunningSession(client, token, found)
      if (capture?.snapshot.archived) {
        refuse('session_not_running', 'This session can no longer publish results.')
      }
      const output = await work(client, found, capture, writer)
      return 'result' in output ? output : { result: output }
    })
  } catch (error) {
    if (!(error instanceof ToolRefusal)) {
      throw error
    }
    return refusalOutput(context, token, error)
  }
}

/**
 * Locks the job, attempt and session rows, after any capture or batch lock, and refuses unless
 * the capability is still the running session's and its attempt is running and current.
 */
async function requireRunningSession(client: PoolClient, token: string, found: SessionPrincipal) {
  const { job, attempt } = await lockProcessingAttempt(client, found.jobId, found.attemptId)
  // A lot group's session: as a lot, that lot must still be its active member; as the group, any.
  const current = found.group
    ? await groupLotCurrent(client, found.attemptId, 'lotScoped' in found ? found.jobId : null)
    : job.current_attempt_id === attempt.id
  const live = await lockRunningSession(client, found.attemptId, capabilityDigest(token))
  if (!live.length || attempt.state !== 'running' || !current) {
    refuse('capability_refused', 'This session capability is not valid.')
  }
}

/** Pending items for a session: its lineage's, or for a lot group every lot it can work on. */
async function principalPending(client: PoolClient, principal: SessionPrincipal) {
  return principal.group
    ? groupPendingInbox(client, principal.group, true)
    : pendingSessionInbox(client, principal.lineageId!)
}

/** Whether a group's attempt still holds the lot (or, with none named, any lot) as current. */
async function groupLotCurrent(client: PoolClient, attemptId: string, jobId: string | null) {
  const rows = await currentMember(client, attemptId, jobId)
  return (rows.rowCount ?? 0) > 0
}

/** A refused call's typed result, with the pending inbox read after its rollback. */
async function refusalOutput(
  context: SessionToolContext,
  token: string,
  error: ToolRefusal,
): Promise<SessionToolOutput> {
  const issues = error.listIssues()
  const pending = await transaction(context.pool, async (client) => {
    const principal = await resolveSessionCapability(client, token)
    return principal ? principalPending(client, principal) : 0
  })
  return {
    result: {
      ok: false,
      error: error.code,
      message: error.message,
      pending_inbox: pending,
      ...(issues ? { issues } : {}),
    },
  }
}

/**
 * Queues a stable identity's successors. A successor input over capacity (its brief past the
 * page bounds) is refused with its cause, and the whole proposal rolls back with it.
 */
async function queueSuccessors(queue: () => Promise<unknown>) {
  try {
    await queue()
  } catch (error) {
    if (error instanceof ProcessingError && error.code === 'processing_input_capacity') {
      refuse(
        'capacity_reached',
        'The lot’s Research and Images inputs would be over capacity, so this proposal was not published. Tell the operator.',
      )
    }
    throw error
  }
}

/** Whether a capability names a running `/7` session, which reads a brief. */
async function hasBrief(context: SessionToolContext, token: string) {
  const found = await resolveSessionCapability(context.pool, token)
  return found?.manifest.schema_version === 'bench-intake-input/7'
}

/**
 * A brief read in one repeatable-read snapshot, so a current view never mixes two revisions. It
 * takes no row locks, which a repeatable-read transaction could fail on, and writes nothing; it
 * checks that the capability names a running session whose attempt is running and current. A
 * read that starts a current view keeps it afterwards, in its own transaction.
 */
async function withBriefRead(
  context: SessionToolContext,
  token: string,
  work: (
    client: PoolClient,
    principal: SessionPrincipal,
  ) => Promise<{ result: SessionToolOutput['result']; read: BriefRead }>,
): Promise<SessionToolOutput> {
  try {
    const read = await transaction(context.pool, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
      const found =
        (await resolveSessionCapability(client, token)) ??
        refuse('capability_refused', 'This session capability is not valid.')
      const current = await runningCurrentAttempt(client, found.attemptId)
      if (!current.rowCount) {
        refuse('capability_refused', 'This session capability is not valid.')
      }
      return { ...(await work(client, found)), attemptId: found.attemptId }
    })
    // Kept after the snapshot commits, so the page's token names a view that is kept.
    await retainBriefView(context.pool, read.attemptId, read.read)
    return { result: read.result }
  } catch (error) {
    if (!(error instanceof ToolRefusal)) {
      throw error
    }
    return refusalOutput(context, token, error)
  }
}

/**
 * Lot-forming tools: Examine lead session only, on the `agent_writer` pool. Capture is locked
 * first, then job and attempt; every session change locks those too, so a plain read of the
 * session row under them is current.
 */
async function withLeadSession(
  context: SessionToolContext,
  token: string,
  work: (client: PoolClient, principal: SessionPrincipal) => Promise<LotFormingResult>,
): Promise<SessionToolOutput> {
  try {
    const found =
      (await resolveSessionCapability(context.pool, token)) ??
      refuse('capability_refused', 'This session capability is not valid.')
    // The column's TypeScript type predates the Examine stage.
    if ((found.stage as string) !== 'examine' || found.subjectId !== null) {
      refuse('tool_not_allowed', 'Only the batch Examine lead session can form lots.')
    }
    const pool =
      context.writerPool ?? refuse('tool_not_allowed', 'This worker cannot write capture state.')
    return await transaction(pool, async (client) => {
      try {
        await lockCaptureForAgentWrite(client, context.config, found.batchId)
      } catch (error) {
        if (error instanceof CaptureError && error.code === 'batch_archived') {
          refuse('session_not_running', 'This session can no longer publish results.')
        }
        throw error
      }
      const { job, attempt } = await lockProcessingAttempt(client, found.jobId, found.attemptId)
      const live = await selectRunningSession(client, found.attemptId, capabilityDigest(token))
      if (!live.length || attempt.state !== 'running' || job.current_attempt_id !== attempt.id) {
        refuse('capability_refused', 'This session capability is not valid.')
      }
      let result: LotFormingResult
      try {
        result = await work(client, found)
      } catch (error) {
        if (error instanceof CaptureError) {
          if (error.code === 'media_evidence_removed') {
            refuse('media_evidence_removed', 'That evidence was deleted by the operator.')
          }
          if (error.code === 'capture_capacity') {
            refuse('capacity_reached', 'This batch has reached its limit of lots or observations.')
          }
          refuse('validation_failed', `The capture change was refused: ${error.code}.`)
        }
        throw error
      }
      const pending = await principalPending(client, found)
      if (!result.ok) {
        return {
          result: {
            ok: false,
            error: 'stale',
            message: 'Rows changed after base_revision; re-read and re-plan.',
            pending_inbox: pending,
            revision: result.revision,
            conflicts: result.conflicts,
          },
        }
      }
      return {
        result: {
          ok: true,
          pending_inbox: pending,
          revision: result.revision,
          id: result.id,
          suggested: result.suggested,
          ...(result.partSubjectId ? { part_subject_id: result.partSubjectId } : {}),
        },
      }
    })
  } catch (error) {
    if (!(error instanceof ToolRefusal)) {
      throw error
    }
    return refusalOutput(context, token, error)
  }
}

async function ok(client: PoolClient, principal: SessionPrincipal, extra: object = {}) {
  return {
    ok: true as const,
    pending_inbox: await principalPending(client, principal),
    ...extra,
  }
}

async function refuseRemovedVersions(
  client: PoolClient,
  batchId: string,
  versionIds: readonly string[],
) {
  if ((await removedVersionIds(client, batchId, versionIds)).size) {
    refuse('media_evidence_removed', 'That evidence was deleted by the operator.')
  }
}

/**
 * A proposal can't rely on deleted evidence, even evidence delivered before it was deleted: a
 * cited version, an observation on one, or an evidence note of a deleted item.
 */
async function refuseRemovedSources(
  client: PoolClient,
  batchId: string,
  sources: readonly (
    ProcessingSourceDto | WebPageSourceDto | ProcessingRelianceDto['sources'][number]
  )[],
) {
  const versions: string[] = []
  const observations: string[] = []
  const notes: string[] = []
  for (const source of sources) {
    if (source.kind === 'media_version') {
      versions.push(source.version_id)
    } else if (source.kind === 'evidence_observation') {
      observations.push(source.evidence_observation_id)
    } else if (source.kind === 'note') {
      notes.push(source.note_id)
    }
  }
  const removed = await selectRemovedSources(client, batchId, versions, observations, notes)
  if (removed.rowCount) {
    refuse(
      'media_evidence_removed',
      'A cited source was deleted by the operator; cite current evidence.',
    )
  }
}

/**
 * A `/7` session publishes its stage's typed output, refused as correctable when its kind or a
 * field isn't its stage's or its mode's; earlier sessions publish `/5` or `/6`.
 */
function publishedProposal(
  principal: SessionPrincipal,
  args: unknown,
  current: SealedMatchDto | undefined,
): RetainedSessionProposalDto {
  if (principal.manifest.schema_version !== 'bench-intake-input/7') {
    return validated<{ proposal: SessionProposalDto }>('SessionProposeArgs', args).proposal
  }
  const given = args !== null && typeof args === 'object' ? (args as { proposal?: unknown }) : {}
  const foreign = foreignFieldRefusal(given.proposal)
  if (foreign) {
    throw foreign
  }
  const { proposal } = validated<SessionStageProposeArgsDto>('SessionStageProposeArgs', args)
  refuseUnstorableText(proposal, '/proposal')
  const refusal = stageOutputRefusal(principal.manifest, proposal, current)
  if (refusal) {
    throw refusal
  }
  const issues = examineRecordIssues(proposal)
  if (issues.length) {
    throw new ToolRefusal(
      'validation_failed',
      'Give question material for each Low or undetermined field, and give a field or say it is undetermined, not both.',
      issues,
    )
  }
  return proposal
}

/** An Images session's `images/1`, refused unless this is a `/7` Images session. */
function imagesProposal(
  principal: SessionPrincipal,
  args: unknown,
  current: SealedMatchDto | undefined,
): ImagesProposalDto {
  if (
    principal.manifest.schema_version !== 'bench-intake-input/7' ||
    principal.manifest.stage !== 'images'
  ) {
    refuse('tool_not_allowed', 'Only an Images session proposes images.')
  }
  const { proposal } = validated<SessionProposeImagesArgsDto>('SessionProposeImagesArgs', args)
  refuseUnstorableText(proposal, '/proposal')
  refuseRepeatedRecipes(proposal)
  refuseUncitedRecipeSources(proposal)
  const refusal = stageOutputRefusal(principal.manifest as ProcessingInputV7Dto, proposal, current)
  if (refusal) {
    throw refusal
  }
  return proposal
}

/**
 * Keeps what a `/7` research/1 or images/1 was published under: the lot's Match outcome revision,
 * as the session works under it, and the lot's identity revision then.
 */
async function recordPublishedUnder(
  client: PoolClient,
  principal: SessionPrincipal,
  proposal: RetainedSessionProposalDto,
  proposalId: string,
) {
  const pinned = proposal.schema_version === 'research/1' || proposal.schema_version === 'images/1'
  const row = pinned ? await readMatch(client, proposal.subject_id) : undefined
  const outcome = (await currentMatch(client, principal))?.outcome?.revision
  if (!row || !outcome) {
    return
  }
  await addProposalMatch(
    client,
    proposalId,
    proposal.subject_id,
    outcome,
    row.identityRevision.toString(),
  )
}

/** The Match mode a `/7` lot session works in now: the one it last acknowledged, else sealed. */
async function currentMatch(client: PoolClient, principal: SessionPrincipal) {
  const manifest = principal.manifest
  if (manifest.schema_version !== 'bench-intake-input/7' || !('match' in manifest)) {
    return undefined
  }
  return effectiveMatch(
    client,
    principal.attemptId,
    manifest.match,
    manifest.subject_id ?? undefined,
  )
}

/**
 * A `/7` Research or Images session publishes nothing for a lot Match holds (a question, a
 * pending search or amendment, or a stage the outcome skips or holds): it stops work on the lot
 * until its mode arrives. A lot Match has never seen is left to the claim gate.
 */
async function refuseHeldLot(
  client: PoolClient,
  principal: SessionPrincipal,
  proposal: RetainedSessionProposalDto,
) {
  const manifest = principal.manifest
  const lotStage = manifest.stage === 'research' || manifest.stage === 'images'
  if (
    manifest.schema_version !== 'bench-intake-input/7' ||
    principal.subjectId === null ||
    !lotStage
  ) {
    return
  }
  const row = await readMatch(client, principal.subjectId)
  if (!row) {
    return
  }
  // An amendment may land while a search is in flight: it replaces that search. While the
  // operator is asked, or the lot is held, it waits like any other work.
  if (proposal.schema_version === 'research-identity/1') {
    if (row.state === 'question' || row.state === 'held') {
      refuse(
        'stale',
        'Match holds this lot until the operator decides. Stop work on it; a match item in your inbox will give your mode.',
      )
    }
    return
  }
  const gate = await matchGate(
    client,
    principal.subjectId,
    manifest.stage as MatchStage,
    'match' in manifest ? manifest.match : undefined,
    { attemptId: principal.attemptId, lineageId: principal.jobId },
  )
  // Work under an earlier outcome goes stale when its mode changes; what stops it here is the
  // lot being held, its identity having moved on, or Capture having rebound it.
  if (gate.allowed || gate.reason === 'outcome_changed') {
    return
  }
  refuse(
    'stale',
    gate.reason === 'searching'
      ? 'Match is applying your last proposal or searching this lot. Stop work on it until a match item in your inbox gives your mode, then read_inbox again.'
      : 'Match holds this lot until the operator decides or a new search settles. Stop work on it; a match item in your inbox will give your mode.',
  )
}

type ImagesProposalDto = SessionProposeImagesArgsDto['proposal']

/**
 * Every recipe's photo must be in the lot's scope now, not only once delivered: a photo moved to
 * another lot can't be proposed for this one.
 */
async function requireLotScope(
  client: PoolClient,
  batchId: string,
  lotId: string,
  pages: ToolPage[],
  pageOf: number[],
) {
  const inScope = await lotEvidenceIds(client, batchId, lotId)
  for (const [index, pageIndex] of pageOf.entries()) {
    if (!inScope.has(pages[pageIndex].evidenceId)) {
      throw new ToolRefusal(
        'source_not_delivered',
        'A recipe names a photo that is no longer in this lot.',
        [
          {
            path: `/proposal/images/${index}/recipe/source_version_id`,
            rule: 'lot_scope',
            reason: 'The photo is not in this lot now.',
          },
        ],
      )
    }
  }
}

/**
 * Each recipe's photo must be one of the proposal's cited sources, so removing that photo stales
 * the proposal as removing any cited source does.
 */
function refuseUncitedRecipeSources(proposal: ImagesProposalDto) {
  const cited = new Set(
    proposal.sources.flatMap((source) =>
      source.kind === 'media_version' ? [source.version_id] : [],
    ),
  )
  for (const [index, image] of proposal.images.entries()) {
    if (!cited.has(image.recipe.source_version_id)) {
      throw new ToolRefusal(
        'validation_failed',
        'Cite each crop’s photo in the proposal’s sources.',
        [
          {
            path: `/proposal/images/${index}/recipe/source_version_id`,
            rule: 'cited',
            reason: 'Add this photo’s fetch_evidence source to sources.',
          },
        ],
      )
    }
  }
}

/** Two crops with the same recipe would be one derived crop, which can't take two places. */
function refuseRepeatedRecipes(proposal: ImagesProposalDto) {
  const seen = new Set<string>()
  for (const [index, image] of proposal.images.entries()) {
    const digest = figureRecipeDigest(image.recipe).toString('hex')
    if (seen.has(digest)) {
      throw new ToolRefusal(
        'validation_failed',
        'Two crops have the same recipe; propose it once.',
        [
          {
            path: `/proposal/images/${index}/recipe`,
            rule: 'unique',
            reason: 'An earlier crop has this recipe.',
          },
        ],
      )
    }
    seen.add(digest)
  }
}

/**
 * Keeps each crop of a published `images/1` in order, and queues the app's rendering of each for
 * the Images step: the decoder's `render_view` with recipe `/2`'s light step, as derivation uses.
 */
async function storeProposalImages(
  client: PoolClient,
  batchId: string,
  proposalId: string,
  proposal: ImagesProposalDto,
) {
  for (const [index, image] of proposal.images.entries()) {
    await addProposalImage(
      client,
      proposalId,
      index + 1,
      batchId,
      image.recipe.source_version_id,
      image.recipe.page,
      figureRecipeDigest(image.recipe),
    )
  }
  await enqueueFigureRenders(
    client,
    batchId,
    proposal.images.map((image) => ({ recipe: image.recipe })),
  )
}

/**
 * A `/7` identity retires the lot's earlier ones, so it can't rely on one of them, or on anything
 * built on one: it would be current, and queue successors, while resting on what it made stale.
 */
async function refuseRelyingOnRetired(
  client: PoolClient,
  principal: SessionPrincipal,
  proposal: RetainedSessionProposalDto,
  proposalId: string,
) {
  const identity =
    principal.manifest.schema_version === 'bench-intake-input/7' &&
    proposal.schema_version === 'examine-identity/2' &&
    proposal.relies_on.fields.includes('identity')
  if (!identity) {
    return
  }
  // What retiring the lot's earlier identities would make stale, at any depth.
  const earlier = new Set(
    await builtOn(
      client,
      principal.batchId,
      await earlierIdentities(client, principal.batchId, proposal.subject_id, proposalId),
    ),
  )
  const index = proposal.relies_on.sources.findIndex(
    (source) => source.kind === 'proposal' && earlier.has(source.proposal_id),
  )
  if (index >= 0) {
    const reason = 'Rely on the evidence, not on the identity this one replaces.'
    throw new ToolRefusal(
      'validation_failed',
      `This identity replaces the one it relies on. ${reason}`,
      [{ path: `/proposal/relies_on/sources/${index}`, rule: 'not_allowed', reason }],
    )
  }
}

async function proposalStale(client: PoolClient, proposalId: string) {
  const rows = await proposalStaleRow(client, proposalId)
  return Boolean(rows.rowCount)
}

/**
 * A typed output's text goes into PostgreSQL text and jsonb, which refuse NUL and unpaired
 * surrogates the schema admits; the first such string is refused by its path.
 */
function refuseUnstorableText(value: unknown, path: string): void {
  if (typeof value === 'string') {
    if (!storableText(value)) {
      const reason = 'Text must not hold NUL or unpaired surrogates.'
      throw new ToolRefusal(
        'validation_failed',
        `${path} holds a character that can't be stored.`,
        [{ path, rule: 'schema', reason }],
      )
    }
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => refuseUnstorableText(item, `${path}/${index}`))
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      refuseUnstorableText(item, `${path}/${key}`)
    }
  }
}

/** The quantity a `/7` lead's facts record gives, which becomes the lot's estimate. */
function leadEstimate(principal: SessionPrincipal, proposal: RetainedSessionProposalDto) {
  if (principal.subjectId !== null || proposal.schema_version !== 'examine-facts/1') {
    return undefined
  }
  const quantity = proposal.quantity
  return quantity && 'value' in quantity
    ? { value: quantity.value, basis: quantity.basis }
    : undefined
}

/** Under `/7` a lot's estimate is Examine's typed output's, so `propose_lot` takes none. */
function refuseStageEstimate(principal: SessionPrincipal, input: ProposeLotArgsDto) {
  if (principal.manifest.schema_version !== 'bench-intake-input/7') {
    return
  }
  const given = (['estimated_quantity', 'quantity_basis'] as const).filter(
    (field) => input[field] !== undefined,
  )
  if (!given.length) {
    return
  }
  const reason = 'Give the estimate as the quantity of the lot’s examine-facts/1.'
  throw new ToolRefusal(
    'validation_failed',
    `propose_lot takes no ${given.join(' or ')} in this session. Retry without it, then publish the estimate as the quantity of the lot's examine-facts/1.`,
    given.map((field) => ({ path: `/${field}`, rule: 'not_allowed', reason })),
  )
}

/**
 * The contract's pattern bounds a web page URL's scheme, length and authority; the URL parser
 * also has to accept it as an absolute http(s) URL with a host and no credentials.
 */
function refuseUnacceptedWebPages(proposal: Pick<RetainedSessionProposalDto, 'sources'>) {
  proposal.sources.forEach((source, index) => {
    if (source.kind === 'web_page' && !webPageUrlAccepted(source.url)) {
      throw new ToolRefusal(
        'validation_failed',
        'A web page source must be an absolute http or https URL without credentials.',
        [
          {
            path: `/proposal/sources/${index}/url`,
            rule: 'format',
            reason: 'Use an absolute http or https URL without credentials.',
          },
        ],
      )
    }
  })
}

/**
 * The pages of each version this session was given. A `/7` session's are the views whose release
 * was recorded on its current attempt, which a worker restart keeps; an earlier session's are what
 * this worker delivered to its job, with the pages its current attempt was shown.
 */
async function deliveredPages(
  client: PoolClient,
  context: SessionToolContext,
  principal: SessionPrincipal,
): Promise<Map<string, Set<number>>> {
  if (principal.manifest.schema_version === 'bench-intake-input/7') {
    return releasedPages(client, principal.attemptId)
  }
  const versions = context.deliveredMedia.get(principal.jobId) ?? new Map<string, DeliveredPages>()
  return new Map(
    [...versions].map(([version, attempts]) => [
      version,
      attempts.get(principal.attemptId) ?? new Set<number>(),
    ]),
  )
}

/**
 * Whether a cited note or media version was delivered to this session: a version counts once the
 * session fetched it, and manifest membership decides how its evidence and digest are checked.
 * Proposals and question figures share it.
 */
export async function deliveredSourcePredicate(
  client: PoolClient,
  context: SessionToolContext,
  principal: SessionPrincipal,
) {
  const manifest = principal.manifest
  const inManifest = deliveredSourceCheck({
    batchId: manifest.batch_id,
    notes: manifest.notes,
    media: manifest.media,
  })
  const fetched = new Set((await deliveredPages(client, context, principal)).keys())

  const manifestVersions = new Set(
    decodeMediaInputs(
      Buffer.from(manifest.media.manifest, 'utf8'),
      Buffer.from(manifest.media.sha256, 'hex'),
    ).versions.map((item) => item.versionId),
  )

  // A version from an evidence notice is outside the manifest: fetching it delivered it, and a
  // citation must still name its own evidence and digest.
  // In a lot group the attempt's views are shared, so a lot may cite only a version its own
  // evidence notices gave it.
  const lotNoticed = principal.group
    ? new Set(
        (await selectEvidenceVersions(client, principal.lineageId)).rows.map(
          (row) => row.version_id,
        ),
      )
    : undefined
  const noticed = [...fetched].filter(
    (id) => !manifestVersions.has(id) && (!lotNoticed || lotNoticed.has(id)),
  )
  const actual = new Map(
    noticed.length
      ? (await versionDigests(client, principal.batchId, noticed)).rows.map((row) => [row.id, row])
      : [],
  )

  const delivered = (source: ProcessingSourceDto | ProcessingMediaSourceDto) => {
    if (source.kind === 'note') {
      return inManifest(source)
    }
    if (!fetched.has(source.version_id)) {
      return false
    }
    if (manifestVersions.has(source.version_id)) {
      return inManifest(source)
    }
    const version = actual.get(source.version_id)
    return version?.evidence_id === source.evidence_id && version.sha256 === source.sha256
  }

  return delivered
}

/**
 * Every citation must come from what this session was given: notes from its opening manifest,
 * media it actually fetched, inbox items of its lineage, and proposals pinned for it or its own.
 */
async function requireDeliveredSources(
  client: PoolClient,
  context: SessionToolContext,
  principal: SessionPrincipal,
  proposal: RetainedSessionProposalDto,
) {
  const manifest = principal.manifest
  const delivered = await deliveredSourcePredicate(client, context, principal)
  for (const source of proposalCitations(proposal)) {
    // An agent-reported web page is the one source the app never delivers.
    if (source.kind === 'web_page') {
      continue
    }
    if (!delivered(source)) {
      refuse('source_not_delivered', 'A cited source was not delivered to this session.')
    }
  }
  for (const source of proposal.relies_on.sources) {
    if (source.kind === 'note' || source.kind === 'media_version') {
      if (!delivered(source)) {
        refuse('source_not_delivered', 'A relied-on source was not delivered to this session.')
      }
    } else if (source.kind === 'inbox_item') {
      if (!(await sessionInboxItem(client, principal.lineageId!, source.inbox_item_id))) {
        refuse('source_not_delivered', 'A relied-on inbox item does not belong to this session.')
      }
    } else if (source.kind === 'proposal') {
      const rows = await proposalJobId(client, source.proposal_id)
      const own = rows[0]?.jobId === principal.jobId
      if (!own && !manifest.pinned_proposal_ids.includes(source.proposal_id)) {
        refuse('source_not_delivered', 'A relied-on proposal was not delivered to this session.')
      }
    } else if (source.kind === 'observation_set') {
      // The lead session may rely on any lot of its batch; a lot session on its own lot only.
      const lots = await lotInBatch(client, source.lot_id, principal.batchId)
      if (
        !lots.rowCount ||
        (principal.subjectId !== null && source.lot_id !== principal.subjectId)
      ) {
        refuse('source_not_delivered', 'A relied-on lot does not belong to this session.')
      }
    } else {
      // An observation of the batch; a lot session sees only its lot's members.
      const rows =
        principal.subjectId === null
          ? await observationInBatch(client, source.evidence_observation_id, principal.batchId)
          : await activeLotMember(
              client,
              source.evidence_observation_id,
              principal.batchId,
              principal.subjectId,
            )
      if (!rows.rowCount) {
        refuse('source_not_delivered', 'A relied-on observation was not delivered to this session.')
      }
    }
  }
}

/**
 * A `/7` proposal relies only on what is current: no proposal already stale, every observation
 * active and at the revision it cites (not one the operator has corrected since the session read it), and every
 * lot's observation set at the version it cites. Anything else is refused as stale, so the
 * session reads its brief again and cites the current facts. Earlier inputs keep accepting such a
 * proposal, as before.
 */
async function requireCurrentReliance(
  client: PoolClient,
  principal: SessionPrincipal,
  proposal: RetainedSessionProposalDto,
) {
  // TODO(#386): a `/6` proposal citing a moved lot set is kept, then marked stale, not refused.
  if (principal.manifest.schema_version !== 'bench-intake-input/7') {
    return
  }
  const proposals: string[] = []
  const observations: { id: string; revision: string }[] = []
  const sets: { lot: string; version: string }[] = []
  for (const source of proposal.relies_on.sources) {
    if (source.kind === 'proposal') {
      proposals.push(source.proposal_id)
    } else if (source.kind === 'evidence_observation') {
      observations.push({ id: source.evidence_observation_id, revision: source.revision })
    } else if (source.kind === 'observation_set') {
      sets.push({ lot: source.lot_id, version: source.version })
    }
  }
  // Stale, or resting on an identity whose lot no longer matches Capture, at any depth.
  if (proposals.length && (await notCurrent(client, proposals)).size) {
    refuse('stale', 'A relied-on proposal is no longer current; read your brief again and revise.')
  }
  // Or published under a Match outcome, identity or binding its lot has moved on from.
  if (proposals.length && (await reliesOnMovedOutcome(client, proposals))) {
    refuse('stale', 'A relied-on proposal was published under an earlier Match outcome; revise it.')
  }
  // A suggestion isn't Capture's yet and may be dismissed, so only an active observation is current.
  const changed = await changedObservation(
    client,
    observations.map((item) => item.id),
    observations.map((item) => item.revision),
  )
  if (changed.rowCount) {
    refuse(
      'stale',
      'A relied-on observation is not active at the revision cited; read your brief again and cite its current revision.',
    )
  }
  const moved = await movedLot(
    client,
    sets.map((item) => item.lot),
    sets.map((item) => item.version),
  )
  // Notes it relies on, and notes it cites anywhere in its value.
  const notes = [...proposal.relies_on.sources, ...proposalCitations(proposal)].flatMap((source) =>
    source.kind === 'note' ? [source.note_id] : [],
  )
  const replaced = await selectReplacedNote(client, notes)
  if (replaced.rowCount) {
    refuse(
      'stale',
      'A relied-on note was replaced; read your brief again and cite the current note.',
    )
  }
  const retired = await anyLotRetired(
    client,
    sets.map((item) => item.lot),
  )
  if (retired.rowCount) {
    refuse('stale', 'A relied-on lot was retired; read your brief again and cite current lots.')
  }
  if (moved.rowCount) {
    refuse(
      'stale',
      'A relied-on lot’s observations are not at the version cited; read your brief again and cite its current observation set.',
    )
  }
}

/** Whether an Examine identity says what the item is: anything beyond its markings. */
function carriesIdentity(
  proposal: Extract<RetainedSessionProposalDto, { schema_version: 'examine-identity/2' }>,
) {
  return (
    proposal.candidates.length > 0 ||
    [proposal.maker, proposal.nsn, proposal.match_notes].some((value) => value !== undefined)
  )
}

/** Whether a proposal relies on its own lot's observation set. */
function reliesOnOwnSet(proposal: RetainedSessionProposalDto) {
  return proposal.relies_on.sources.some(
    (source) => source.kind === 'observation_set' && source.lot_id === proposal.subject_id,
  )
}

/**
 * A `/7` Examine identity of a lot that says what the item is, or relies on `identity`, rests on that
 * lot's observation set and relies on `identity`: otherwise it couldn't replace the one its
 * successors were queued on. Markings alone need neither.
 */
function requireOwnObservationSet(
  principal: SessionPrincipal,
  proposal: RetainedSessionProposalDto,
) {
  if (
    principal.manifest.schema_version === 'bench-intake-input/7' &&
    proposal.schema_version === 'examine-identity/2' &&
    // Anything but markings says what the item is, whatever fields it names.
    (proposal.relies_on.fields.includes('identity') || carriesIdentity(proposal)) &&
    reliedObservationSet(proposal) === null
  ) {
    refuse(
      'validation_failed',
      'An identity relies on identity and on its lot’s observation set: name identity in relies_on.fields and cite the current observation set from your brief.',
    )
  }
  if (
    principal.manifest.schema_version === 'bench-intake-input/7' &&
    proposal.schema_version === 'examine-facts/1' &&
    !reliesOnOwnSet(proposal)
  ) {
    refuse(
      'validation_failed',
      'A lot’s facts rely on its observation set: cite the current observation set from your brief.',
    )
  }
}

function relianceRefusal(message: string, path: string, reason: string): never {
  throw new ToolRefusal('validation_failed', `${message} ${reason}`, [
    { path, rule: 'not_allowed', reason },
  ])
}

/**
 * The reliance rules between a lot's identity and its facts (design D3): facts rely on `quantity`
 * and evidence only, and an identity never on `quantity` or on a facts record, so a quantity
 * question or correction never reaches the identity and nothing rests on a facts record. Each
 * relied-on observation is of the lot the output is about.
 */
async function refuseExamineReliance(
  client: PoolClient,
  principal: SessionPrincipal,
  proposal: RetainedSessionProposalDto,
) {
  const facts = proposal.schema_version === 'examine-facts/1'
  const identity = proposal.schema_version === 'examine-identity/2'
  if (!facts && !identity) {
    return
  }
  const { fields, sources } = proposal.relies_on
  if (facts) {
    const field = fields.findIndex((name) => name !== 'quantity')
    if (field >= 0) {
      relianceRefusal(
        'A lot’s facts rely on quantity alone.',
        `/proposal/relies_on/fields/${field}`,
        'Name only quantity in relies_on.fields.',
      )
    }
    if (!fields.includes('quantity')) {
      relianceRefusal(
        'A lot’s facts rely on quantity.',
        '/proposal/relies_on/fields',
        'Name quantity in relies_on.fields.',
      )
    }
    const index = sources.findIndex((source) => source.kind === 'proposal')
    if (index >= 0) {
      relianceRefusal(
        'A lot’s facts rest on evidence, not on another proposal.',
        `/proposal/relies_on/sources/${index}`,
        'Rely on the observations, photos and notes the values name.',
      )
    }
    const foreign = sources.findIndex(
      (source) => source.kind === 'observation_set' && source.lot_id !== proposal.subject_id,
    )
    if (foreign >= 0) {
      relianceRefusal(
        'A lot’s facts rest on its own observation set, not another lot’s.',
        `/proposal/relies_on/sources/${foreign}`,
        'Cite only this lot’s observation set.',
      )
    }
  } else {
    // TODO(#1093): an identity may still cite another lot's observation set beside its own.
    const field = fields.indexOf('quantity')
    if (field >= 0) {
      relianceRefusal(
        'An identity does not rely on quantity; the lot’s facts do.',
        `/proposal/relies_on/fields/${field}`,
        'Remove quantity from relies_on.fields.',
      )
    }
    const relied = sources.flatMap((source, index) =>
      source.kind === 'proposal' ? [{ id: source.proposal_id, index }] : [],
    )
    const kinds = await proposalKinds(
      client,
      relied.map((item) => item.id),
    )
    const onFacts = relied.find((item) => kinds.get(item.id) === 'examine-facts/1')
    if (onFacts) {
      relianceRefusal(
        'An identity does not rest on the lot’s facts.',
        `/proposal/relies_on/sources/${onFacts.index}`,
        'Rely on the evidence instead.',
      )
    }
  }
  if (principal.manifest.schema_version !== 'bench-intake-input/7') {
    return
  }
  const observations = sources.flatMap((source, index) =>
    source.kind === 'evidence_observation' ? [{ id: source.evidence_observation_id, index }] : [],
  )
  if (!observations.length) {
    return
  }
  const members = await activeNamedMembers(
    client,
    principal.batchId,
    proposal.subject_id,
    observations.map((item) => item.id),
  )
  const own = new Set(members.rows.map((row) => row.id))
  const outside = observations.find((item) => !own.has(item.id))
  if (outside) {
    relianceRefusal(
      'A relied-on observation is not of this lot.',
      `/proposal/relies_on/sources/${outside.index}`,
      'Rely on observations of the lot the output is about.',
    )
  }
}

/** An Examine value names its sources among what its output relies on (design D4). */
function refuseUnreliedReferences(proposal: RetainedSessionProposalDto) {
  if (
    proposal.schema_version !== 'examine-identity/2' &&
    proposal.schema_version !== 'examine-facts/1'
  ) {
    return
  }
  const unrelied = examineReferences(proposal).find(
    (item) => !referenceRelied(item.reference, proposal.relies_on.sources),
  )
  if (unrelied) {
    const reason = 'List the source in relies_on.sources, or name one listed there.'
    throw new ToolRefusal(
      'validation_failed',
      `A value names a source this output does not rely on. ${reason}`,
      [{ path: unrelied.path, rule: 'not_allowed', reason }],
    )
  }
}

/** Every web page a Research value cites, with its path; the output's own sources excluded. */
function valuePages(value: unknown, path: string): { url: string; path: string }[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => valuePages(item, `${path}/${index}`))
  }
  if (value === null || typeof value !== 'object') {
    return []
  }
  const record = value as Record<string, unknown>
  if (record.kind === 'web_page' && typeof record.url === 'string') {
    return [{ url: record.url, path }]
  }
  return Object.entries(record).flatMap(([key, item]) =>
    path === '/proposal' && (key === 'sources' || key === 'relies_on')
      ? []
      : valuePages(item, `${path}/${key}`),
  )
}

/** A web page behind a Research value is one the output lists among its own sources (CS-5). */
function refuseUnlistedValuePages(proposal: RetainedSessionProposalDto) {
  if (
    proposal.schema_version !== 'research/1' &&
    proposal.schema_version !== 'research-identity/1'
  ) {
    return
  }
  const listed = new Set(
    proposal.sources.flatMap((source) => (source.kind === 'web_page' ? [source.url] : [])),
  )
  const unlisted = valuePages(proposal, '/proposal').find((page) => !listed.has(page.url))
  if (unlisted) {
    const reason = 'List the page in the proposal’s sources, or cite one listed there.'
    throw new ToolRefusal(
      'validation_failed',
      `A value cites a web page the proposal does not list. ${reason}`,
      [{ path: unlisted.path, rule: 'not_allowed', reason }],
    )
  }
}

/** Examine's markings rest on their observations, as a relied-on observation does. */
function markedObservations(proposal: RetainedSessionProposalDto) {
  if (proposal.schema_version !== 'examine-identity/2') {
    return []
  }
  return proposal.markings.map((marking) => ({
    kind: 'evidence_observation' as const,
    evidence_observation_id: marking.observation_id,
    revision: '1',
  }))
}

/**
 * Examine's markings are of its lot: each names an active observation of the lot it is about,
 * so a correction to one of them reaches the identity.
 */
async function requireOwnMarkings(
  client: PoolClient,
  batchId: string,
  proposal: RetainedSessionProposalDto,
) {
  if (proposal.schema_version !== 'examine-identity/2') {
    return
  }
  const named = proposal.markings.map((marking) => marking.observation_id)
  const members = await activeNamedMembers(client, batchId, proposal.subject_id, named)
  const active = new Set(members.rows.map((row) => row.id))
  const index = named.findIndex((id) => !active.has(id))
  if (index >= 0) {
    const reason = 'Name an active observation of this lot.'
    throw new ToolRefusal(
      'validation_failed',
      `A marking names an observation outside the lot. ${reason}`,
      [{ path: `/proposal/markings/${index}/observation_id`, rule: 'not_allowed', reason }],
    )
  }
}

async function requireRoom(
  client: PoolClient,
  principal: SessionPrincipal,
  label: 'proposals' | 'questions',
  newBytes: number,
  figures = 0,
  /** Fields the result gives question material for, each projected as a field question. */
  fieldQuestions = 0,
) {
  // Proposals are read per attempt and questions per job, so each limit uses the same scope.
  const rows =
    label === 'proposals'
      ? await attemptProposalCount(client, principal.attemptId)
      : await jobQuestionCount(client, principal.jobId)
  if (rows[0].count >= MAX_JOB_RESULTS) {
    refuse(
      'capacity_reached',
      `This session has published its limit of ${MAX_JOB_RESULTS} ${label}.`,
    )
  }
  // The whole batch snapshot has a byte budget too; retained results keep within their share.
  // Retained bytes plus a per-item allowance for the projection around each result (IDs,
  // digests, states), so many small results cannot overflow the snapshot either.
  const retained = await batchResultBytes(client, principal.batchId)
  // Each question also keeps room for its answer's summary in the read.
  const allowance =
    RESULT_PROJECTION_BYTES +
    (label === 'questions' ? MAX_ANSWER_SUMMARY_BYTES : 0) +
    figures * FIGURE_PROJECTION_BYTES +
    fieldQuestions * FIELD_QUESTION_PROJECTION_BYTES
  const projected = BigInt(retained.rows[0].bytes) + BigInt(newBytes + allowance)
  if (projected > BigInt(SESSION_RESULT_BUDGET_BYTES)) {
    refuse('capacity_reached', 'This batch has reached the size limit for retained results.')
  }
}

/**
 * The question an ask replaces must be this session's, unanswered and not replaced already. It is
 * locked here, after the job and attempt, so its state can't change before it closes.
 */
async function requireReplaceable(
  client: PoolClient,
  principal: SessionPrincipal,
  questionId: string,
  /** The `/7` lot the replacing ask is about, and what the replaced one was about. */
  subjects?: { asked: string | null; replaced: string | null },
) {
  const rows = await jobQuestionForUpdate(client, questionId, principal.jobId)
  const found = rows.rows[0]
  // A `/7` replacement skips the duplicate check, so what it replaces must be open: asked by this
  // attempt, not by one a restart or Start fresh superseded.
  const stageInput = principal.manifest.schema_version === 'bench-intake-input/7'
  let reason: string | null = null
  if (!found) {
    reason = 'Name an earlier question of this session.'
  } else if (found.state === 'answered') {
    reason = 'That question is already answered; ask a new question instead.'
  } else if (found.replaced) {
    reason = 'That question was already replaced.'
  } else if (stageInput && (found.state !== 'open' || found.attempt_id !== principal.attemptId)) {
    reason = 'That question is no longer open; ask without replaces.'
  } else if (stageInput && subjects && subjects.asked !== subjects.replaced) {
    reason = 'That question is about another lot; replace only a question about this one.'
  }
  if (reason) {
    throw new ToolRefusal('validation_failed', reason, [
      { path: '/replaces', rule: 'schema', reason },
    ])
  }
}

/**
 * The question an `ask` publishes. A `/7` session may also name evidence the question rests on
 * and the conflict it settles, which the duplicate check compares and are kept beside it.
 */
function askOf(
  principal: SessionPrincipal,
  args: unknown,
): { ask: SessionAskArgsV2Dto; basis: QuestionBasis | null } {
  if (principal.manifest.schema_version !== 'bench-intake-input/7') {
    return { ask: validated<SessionAskArgsV2Dto>('SessionAskArgsV2', args), basis: null }
  }
  const {
    new_evidence: newEvidence,
    conflict,
    ...ask
  } = validated<SessionStageAskArgsDto>('SessionStageAskArgs', args)
  // Kept in a text column, which refuses NUL and unpaired surrogates.
  if (conflict !== undefined && !storableText(conflict)) {
    const reason = "The conflict holds a character that can't be stored. Remove it and retry."
    throw new ToolRefusal('validation_failed', reason, [
      {
        path: '/conflict',
        rule: 'schema',
        reason: 'Text must not hold NUL or unpaired surrogates.',
      },
    ])
  }
  return {
    ask: conflict === undefined ? ask : withConflictShown(ask, conflict),
    basis: { evidence: newEvidence ?? [], conflict: conflict ?? null },
  }
}

/** A question's reason holds at most this many characters (`QuestionReason`). */
const QUESTION_REASON_MAX_CHARACTERS = 2048

/**
 * The conflict that lets a question be asked again is shown to the operator with it: it closes
 * the question's reason. Too long to fit there, the ask is refused as correctable.
 */
function withConflictShown(ask: SessionAskArgsV2Dto, conflict: string): SessionAskArgsV2Dto {
  const reason = `${ask.reason}\nConflict: ${conflict}`
  if ([...reason].length > QUESTION_REASON_MAX_CHARACTERS) {
    const why = 'The reason and the conflict together are too long; shorten one.'
    throw new ToolRefusal('validation_failed', why, [
      { path: '/conflict', rule: 'maxLength', reason: why },
    ])
  }
  return { ...ask, reason }
}

/** Evidence an ask names as new must be evidence this session may fetch, not deleted. */
async function requireNamedEvidence(
  client: PoolClient,
  principal: SessionPrincipal,
  basis: QuestionBasis,
) {
  const deliverable = await deliverableVersions(client, principal)
  for (const [index, named] of basis.evidence.entries()) {
    const known = deliverable.some(
      (item) => item.evidence_id === named.evidence_id && item.version_id === named.version_id,
    )
    if (!known) {
      const reason = 'Name evidence this session may fetch.'
      throw new ToolRefusal('validation_failed', reason, [
        { path: `/new_evidence/${index}`, rule: 'not_allowed', reason },
      ])
    }
  }
  await refuseRemovedVersions(
    client,
    principal.batchId,
    basis.evidence.map((named) => named.version_id),
  )
}

/** Closes the replaced question and records which question replaced it. */
async function replaceQuestion(
  client: PoolClient,
  jobId: string,
  questionId: string,
  replacedBy: string,
) {
  await addQuestionReplacement(client, jobId, questionId, replacedBy)
  await setQuestionState(client, 'superseded', questionId)
}

/** `processing_message.envelope_bytes` holds at most this many bytes (migration 0006). */
const MAX_SESSION_ENVELOPE_BYTES = 32_768

interface SealedSessionEnvelope {
  sequence: bigint
  bytes: Buffer
  digest: Buffer
}

/**
 * Seals a session proposal or question as its attempt's next authenticated message, like runner
 * envelopes, and refuses one too large to store. Callers seal before any capacity check, so an
 * oversized result is always a correctable `validation_failed`.
 */
async function sealSessionEnvelope(
  client: PoolClient,
  principal: SessionPrincipal,
  kind: 'proposal' | 'question',
  payload: RetainedSessionProposalDto | SessionAskArgsV2Dto,
): Promise<SealedSessionEnvelope> {
  // withSession holds the capture, job, attempt and session locks, so the sequence is stable.
  const attempts = await attemptLastSequence(client, principal.attemptId)
  const sequence = attempts[0].lastSequence + 1n
  const envelope = sealed({
    schema_version: 'bench-intake-session/1',
    job_id: principal.jobId,
    attempt_id: principal.attemptId,
    command_id: principal.commandId,
    input_sha256: principal.inputDigest.toString('hex'),
    sequence: sequence.toString(),
    kind,
    payload,
  })
  // Field limits can't bound the sealed bytes: escaped or multibyte text, or many long web page
  // URLs, can still overrun the stored envelope's limit.
  if (envelope.bytes.length > MAX_SESSION_ENVELOPE_BYTES) {
    refuse(
      'validation_failed',
      `This ${kind} is ${envelope.bytes.length} bytes once sealed, over the ${MAX_SESSION_ENVELOPE_BYTES}-byte limit. Shorten its text or cite fewer sources.`,
    )
  }
  validate('SessionEnvelope', JSON.parse(envelope.bytes.toString('utf8')))
  return { sequence, bytes: envelope.bytes, digest: envelope.digest }
}

/** Stores a sealed envelope as the attempt's next message. */
async function retainSessionMessage(
  client: PoolClient,
  capture: LockedCapture,
  principal: SessionPrincipal,
  envelope: SealedSessionEnvelope,
) {
  const messageId = randomUUID()
  await addSessionMessage(client, {
    id: messageId,
    attemptId: principal.attemptId,
    sequence: envelope.sequence,
    envelopeBytes: envelope.bytes,
    envelopeDigest: envelope.digest,
    disposition: 'accepted',
  })
  await setSessionLastSequence(client, envelope.sequence, principal.attemptId)
  return { messageId, streamId: capture.streamId }
}

/** Figures must show only what this session was given; see `resolveFigures`. */
async function requireFigures(
  client: PoolClient,
  principal: SessionPrincipal,
  figures: NonNullable<SessionAskArgsV2Dto['figures']>,
  context: SessionToolContext,
): Promise<ResolvedFigure[]> {
  const delivered = await deliveredSourcePredicate(client, context, principal)
  const pages = await deliveredPages(client, context, principal)
  const resolved = await resolveFigures(client, principal.batchId, figures, {
    delivered,
    pages: (versionId) => pages.get(versionId) ?? new Set(),
  })
  if ('refusal' in resolved) {
    throw new ToolRefusal(resolved.refusal.code, resolved.refusal.message, [resolved.refusal.issue])
  }
  return resolved.figures
}

/**
 * A preview's images need the larger evidence frame. The `shared-vm-agent/1` relay doesn't
 * negotiate it, so a preview there would break its frame; it is refused before anything renders.
 */
function requirePreviewRelay(principal: SessionPrincipal) {
  if (principal.manifest.profile_id === 'shared-vm-agent/1') {
    throw new ToolRefusal(
      'validation_failed',
      'Previews are not available in this session. Ask without preview; the operator sees the pictures.',
      [
        {
          path: '/preview',
          rule: 'unsupported',
          reason: 'This session cannot receive preview images.',
        },
      ],
    )
  }
}

/** Stores a preview's marked render requests, refusing when too many are already waiting. */
async function queuePreviews(
  client: PoolClient,
  principal: SessionPrincipal,
  figures: ResolvedFigure[],
) {
  if (!figures.length) {
    throw new ToolRefusal('validation_failed', 'A preview needs at least one figure.', [
      { path: '/figures', rule: 'required', reason: 'A preview renders figures; add one.' },
    ])
  }
  const pending = await pendingPreviewCount(client, principal.lineageId!)
  if (pending + figures.length > MAX_PENDING_PREVIEWS) {
    refuse(
      'preview_busy',
      `This session already has ${pending} previews waiting to render. Wait a moment and preview again.`,
    )
  }
  return enqueueFigureRenders(
    client,
    principal.batchId,
    figures.map((item) => ({ recipe: item.recipe, marks: item.figure.marks ?? [] })),
    principal.lineageId!,
  )
}

/** Each field's question figures an Examine record gives, with where they sit in the record. */
function materialFigures(proposal: RetainedSessionProposalDto) {
  const given: { field: AskingField; path: string; figures: QuestionFigureDto[] }[] = []
  if (proposal.schema_version === 'examine-identity/2') {
    for (const field of ['mpn', 'manufacturer'] as const) {
      const figures = proposal.questions?.[field]?.figures
      if (figures?.length) {
        given.push({ field, path: `/proposal/questions/${field}`, figures })
      }
    }
  }
  if (proposal.schema_version === 'examine-facts/1') {
    for (const field of MATERIAL_FACTS) {
      const fact = proposal[field]
      const figures = fact && 'question' in fact ? fact.question?.figures : undefined
      if (figures?.length) {
        given.push({ field, path: `/proposal/${field}/question`, figures })
      }
    }
  }
  return given
}

/**
 * An Examine record's field-question figures, each checked against the evidence the session was
 * given as an ask's figures are; a refusal names the figure in the record.
 */
async function requireMaterialFigures(
  client: PoolClient,
  principal: SessionPrincipal,
  proposal: RetainedSessionProposalDto,
  context: SessionToolContext,
) {
  const given = materialFigures(proposal)
  if (!given.length) {
    return []
  }
  const delivered = await deliveredSourcePredicate(client, context, principal)
  const pages = await deliveredPages(client, context, principal)
  const resolved: { field: AskingField; figures: ResolvedFigure[] }[] = []
  for (const { field, path, figures } of given) {
    const result = await resolveFigures(client, principal.batchId, figures, {
      delivered,
      pages: (versionId) => pages.get(versionId) ?? new Set(),
    })
    if ('refusal' in result) {
      const { code, message, issue } = result.refusal
      throw new ToolRefusal(code, message, [{ ...issue, path: `${path}${issue.path}` }])
    }
    resolved.push({ field, figures: result.figures })
  }
  return resolved
}

/** Records an Examine record's field-question figures and queues their operator views. */
async function storeMaterialFigures(
  client: PoolClient,
  batchId: string,
  proposalId: string,
  material: Awaited<ReturnType<typeof requireMaterialFigures>>,
) {
  const all = material.flatMap(({ figures }) => figures)
  if (!all.length) {
    return
  }
  await enqueueFigureRenders(
    client,
    batchId,
    all.map((item) => ({ recipe: item.recipe })),
  )
  for (const { field, figures } of material) {
    for (const [index, item] of figures.entries()) {
      await addProposalFigure(client, {
        proposalId,
        field,
        index: index + 1,
        batchId,
        versionId: item.recipe.source_version_id,
        page: item.recipe.page,
        recipeDigest: figureRecipeDigest(item.recipe),
      })
    }
  }
}

/** Records each figure of a stored question and queues its operator view. */
async function storeQuestionFigures(
  client: PoolClient,
  principal: SessionPrincipal,
  questionId: string,
  figures: ResolvedFigure[],
) {
  if (!figures.length) {
    return
  }
  await enqueueFigureRenders(
    client,
    principal.batchId,
    figures.map((item) => ({ recipe: item.recipe })),
  )
  for (const [index, item] of figures.entries()) {
    await addQuestionFigure(
      client,
      questionId,
      index + 1,
      principal.batchId,
      item.recipe.source_version_id,
      item.recipe.page,
      figureRecipeDigest(item.recipe),
    )
  }
}

/**
 * Polls a preview's renders until none is queued, within `FIGURE_PREVIEW_WAIT_MS`. A state read
 * after the deadline doesn't count, so a render settling late is still not ready.
 */
async function settledPreviews(context: SessionToolContext, preview: QueuedPreview) {
  const deadline = clock.now() + (context.figurePreviewWaitMs ?? FIGURE_PREVIEW_WAIT_MS)
  for (;;) {
    // The read, its connection included, gets only the time left; a late answer doesn't count.
    const state = await beforeDeadline(previewState(context, preview, deadline), deadline)
    if (state === LATE || clock.now() > deadline) {
      return 'not_ready' as const
    }
    if (!state.renders.some((render) => render.state === 'queued')) {
      return state
    }
    await sleep(Math.min(FIGURE_PREVIEW_POLL_MS, deadline - clock.now()))
  }
}

/**
 * The preview's renders and, if the sweep took any, whether a photo was removed. One timer bounds
 * the reads: at the deadline it closes the connection and cancels the statement in flight on the
 * server, so no read holds a connection past the wait and none starts after it.
 */
async function previewState(context: SessionToolContext, preview: QueuedPreview, deadline: number) {
  if (clock.now() >= deadline) {
    return LATE
  }
  const client = await context.pool.connect()
  if (clock.now() >= deadline) {
    // Nothing was sent, so the connection goes back as it came.
    client.release()
    return LATE
  }
  let broken = false
  let released = false

  const onError = () => {
    broken = true
  }

  const closeAtDeadline = () => {
    released = true
    // Closing the socket frees the pool's slot, but the server keeps running a statement until it
    // next writes, so a best-effort cancel request is started before the client is discarded.
    cancelRunningStatement(context.pool, client)
    client.release(true)
  }

  // A connection lost while checked out is reported here, not to the process. A discarded
  // connection keeps the handler, since it may still report its closing.
  client.on('error', onError)
  const cancelTimer = clock.after(deadline - clock.now(), closeAtDeadline)

  const past = () => released || clock.now() >= deadline

  try {
    const renders = await previewRenders(client, preview.ids)
    if (past()) {
      return LATE
    }
    if (!renders.some((render) => render.state === 'gone')) {
      return { renders, removed: false }
    }
    const removed = await removedVersionIds(client, preview.batchId, preview.versions)
    if (past()) {
      return LATE
    }
    return { renders, removed: removed.size > 0 }
  } catch (error) {
    if (released) {
      return LATE
    }
    broken = true
    throw error
  } finally {
    cancelTimer()
    if (!released) {
      released = true
      client.release(broken)
      if (!broken) {
        client.removeListener('error', onError)
      }
    }
  }
}

const LATE = Symbol('late')

/**
 * The work's result, or `LATE` once the deadline passes first. Late work is left to finish on
 * its own; its result and any failure are dropped.
 */
async function beforeDeadline<T>(work: Promise<T>, deadline: number): Promise<T | typeof LATE> {
  const remaining = deadline - clock.now()
  if (remaining <= 0) {
    work.catch(() => undefined)
    return LATE
  }
  let cancelTimer: (() => void) | undefined
  const late = new Promise<typeof LATE>((resolve) => {
    cancelTimer = clock.after(remaining, () => resolve(LATE))
  })
  try {
    return await Promise.race([work, late])
  } finally {
    cancelTimer?.()
  }
}

/** A committed preview's render requests and the versions its figures show. */
interface QueuedPreview {
  lotId: string | null
  ids: string[]
  batchId: string
  versions: string[]
}

/**
 * Waits for a committed preview's renders and returns them as images within the run's image
 * budget. A preview not rendered in time returns no images and may be called again.
 */
async function previewOutput(
  context: SessionToolContext,
  token: string,
  preview: QueuedPreview,
  asked: SessionToolOutput,
): Promise<SessionToolOutput> {
  if (!asked.result.ok) {
    return asked
  }
  const committed = asked.result
  const pending = committed.pending_inbox

  const notOk = (error: SessionToolErrorDto, message: string): SessionToolOutput => ({
    result: { ok: false, error, message, pending_inbox: pending },
  })

  const state = await settledPreviews(context, preview)
  if (state === 'not_ready') {
    return notOk(
      'preview_not_ready',
      'The preview is still being prepared. Call ask with preview: true again to see it.',
    )
  }
  const settled = state.renders
  const gone = settled.findIndex((render) => render.state === 'gone')
  // An expired preview the sweep took meanwhile is asked again; a removed photo is not.
  if (gone >= 0 && !state.removed) {
    return notOk(
      'preview_not_ready',
      'The preview expired before it could be sent. Call ask with preview: true again to see it.',
    )
  }
  if (gone >= 0) {
    return notOk(
      'media_evidence_removed',
      `Figure ${gone + 1}'s preview is gone, as when its photo is removed. Choose another source.`,
    )
  }
  const failed = settled.findIndex((render) => render.state === 'failed')
  if (failed >= 0) {
    return notOk(
      'tool_failed',
      `Figure ${failed + 1} couldn't be rendered. Choose another region or page, or ask without it.`,
    )
  }
  if (!context.store) {
    return notOk('tool_failed', 'Previews are unavailable here. Ask without preview.')
  }
  const renders = settled.filter((render): render is PreviewRow => render.state === 'ready')
  const images: DeliveredImage[] = []
  for (const render of renders) {
    const bytes = await context.store.read(render.digest!)
    const image = await boundedImage(
      bytes,
      { width: render.width!, height: render.height! },
      AGENT_IMAGE_LONG_EDGE,
      false,
    )
    if (!image) {
      return notOk(
        'validation_failed',
        'A preview picture is too large to send. Use a smaller region.',
      )
    }
    images.push(image)
  }
  const total = images.reduce((sum, image) => sum + image.bytes.length, 0)
  if (total > FIGURE_PREVIEW_MAX_BYTES) {
    return notOk(
      'validation_failed',
      'The preview pictures are too large to send together. Preview fewer figures or smaller regions.',
    )
  }
  const still = await finishImageTool(context, token, preview.versions, preview.lotId)
  if (still.kind === 'refused') {
    return still.output
  }
  if (!reserveImageBudget(context, capabilityDigest(token).toString('hex'), total)) {
    return notOk(
      'capacity_reached',
      'This run has used its image budget, so the preview was not sent. Ask without preview.',
    )
  }
  return {
    result: {
      ...committed,
      pending_inbox: still.pending,
      preview: images.map((image, index) => ({
        figure: index + 1,
        width: image.width,
        height: image.height,
        media_type: image.mediaType,
        sha256: sha256(image.bytes).toString('hex'),
      })),
    },
    images: images.map((image) => ({
      mediaType: image.mediaType,
      base64: image.bytes.toString('base64'),
    })),
  }
}

/**
 * A worker runs at most this many image tool calls at once, so the pages they read and the
 * packets they build stay bounded whatever the dispatcher's queue; another call is refused at once.
 */
export const IMAGE_TOOLS_AT_ONCE = 2

/** `inspect_region` draws its grid this wide when the agent doesn't say. */
export const DEFAULT_GRID_PREVIEW_WIDTH = 1200
/** `match_logo` returns this many candidates when the agent doesn't say. */
export const DEFAULT_LOGO_CANDIDATES = 10

/** Which `/7` stages have each image tool, as "Stage tool sets" lists them. */
const IMAGE_TOOL_STAGES = {
  inspect_region: ['examine', 'images'],
  match_logo: ['examine', 'research'],
  preview_images: ['images'],
} as const

type ImageToolName = keyof typeof IMAGE_TOOL_STAGES

function requireImageToolStage(principal: SessionPrincipal, tool: ImageToolName) {
  const stages: readonly string[] = IMAGE_TOOL_STAGES[tool]
  const stageInput = principal.manifest.schema_version === 'bench-intake-input/7'
  if (!stageInput || !stages.includes(principal.manifest.stage as string)) {
    refuse('tool_not_allowed', `This session has no ${tool} tool.`)
  }
}

/** What a decoder operation produced: the result's fields and its one image, or why it failed. */
type ImageOperationOutcome =
  | {
      kind: 'ready'
      fields: Record<string, unknown>
      image: { bytes: Buffer; width: number; height: number }
    }
  | { kind: 'malformed' | 'limit_exceeded' }

/** An image tool's checked request: the pages it reads and the operation it runs on them. */
interface ImageToolPlan {
  pages: ToolPage[]
  run: (pages: Buffer[]) => Promise<ImageOperationOutcome>
  /** What the agent is told when the decoder finds the request malformed or over its limits. */
  refused: { malformed: string; limit_exceeded: string }
}

async function requireLiveMediaLot(client: PoolClient, principal: SessionPrincipal) {
  if (
    principal.manifest.schema_version === 'bench-intake-input/7' &&
    principal.subjectId &&
    (await lotRetired(client, principal.subjectId))
  ) {
    refuse('stale', 'Review retired this lot before its image was delivered.')
  }
}

/**
 * An image tool's final decision, once its image is ready to send: under the batch's share lock,
 * then the session's, as `finishEvidenceFetch` takes them, the session must still be running and
 * none of its photos removed, so a removal either commits first and withholds the image or waits.
 */
async function finishImageTool(
  context: SessionToolContext,
  token: string,
  versionIds: readonly string[],
  lotId: string | null,
): Promise<{ kind: 'sent'; pending: number } | { kind: 'refused'; output: SessionToolOutput }> {
  try {
    const pending = await transaction(context.pool, async (client) => {
      const resolved =
        (await resolveSessionCapability(client, token)) ??
        refuse('capability_refused', 'This session capability is not valid.')
      // A lot group's image is sent only while the lot it was made for is still held.
      const found =
        principalForLot(resolved, lotId) ??
        refuse('capability_refused', 'This session no longer serves that lot.')
      await shareBatchStream(client, found.batchId)
      await requireRunningSession(client, token, found)
      await requireLiveMediaLot(client, found)
      const scope = await deliverableVersions(client, found)
      if (!versionIds.every((id) => scope.some((item) => item.version_id === id))) {
        refuse('source_not_delivered', 'That evidence is outside this lot’s scope.')
      }
      await refuseRemovedVersions(client, found.batchId, versionIds)
      return principalPending(client, found)
    })
    return { kind: 'sent', pending }
  } catch (error) {
    if (error instanceof ToolRefusal) {
      return { kind: 'refused', output: await refusalOutput(context, token, error) }
    }
    throw error
  }
}

/**
 * Runs an image tool: the session's authority and the request are checked in a transaction, the
 * page previews are read and the decoder runs outside it, and the image comes back within the
 * run's image budget. Nothing is recorded: these images grant no citation.
 */
async function runImageTool<T extends { lot_id?: string }>(
  context: SessionToolContext,
  token: string,
  schema: Parameters<typeof validate>[0],
  plan: (
    request: T,
  ) => (
    client: PoolClient,
    principal: SessionPrincipal,
    deliverable: DeliverableVersion[],
    operations: SessionImageOperations,
  ) => Promise<ImageToolPlan>,
  /** The call's arguments, which name the evidence a lot group's lot is chosen by. */
  args: unknown,
): Promise<SessionToolOutput> {
  const operations = context.imageOperations
  const store = context.store
  let lotId: string | null = null
  let checked: ImageToolPlan | undefined
  const authorized = await withMediaSession<T>(
    context,
    token,
    schema,
    args,
    async (client, principal, request) => {
      if (!operations || !store) {
        refuse('tool_unavailable', 'The image tools are not available on this worker.')
      }
      const deliverable = await deliverableVersions(client, principal)
      lotId = principal.subjectId
      checked = await plan(request)(client, principal, deliverable, operations!)
      return ok(client, principal)
    },
  )
  if (!checked || !authorized.result.ok) {
    return authorized
  }
  const pending = authorized.result.pending_inbox

  const refused = (error: SessionToolErrorDto, message: string): SessionToolOutput => ({
    result: { ok: false, error, message, pending_inbox: pending },
  })

  // Limits that need no decoding are refused before any page is read.
  const run = capabilityDigest(token).toString('hex')
  if (
    imageBudgetApplies(context) &&
    (context.imageBudget.get(run) ?? 0) >= SESSION_IMAGE_BUDGET_BYTES
  ) {
    return refused(
      'capacity_reached',
      'This run’s image budget is used up, so nothing was rendered. Continue without it.',
    )
  }
  const pageBytes = checked.pages.reduce((total, page) => total + page.previewBytes, 0)
  if (pageBytes > MEDIA_PREVIEW_MAX_BYTES) {
    return refused(
      'validation_failed',
      'These pages are too large to render together; use fewer pages at a time.',
    )
  }
  const running = (context.imageToolsRunning ??= { count: 0 })
  if (running.count >= IMAGE_TOOLS_AT_ONCE) {
    return refused('capacity_reached', 'The image renderer is busy. Try again in a minute.')
  }
  // The slot is held until the image is encoded and authorized, or the call fails.
  running.count += 1
  try {
    return await renderAndDeliver(context, token, run, checked, store!, refused, lotId)
  } finally {
    running.count -= 1
  }
}

/** Reads every page, settling all reads before a failure propagates so none is left running. */
async function readPages(store: BlobStore, pages: ToolPage[]) {
  const settled = await Promise.allSettled(pages.map((page) => store.read(page.previewDigest)))
  const failed = settled.find((item) => item.status === 'rejected')
  if (failed) {
    throw failed.reason
  }
  return settled.map((item) => (item as PromiseFulfilledResult<Buffer>).value)
}

/** Decodes, encodes within the run's budget and makes the final check, holding the caller's slot. */
async function renderAndDeliver(
  context: SessionToolContext,
  token: string,
  run: string,
  checked: ImageToolPlan,
  store: BlobStore,
  refused: (error: SessionToolErrorDto, message: string) => SessionToolOutput,
  lotId: string | null,
): Promise<SessionToolOutput> {
  let outcome: ImageOperationOutcome
  try {
    outcome = await checked.run(await readPages(store, checked.pages))
  } catch (error) {
    if (error instanceof DecoderDispatcherBusyError) {
      return refused('capacity_reached', 'The image renderer is busy. Try again in a minute.')
    }
    throw error
  }
  if (outcome.kind !== 'ready') {
    return refused('validation_failed', checked.refused[outcome.kind])
  }
  const image = await boundedImage(outcome.image.bytes, outcome.image, AGENT_IMAGE_LONG_EDGE, true)
  if (!image || !reserveImageBudget(context, run, image.bytes.length)) {
    return refused(
      'capacity_reached',
      'This run’s image budget is used up, so the image was not sent. Continue without it.',
    )
  }
  // The session may have ended, or the operator removed a photo, while the image was made.
  const versionIds = checked.pages.map((page) => page.versionId)
  const still = await finishImageTool(context, token, versionIds, lotId)
  if (still.kind === 'refused') {
    releaseImageBudget(context, run, image.bytes.length)
    return still.output
  }
  const described: SessionToolImageDto = {
    width: image.width,
    height: image.height,
    media_type: image.mediaType,
    sha256: sha256(image.bytes).toString('hex'),
    scale: image.scale,
  }
  return {
    result: {
      ok: true,
      pending_inbox: still.pending,
      ...outcome.fields,
      images: [described],
    },
    images: [{ mediaType: image.mediaType, base64: image.bytes.toString('base64') }],
  }
}

function inspectRegionPlan(input: SessionInspectRegionArgsDto) {
  return async (
    client: PoolClient,
    principal: SessionPrincipal,
    deliverable: DeliverableVersion[],
    operations: SessionImageOperations,
  ): Promise<ImageToolPlan> => {
    requireImageToolStage(principal, 'inspect_region')
    const page = await namedToolPage(client, principal.batchId, deliverable, input)
    if (input.region) {
      requireRegionInPage(input.region, page, '/region')
    }
    if (input.object) {
      requireRegionInPage(input.object, page, '/object')
    }
    for (const [index, box] of (input.boxes ?? []).entries()) {
      requireDecoderLabel(box.name, `/boxes/${index}/name`)
      requireRegionInPage(box.box, page, `/boxes/${index}/box`)
    }
    return {
      pages: [page],
      refused: {
        malformed: 'The grid could not be drawn for that page or region.',
        limit_exceeded: 'That region is too large to draw a grid over.',
      },
      run: async ([bytes]) => {
        const result = await operations.grid({
          version: 'media-grid/1',
          digest: page.previewDigest,
          bytes,
          width: page.width,
          height: page.height,
          region: input.region ?? null,
          preview_width: input.preview_width ?? DEFAULT_GRID_PREVIEW_WIDTH,
          step: input.step ?? null,
          object: input.object ?? null,
          boxes: input.boxes ?? [],
        })
        if (result.state !== 'ready') {
          return { kind: result.state }
        }
        const { image, state: _state, toolchain: _toolchain, ...grid } = result
        return { kind: 'ready', fields: { grid }, image }
      },
    }
  }
}

function matchLogoPlan(input: SessionMatchLogoArgsDto) {
  return async (
    client: PoolClient,
    principal: SessionPrincipal,
    deliverable: DeliverableVersion[],
    operations: SessionImageOperations,
  ): Promise<ImageToolPlan> => {
    requireImageToolStage(principal, 'match_logo')
    const page = await namedToolPage(client, principal.batchId, deliverable, input)
    requireRegionInPage(input.view.region, page, '/view/region')
    return {
      pages: [page],
      refused: {
        malformed: 'That view doesn’t fit its page once turned and straightened.',
        limit_exceeded: 'That view is too large to match.',
      },
      run: async ([bytes]) => {
        const result = await operations.logo({
          version: 'media-logo-match/1',
          digest: page.previewDigest,
          bytes,
          width: page.width,
          height: page.height,
          view: input.view,
          top: input.top ?? DEFAULT_LOGO_CANDIDATES,
        })
        if (result.state !== 'ready') {
          return { kind: result.state }
        }
        return { kind: 'ready', fields: { candidates: result.candidates }, image: result.sheet }
      },
    }
  }
}

function previewImagesPlan(input: SessionPreviewImagesArgsDto) {
  return async (
    client: PoolClient,
    principal: SessionPrincipal,
    deliverable: DeliverableVersion[],
    operations: SessionImageOperations,
  ): Promise<ImageToolPlan> => {
    requireImageToolStage(principal, 'preview_images')
    for (const [index, crop] of input.crops.entries()) {
      requireDecoderLabel(crop.label, `/crops/${index}/label`)
    }
    const { pages, pageOf } = await recipePages(
      client,
      principal.batchId,
      deliverable,
      input.crops.map((crop, index) => ({ recipe: crop.recipe, path: `/crops/${index}/recipe` })),
    )
    if (pages.length > PREVIEW_MAX_PAGES) {
      refuse(
        'validation_failed',
        `A preview renders crops from at most ${PREVIEW_MAX_PAGES} pages; preview fewer at a time.`,
      )
    }
    return {
      pages,
      refused: {
        malformed: 'The decoder found a crop that doesn’t fit its page.',
        limit_exceeded: 'These crops are too large to preview together; preview fewer at a time.',
      },
      run: async (bytes) => {
        const result = await operations.preview({
          version: 'media-preview/1',
          pages: pages.map((page, index) => ({
            source_version_id: page.versionId,
            source_digest: page.versionDigest,
            page: page.page,
            digest: page.previewDigest,
            width: page.width,
            height: page.height,
            bytes: bytes[index],
          })),
          crops: input.crops.map((crop, index) => ({
            label: crop.label,
            page: pageOf[index],
            recipe: crop.recipe,
          })),
        })
        if (result.state !== 'ready') {
          return { kind: result.state }
        }
        return { kind: 'ready', fields: { crops: result.crops }, image: result.montage }
      },
    }
  }
}

export function sessionTools(context: SessionToolContext) {
  const writer = (principal: SessionPrincipal) => ({
    config: context.config,
    batchId: principal.batchId,
    sessionId: principal.attemptId,
  })

  /** Each lot-forming write also lands in the session's outbox, so the history shows it. */
  const outboxed = async (
    client: PoolClient,
    principal: SessionPrincipal,
    result: LotFormingResult,
    item: (id: string) => Parameters<typeof appendSessionOutbox>[2],
  ) => {
    if (result.ok) {
      await appendSessionOutbox(client, principal.attemptId, item(result.id))
    }
    return result
  }

  /**
   * Checks and stores a proposal under the call's capture lock: its lot, its delivered and current
   * sources, then the message, row and outbox item, and what a lead's identity queues. Returns its
   * ID and the stream to publish the change on.
   */
  const publish = async (
    client: PoolClient,
    principal: SessionPrincipal,
    capture: LockedCapture,
    onWriter: boolean,
    proposal: RetainedSessionProposalDto,
  ) => {
    refuseUnacceptedWebPages(proposal)
    // The lead session proposes for any live lot of its batch; a lot session for its own lot.
    const lots = capture.snapshot.lots.filter((lot) => !lot.retired).map((lot) => lot.id)
    if (
      principal.subjectId === null
        ? !lots.includes(proposal.subject_id)
        : proposal.subject_id !== principal.subjectId
    ) {
      refuse('validation_failed', 'A proposal must be for this session’s lot.')
    }
    await requireDeliveredSources(client, context, principal, proposal)
    // A `/7` lot session publishes nothing for a lot Review retired.
    if (
      principal.manifest.schema_version === 'bench-intake-input/7' &&
      principal.subjectId !== null &&
      (await lotRetired(client, principal.subjectId))
    ) {
      refuse('stale', 'Your lot was retired in Review; there is nothing more to publish for it.')
    }
    const input = principal.manifest
    if (
      input.schema_version === 'bench-intake-input/7' &&
      (input.stage === 'research' || input.stage === 'images') &&
      !(await pinnedIdentityCurrent(client, input.pinned_proposal_ids))
    ) {
      refuse(
        'stale',
        'The identity for this lot changed. Wait for its fresh identity before publishing.',
      )
    }
    await requireCurrentReliance(client, principal, proposal)
    await refuseHeldLot(client, principal, proposal)
    await requireOwnMarkings(client, principal.batchId, proposal)
    requireOwnObservationSet(principal, proposal)
    await refuseExamineReliance(client, principal, proposal)
    refuseUnreliedReferences(proposal)
    refuseUnlistedValuePages(proposal)
    await refuseRemovedSources(client, principal.batchId, [
      ...proposalCitations(proposal),
      ...proposal.relies_on.sources,
      ...markedObservations(proposal),
    ])
    const estimate = leadEstimate(principal, proposal)
    if (estimate && !onWriter) {
      refuse('tool_not_allowed', 'This worker cannot write the lot’s estimate.')
    }
    // A stable `/7` identity retires the lot's earlier ones and releases their successors in
    // its own transaction, which needs the writer; without it, it isn't stored at all.
    if (
      !onWriter &&
      principal.subjectId === null &&
      principal.manifest.schema_version === 'bench-intake-input/7' &&
      proposal.schema_version === 'examine-identity/2' &&
      reliedObservationSet(proposal) !== null
    ) {
      refuse('tool_not_allowed', 'This worker cannot publish the lot’s identity.')
    }
    // Replacing the lot's earlier facts record is the writer's, as the estimate is.
    if (!onWriter && proposal.schema_version === 'examine-facts/1') {
      refuse('tool_not_allowed', 'This worker cannot publish the lot’s facts.')
    }
    const material = await requireMaterialFigures(client, principal, proposal, context)
    const envelope = await sealSessionEnvelope(client, principal, 'proposal', proposal)
    await requireRoom(
      client,
      principal,
      'proposals',
      sealed(proposal).bytes.length,
      material.reduce((total, { figures }) => total + figures.length, 0),
      questionMaterialCount(proposal),
    )
    const { messageId, streamId } = await retainSessionMessage(client, capture, principal, envelope)
    const value = sealed(proposal)
    const id = randomUUID()
    await addProposal(client, {
      id,
      attemptId: principal.attemptId,
      messageId,
      valueBytes: value.bytes,
      valueDigest: value.digest,
      reliesOn: proposal.relies_on,
    })
    await appendSessionOutbox(client, principal.attemptId, {
      kind: 'proposal',
      payload: { proposal_id: id },
    })
    await storeMaterialFigures(client, principal.batchId, id, material)
    if (
      principal.manifest.schema_version === 'bench-intake-input/7' &&
      principal.subjectId !== null
    ) {
      // Research's amendment or match notes wait for the writer loop to apply them.
      await recordIdentityWork(
        client,
        {
          snapshot: capture.snapshot,
          batchId: principal.batchId,
          lineageId: principal.jobId,
          attemptId: principal.attemptId,
          manifest: principal.manifest,
        },
        proposal,
        id,
      )
      // The session has worked in any mode it acknowledged for this lot: none is owed for it. A
      // lot group's other lots keep theirs.
      await markModesContinued(
        client,
        principal.attemptId,
        undefined,
        principal.group ? (principal.subjectId ?? undefined) : undefined,
      )
      await recordPublishedUnder(client, principal, proposal, id)
    }
    // Every `/7` identity keeps its lot as it saw it, stable or not, for the claim and Review
    // gate to compare: an identity built on it rests on that lot too.
    if (
      proposal.schema_version === 'examine-identity/2' &&
      principal.manifest.schema_version === 'bench-intake-input/7'
    ) {
      await recordIdentityBasis(
        client,
        principal.batchId,
        proposal.subject_id,
        id,
        proposal.relies_on.sources.flatMap((source) =>
          source.kind === 'observation_set' ? [source.lot_id] : [],
        ),
      )
    }
    // A stable identity from the lead session starts the lot's Research and Images. It
    // takes the media and job locks, so it runs before the estimate publishes to the stream.
    // A `/7` facts record replaces the lot's earlier one and starts nothing.
    if (proposal.schema_version === 'examine-facts/1') {
      await supersedeEarlierFacts(client, principal.batchId, proposal.subject_id, id)
    } else if (onWriter && principal.subjectId === null) {
      await refuseRelyingOnRetired(client, principal, proposal, id)
      await queueSuccessors(() =>
        onLeadIdentity(client, context.config, capture.snapshot, proposal, id),
      )
    }
    // Examine's estimate reaches Review as the lot's estimated quantity, unless the
    // facts record it came with is already stale.
    if (estimate && !(await proposalStale(client, id))) {
      await recordLotEstimate(client, writer(principal), proposal.subject_id, estimate)
    }
    return { id, streamId }
  }

  return {
    read_batch: async (token: string, args: unknown) => {
      // A `/7` lead reads its brief, which carries the batch with full readings.
      if (await hasBrief(context, token)) {
        return withBriefRead(context, token, async (client, principal) => {
          const input = validated<SessionReadBriefBatchArgsDto>('SessionReadBriefBatchArgs', args)
          const stage = stagePrincipal(principal)
          if (stage.manifest.stage !== 'examine') {
            refuse('tool_not_allowed', 'Only the batch Examine lead session reads the whole batch.')
          }
          const read = await readBriefPage(client, context.config, stage, input)
          return {
            result: await ok(client, principal, { revision: read.page.revision, brief: read.page }),
            read,
          }
        })
      }
      return withSession(context, token, { capture: false }, async (client, principal) => {
        validated('SessionReadBatchArgs', args)
        if ((principal.stage as string) !== 'examine') {
          refuse('tool_not_allowed', 'Only the batch Examine lead session reads the whole batch.')
        }
        return ok(client, principal, { batch: await leadBatchView(client, principal.batchId) })
      })
    },

    read_lot: (token: string, args: unknown) =>
      withBriefRead(context, token, async (client, session) => {
        const input = validated<SessionReadLotArgsDto>('SessionReadLotArgs', args)
        // A lot group's session reads each of its lots' briefs, and no other lot's.
        const principal =
          principalForLot(session, input.lot_id) ??
          refuse('tool_not_allowed', 'This session does not serve that lot.')
        const stage = stagePrincipal(principal)
        if (stage.manifest.stage === 'examine') {
          refuse('tool_not_allowed', 'The Examine lead session reads its brief with read_batch.')
        }
        // A session reads only the lots it serves.
        if (input.lot_id !== principal.subjectId) {
          refuse('tool_not_allowed', 'This session does not serve that lot.')
        }
        const { lot_id: _lotId, ...request } = input
        const read = await readBriefPage(client, context.config, stage, request)
        return {
          result: await ok(client, principal, { revision: read.page.revision, brief: read.page }),
          read,
        }
      }),

    read_guide: (token: string, args: unknown) =>
      withSession(context, token, { capture: false }, async (client, principal) => {
        const input = validated<SessionReadGuideArgsDto>('SessionReadGuideArgs', args)
        const stage = stagePrincipal(principal)
        return ok(client, principal, await readGuide(client, stage.manifest, input))
      }),

    read_vocabulary: (token: string, args: unknown) =>
      withSession(context, token, { capture: false }, async (client, principal) => {
        const input = validated<SessionReadVocabularyArgsDto>('SessionReadVocabularyArgs', args)
        const stage = stagePrincipal(principal)
        if (stage.manifest.stage !== 'research') {
          refuse('tool_not_allowed', 'Only Research sessions look up the catalogue vocabulary.')
        }
        const vocabulary = await readVocabulary(client, context.config, principal.batchId, input)
        return ok(client, principal, vocabulary)
      }),

    record_observation: (token: string, args: unknown) =>
      withLeadSession(context, token, async (client, principal) => {
        const input = validated<RecordObservationArgsDto>('RecordObservationArgs', args)
        // Only evidence this session was given; an observation also marks it as examined.
        const delivered = await deliverableVersions(client, principal)
        if (!delivered.some((item) => item.version_id === input.evidence_version_id)) {
          refuse('source_not_delivered', 'That evidence was not delivered to this session.')
        }
        return outboxed(
          client,
          principal,
          await recordObservation(client, writer(principal), input),
          (id) => ({ kind: 'observation', payload: { evidence_observation_id: id } }),
        )
      }),

    propose_lot: (token: string, args: unknown) =>
      withLeadSession(context, token, async (client, principal) => {
        const input = validated<ProposeLotArgsDto>('ProposeLotArgs', args)
        refuseStageEstimate(principal, input)
        // The reason is stored in the outbox's jsonb, which refuses NUL and unpaired surrogates.
        if (input.separation_reason !== undefined && !storableText(input.separation_reason)) {
          throw new ToolRefusal(
            'validation_failed',
            "The separation reason holds a character that can't be stored. Remove it and retry.",
            [
              {
                path: '/separation_reason',
                rule: 'schema',
                reason: 'Text must not hold NUL or unpaired surrogates.',
              },
            ],
          )
        }
        const result = await proposeLot(client, writer(principal), input)
        return outboxed(client, principal, result, (id) => ({
          kind: 'lot',
          payload: {
            lot_id: id,
            ...(result.ok && result.lotOutcome ? { outcome: result.lotOutcome } : {}),
            ...(input.separation_reason ? { separation_reason: input.separation_reason } : {}),
          },
        }))
      }),

    regroup: (token: string, args: unknown) =>
      withLeadSession(context, token, async (client, principal) => {
        const input = validated<RegroupArgsDto>('RegroupArgs', args)
        const result = await regroup(client, writer(principal), input)
        return outboxed(client, principal, result, () => ({
          kind: 'regroup',
          payload: {
            lot_ids: [...new Set(input.moves.map((move) => move.to_lot_id))],
            ...(result.ok && result.moves ? { moves: result.moves } : {}),
          },
        }))
      }),

    status: (token: string, args: unknown) =>
      withSession(context, token, { capture: false }, async (client, principal) => {
        const { text } = validated<{ text: string }>('SessionStatusArgs', args)
        const last = await lastStatusAt(client, principal.attemptId)
        if (last && clock.epochMs() - last.getTime() < context.statusIntervalMs) {
          refuse(
            'status_rate_limited',
            `Status lines are limited to one every ${Math.ceil(context.statusIntervalMs / 1000)} seconds.`,
          )
        }
        const seq = await appendSessionOutbox(client, principal.attemptId, {
          kind: 'status',
          payload: { text },
        })
        // Names its outbox row, so the live projection can find the line it announces.
        await appendEvent(client, await batchStream(client, principal.batchId), 'session_status', {
          batch_id: principal.batchId,
          session_id: principal.attemptId,
          seq: seq.toString(),
        })
        return ok(client, principal)
      }),

    reply: (token: string, args: unknown) =>
      withSession(
        context,
        token,
        { capture: false, batchShare: true },
        async (client, principal) => {
          const reply = validated<{ inbox_item_id: string; text: string }>('SessionReplyArgs', args)
          const replyLineages = [
            principal.lineageId!,
            ...(principal.group ? await memberWork(client, principal.attemptId) : []).map(
              (lot) => lot.jobId,
            ),
          ]
          const known = await Promise.all(
            replyLineages.map((lineageId) =>
              sessionInboxItem(client, lineageId, reply.inbox_item_id),
            ),
          )
          if (!known.some(Boolean)) {
            refuse('inbox_item_unknown', 'That inbox item does not belong to this session.')
          }
          // A moved lot may redeliver the same item to a different group. Serialize its reply.
          await lockInboxReply(client, `inbox_reply:${reply.inbox_item_id}`)
          const earlier = await selectReplyForItem(client, reply.inbox_item_id)
          if (earlier.length) {
            return ok(client, principal)
          }
          await appendSessionOutbox(client, principal.attemptId, { kind: 'reply', payload: reply })
          await appendEvent(
            client,
            await batchStream(client, principal.batchId),
            'session_changed',
            {
              batch_id: principal.batchId,
            },
          )
          return ok(client, principal)
        },
      ),

    read_inbox: (token: string, args: unknown) =>
      withSession(
        context,
        token,
        { capture: false, batchShare: true },
        async (client, principal) => {
          const { after_seq, read_token } = validated<SessionReadInboxArgsDto>(
            'SessionReadInboxArgs',
            args,
          )
          if (principal.group) {
            // A lot group reads its own items and each lot it can work on, acknowledged by token.
            // Its lots are read again under the batch's share lock, which a release takes too,
            // so a lot that just left is neither read nor acknowledged here.
            const lots = new Map(
              (await memberWork(client, principal.attemptId)).map((lot) => [lot.jobId, lot.lotId]),
            )
            const grouped = await readGroupInbox(
              client,
              principal.group,
              await deliveryLineages(client, principal.group, true),
              lots,
              read_token,
              channelToken(context.config, principal.attemptId),
            )
            if (grouped.acknowledged !== 'unchanged') {
              await appendEvent(
                client,
                await batchStream(client, principal.batchId),
                grouped.acknowledged === 'modes' ? 'processing_changed' : 'session_changed',
                { batch_id: principal.batchId },
              )
            }
            return ok(client, principal, { items: grouped.items, read_token: grouped.readToken })
          }
          const read = await readSessionInbox(client, principal.lineageId!, BigInt(after_seq))
          // An open drawer or session page shows which inputs the session has read; an applied
          // `match` mode changed Processing state too.
          if (read.acknowledged !== 'unchanged') {
            await appendEvent(
              client,
              await batchStream(client, principal.batchId),
              read.acknowledged === 'modes' ? 'processing_changed' : 'session_changed',
              { batch_id: principal.batchId },
            )
          }
          return ok(client, principal, { items: read.items })
        },
      ),

    propose: (token: string, args: unknown) =>
      withSession(
        context,
        token,
        {
          capture: true,
          leadWriter: true,
          lot: (principal) => publicationLot(principal, args, 'propose'),
        },
        async (client, principal, capture, onWriter) => {
          const proposal = publishedProposal(principal, args, await currentMatch(client, principal))
          const { id, streamId } = await publish(client, principal, capture!, onWriter, proposal)
          await appendEvent(client, streamId, 'processing_changed', { batch_id: principal.batchId })
          return ok(client, principal, { id })
        },
      ),

    ask: async (token: string, args: unknown): Promise<SessionToolOutput> => {
      let previews: QueuedPreview | undefined
      const asked = await withSession(
        context,
        token,
        { capture: true, lot: (principal) => publicationLot(principal, args, 'ask') },
        async (client, principal, capture) => {
          const { ask, basis } = askOf(principal, args)
          // Only the lead session may ask about the whole batch or another subject of it.
          const liveLots = capture!.snapshot.lots.filter((lot) => !lot.retired).map((lot) => lot.id)
          const subjects = [...liveLots, ...capture!.snapshot.parts.map((part) => part.id)]
          if (
            principal.subjectId === null
              ? ask.subject_id !== null && !subjects.includes(ask.subject_id)
              : ask.subject_id !== principal.subjectId
          ) {
            const wrongSubject = subjectRefusal(ask)
            throw new ToolRefusal('validation_failed', wrongSubject.message, [wrongSubject.issue])
          }
          const stepProblem = stepRefusal(ask, new Set(liveLots))
          if (stepProblem) {
            throw new ToolRefusal('validation_failed', stepProblem.message, [stepProblem.issue])
          }
          // A `/7` lot session asks nothing about a lot Review retired: it couldn't be answered.
          if (
            principal.manifest.schema_version === 'bench-intake-input/7' &&
            principal.subjectId !== null &&
            (await lotRetired(client, principal.subjectId))
          ) {
            refuse(
              'stale',
              'Your lot was retired in Review; there is nothing more to ask about it.',
            )
          }
          if (ask.replaces !== undefined) {
            await requireReplaceable(
              client,
              principal,
              ask.replaces,
              basis
                ? {
                    asked: ask.subject_id ?? principal.subjectId,
                    replaced: await questionSubject(
                      client,
                      context.config,
                      capture!.snapshot,
                      ask.replaces,
                    ),
                  }
                : undefined,
            )
          }
          const figures = ask.figures
            ? await requireFigures(client, principal, ask.figures, context)
            : []
          if (ask.preview) {
            requirePreviewRelay(principal)
            previews = {
              lotId: principal.subjectId,
              ids: await queuePreviews(client, principal, figures),
              batchId: principal.batchId,
              versions: figures.map((item) => item.recipe.source_version_id),
            }
            return ok(client, principal)
          }
          // A `/7` question already asked is returned, not asked again; one that names the open
          // question it replaces is a new question by definition.
          if (basis) {
            await requireNamedEvidence(client, principal, basis)
          }
          if (basis && ask.replaces === undefined) {
            // A figure of evidence the earlier question didn't show is new evidence too.
            const shown = figures.map((item) => ({
              evidence_id: item.figure.source.evidence_id,
              version_id: item.recipe.source_version_id,
            }))
            const existing = await coveringQuestion(
              client,
              context.config,
              capture!.snapshot,
              ask,
              {
                ...basis,
                evidence: [...basis.evidence, ...shown],
              },
            )
            if (existing) {
              return ok(client, principal, {
                id: existing.question.question_id,
                existing_question: existing,
              })
            }
            const twice = await fieldAskedTwice(client, context.config, capture!.snapshot, ask, {
              ...basis,
              evidence: [...basis.evidence, ...shown],
            })
            if (twice) {
              throw new ToolRefusal('validation_failed', twice, [
                { path: '/fields', rule: 'asked_twice', reason: twice },
              ])
            }
          }
          const envelope = await sealSessionEnvelope(client, principal, 'question', ask)
          await requireRoom(
            client,
            principal,
            'questions',
            sealed(ask).bytes.length,
            figures.length,
          )
          const { messageId, streamId } = await retainSessionMessage(
            client,
            capture!,
            principal,
            envelope,
          )
          const spec = sealed(ask)
          const id = randomUUID()
          // Questions do not block: the attempt keeps running on the stated assumption.
          await addQuestion(client, {
            id,
            batchId: principal.batchId,
            jobId: principal.jobId,
            attemptId: principal.attemptId,
            messageId,
            // The lot's own sealed input: a lot group's lot names its membership's.
            inputId: principal.inputId,
            state: 'open',
            specBytes: spec.bytes,
            specDigest: spec.digest,
          })
          if (ask.replaces !== undefined) {
            await replaceQuestion(client, principal.jobId, ask.replaces, id)
          }
          if (basis) {
            await storeQuestionBasis(client, principal.batchId, id, basis)
          }
          await storeQuestionFigures(client, principal, id, figures)
          await appendSessionOutbox(client, principal.attemptId, {
            kind: 'question',
            payload: { question_id: id },
          })
          await appendEvent(client, streamId, 'processing_changed', { batch_id: principal.batchId })
          return ok(client, principal, { id })
        },
      )
      if (!previews || !asked.result.ok) {
        return asked
      }
      return previewOutput(context, token, previews, asked)
    },

    fetch_evidence: async (token: string, args: unknown): Promise<SessionToolOutput> =>
      fetchEvidenceImage(context, token, capabilityDigest(token).toString('hex'), args),

    inspect_region: (token: string, args: unknown) =>
      runImageTool(context, token, 'SessionInspectRegionArgs', inspectRegionPlan, args),

    match_logo: (token: string, args: unknown) =>
      runImageTool(context, token, 'SessionMatchLogoArgs', matchLogoPlan, args),

    preview_images: (token: string, args: unknown) =>
      runImageTool(context, token, 'SessionPreviewImagesArgs', previewImagesPlan, args),

    propose_images: (token: string, args: unknown) =>
      withSession(
        context,
        token,
        { capture: true, lot: (principal) => publicationLot(principal, args, 'propose_images') },
        async (client, principal, capture, onWriter) => {
          const proposal = imagesProposal(principal, args, await currentMatch(client, principal))
          const deliverable = await deliverableVersions(client, principal)
          const { pages, pageOf } = await recipePages(
            client,
            principal.batchId,
            deliverable,
            proposal.images.map((image, index) => ({
              recipe: image.recipe,
              path: `/proposal/images/${index}/recipe`,
            })),
          )
          await requireLotScope(client, principal.batchId, proposal.subject_id, pages, pageOf)
          const { id, streamId } = await publish(client, principal, capture!, onWriter, proposal)
          await storeProposalImages(client, principal.batchId, id, proposal)
          await appendEvent(client, streamId, 'processing_changed', { batch_id: principal.batchId })
          return ok(client, principal, { id })
        },
      ),
  }
}
