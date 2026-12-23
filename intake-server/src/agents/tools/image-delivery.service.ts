import {
  evidenceDescription,
  evidenceVersionSource,
  versionPreviewPages,
} from '#/media/reads.service.ts'
import type {
  ProcessingMediaSourceDto,
  SessionPhotoViewDto,
  SessionFetchEvidenceArgsDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { appendEvent, sha256 } from '#/db/authority.ts'
import { principalForLot, resolveSessionCapability } from './capability.service.ts'
import { refuse, ToolRefusal } from './refusal.ts'
import { appendSessionOutbox } from './outbox.service.ts'
import sharp from 'sharp'
import { regionCropCache } from '#/media/region-crops.ts'
import {
  SESSION_IMAGE_BUDGET_BYTES,
  LEAD_PREVIEW_LONG_EDGE,
  AGENT_IMAGE_LONG_EDGE,
  AGENT_IMAGE_MAX_BYTES,
  type SessionToolContext,
  type DeliveredPages,
  type DeliveredMedia,
  type DeliveredPage,
  type SessionToolOutput,
} from './session-tool-context.ts'
import {
  deliverableVersions,
  refuseRemovedVersions,
  requireLiveMediaLot,
} from './evidence-scope.service.ts'
import {
  shareBatchStream,
  withMediaSession,
  requireRunningSession,
  principalPending,
  refusalOutput,
  ok,
} from './session-envelope.service.ts'

export function evidenceImageMode(value: string | undefined) {
  if (value === undefined || value === '' || value === 'preview') {
    return 'preview'
  }
  if (value === 'original') {
    return 'original'
  }
  throw new Error('invalid_vm_evidence_image')
}

/** JPEG qualities tried in turn until an image fits `AGENT_IMAGE_MAX_BYTES`. */
const JPEG_QUALITIES = [90, 80, 70, 60]
const SCALE_DECIMALS = 10_000

export interface DeliveredImage {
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
export async function boundedImage(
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
export async function fetchEvidenceImage(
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
export function imageBudgetApplies(context: SessionToolContext) {
  return context.evidenceDelivery === 'inline'
}

/** Reserves image bytes for a provider run; false when they would exceed its budget. */
export function reserveImageBudget(context: SessionToolContext, run: string, bytes: number) {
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

export function releaseImageBudget(context: SessionToolContext, run: string, bytes: number) {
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

/**
 * An image tool's final decision, once its image is ready to send: under the batch's share lock,
 * then the session's, as `finishEvidenceFetch` takes them, the session must still be running and
 * none of its photos removed, so a removal either commits first and withholds the image or waits.
 */
export async function finishImageTool(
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
