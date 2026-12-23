import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import type { Pool } from 'pg'
import type { SessionToolResultDto } from '@invimport/contracts'
import type { lockCaptureForInputSettlement } from '#/capture/capture.service.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import type { SessionImageOperations } from './image-tools.service.ts'

export const SESSION_IMAGE_BUDGET_BYTES = 8 * 1024 * 1024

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

export interface SessionToolOutput {
  result: SessionToolResultDto
  images?: { mediaType: string; base64: string }[]
}

export type LockedCapture = Awaited<ReturnType<typeof lockCaptureForInputSettlement>>
