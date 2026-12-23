import type { PoolClient } from 'pg'
import type {
  validate,
  SessionInspectRegionArgsDto,
  SessionMatchLogoArgsDto,
  SessionPreviewImagesArgsDto,
  SessionToolImageDto,
  SessionToolErrorDto,
} from '@invimport/contracts'
import { sha256 } from '#/db/authority.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { capabilityDigest, type SessionPrincipal } from './capability.service.ts'
import { refuse } from './refusal.ts'
import { DecoderDispatcherBusyError } from '#/media/dispatcher-client.ts'
import { MEDIA_PREVIEW_MAX_BYTES, PREVIEW_MAX_PAGES } from '@invimport/contracts/media'
import {
  namedToolPage,
  recipePages,
  requireDecoderLabel,
  requireRegionInPage,
  type DeliverableVersion,
  type SessionImageOperations,
  type ToolPage,
} from './image-tools.service.ts'
import {
  SESSION_IMAGE_BUDGET_BYTES,
  AGENT_IMAGE_LONG_EDGE,
  type SessionToolContext,
  type SessionToolOutput,
} from './session-tool-context.ts'
import { deliverableVersions } from './evidence-scope.service.ts'
import { withMediaSession, ok } from './session-envelope.service.ts'
import {
  boundedImage,
  imageBudgetApplies,
  reserveImageBudget,
  releaseImageBudget,
  finishImageTool,
} from './image-delivery.service.ts'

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

/**
 * Runs an image tool: the session's authority and the request are checked in a transaction, the
 * page previews are read and the decoder runs outside it, and the image comes back within the
 * run's image budget. Nothing is recorded: these images grant no citation.
 */
export async function runImageTool<T extends { lot_id?: string }>(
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

export function inspectRegionPlan(input: SessionInspectRegionArgsDto) {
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

export function matchLogoPlan(input: SessionMatchLogoArgsDto) {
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

export function previewImagesPlan(input: SessionPreviewImagesArgsDto) {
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
