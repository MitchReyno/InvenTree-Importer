import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { validate } from '@invimport/contracts'
import { processingFixture } from './processing.ts'
import { lotSession } from './sessions.ts'
import {
  figure,
  linkToLot,
  mediaRole,
  patternedPage,
  seedPages,
  type FigureSpec,
} from './question-figures.ts'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { transaction } from '#/db/database.ts'
import { issueSessionCapability } from '#/agents/tools/capability.service.ts'
import { recordPhotoRelease } from '#/agents/tools/photo-release.service.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import type { SessionToolContext, SessionToolOutput } from '#/agents/tools/session-tool-context.ts'
import {
  enqueueFigureRenders,
  type FigureRenderRequest,
  type RenderView,
} from '#/media/figure-renders/figure-renders.service.ts'
import { runFigureRenderConsumer } from '#/media/figure-renders/figure-render-consumer.ts'

export type Fixture = Awaited<ReturnType<typeof processingFixture>>

export type Setup = Awaited<ReturnType<typeof figureSession>> & { fixture: Fixture; root: string }

/**
 * A lot session whose manifest holds a 320 × 240 photo and a two-page document (400 × 300 and
 * 300 × 400), with a third photo outside the manifest for an evidence notice and a fourth the
 * session is never given. The web app serves media, and a media role renders figures.
 */
export async function figureSession(fixture: Fixture, root: string) {
  const store = await BlobStore.initialize(
    join(root, 'blobs'),
    await readMediaStoreIdentity(fixture.db.pool),
  )
  await fixture.start({ mediaStore: store })
  const capture = await fixture.seedCapture()
  const batchId = capture.batch.id
  const photo = await seedPages(fixture, store, batchId, {
    label: 'IMG_3020',
    mediaType: 'image/png',
    pages: [await patternedPage(320, 240, 1)],
  })
  const document = await seedPages(fixture, store, batchId, {
    label: 'Datasheet',
    mediaType: 'application/pdf',
    pages: [await patternedPage(400, 300, 2), await patternedPage(300, 400, 3)],
  })
  const noticed = await seedPages(fixture, store, batchId, {
    label: 'IMG_3041',
    mediaType: 'image/png',
    pages: [await patternedPage(240, 180, 4)],
  })
  const never = await seedPages(fixture, store, batchId, {
    label: 'IMG_3099',
    mediaType: 'image/png',
    pages: [await patternedPage(200, 160, 5)],
  })
  await linkToLot(fixture, batchId, photo.evidence, capture.packetA.id, 1)
  await linkToLot(fixture, batchId, document.evidence, capture.packetA.id, 2)
  const session = await lotSession(fixture, capture, capture.packetA)
  const token = await transaction(fixture.runner.pool, (client) =>
    issueSessionCapability(client, session.attempt),
  )
  const context: SessionToolContext = {
    pool: fixture.runner.pool,
    config: fixture.config,
    store,
    evidenceDelivery: 'inline',
    statusIntervalMs: 0,
    imageBudget: new Map(),
    cropCacheDir: join(root, 'crops'),
  }
  const media = await mediaRole(fixture)
  const binding = {
    actorId: fixture.config.actorId,
    targetId: fixture.config.targetId,
    targetContextId: fixture.config.targetContextId,
  }
  const lot = capture.packetA.id
  const photoFigure = (extra: Partial<FigureSpec> = {}) =>
    figure({
      evidence_id: photo.evidence,
      version_id: photo.version,
      page: 1,
      region: { x: 40, y: 30, width: 160, height: 120 },
      ...extra,
    })
  const pageTwoFigure = (extra: Partial<FigureSpec> = {}) =>
    figure({
      evidence_id: document.evidence,
      version_id: document.version,
      page: 2,
      region: { x: 20, y: 60, width: 200, height: 150 },
      quarterTurns: 1,
      ...extra,
    })
  return {
    store,
    capture,
    batchId,
    photo,
    document,
    noticed,
    never,
    session,
    token,
    context,
    tools: sessionTools(context),
    media,
    binding,
    lot,
    photoFigure,
    pageTwoFigure,
  }
}

export async function withFigureSession(run: (setup: Setup) => Promise<void>) {
  const fixture = await processingFixture({ autoStart: false })
  const root = await realpath(await mkdtemp(join(tmpdir(), 'question-figures-')))
  let media: { close: () => Promise<void> } | undefined
  try {
    const setup = await figureSession(fixture, root)
    media = setup.media
    await run({ ...setup, fixture, root })
  } finally {
    await media?.close()
    await fixture.dispose()
    await rm(root, { recursive: true, force: true })
  }
}

export function refusal(output: SessionToolOutput) {
  validate('SessionToolResult', output.result)
  if (output.result.ok) {
    throw new Error(`expected a refusal: ${JSON.stringify(output.result)}`)
  }
  return output.result
}

export function accepted(output: SessionToolOutput) {
  validate('SessionToolResult', output.result)
  if (!output.result.ok) {
    throw new Error(`expected success: ${JSON.stringify(output.result)}`)
  }
  return output.result
}

/** A page fetched and handed to the provider, as a turn's driver records its release. */
export async function fetched(
  setup: Setup,
  evidence: { evidence: string; version: string },
  page = 1,
) {
  const reply = accepted(
    await setup.tools.fetch_evidence(setup.token, {
      evidence_id: evidence.evidence,
      version_id: evidence.version,
      page,
    }),
  )
  await recordPhotoRelease(setup.context.pool, setup.session.attempt, String(reply.view_seq))
  return reply
}

/** Runs the render consumer in this process with an injected renderer until stopped. */
export function consumer(setup: Setup, render: RenderView) {
  const stop = new AbortController()
  const running = runFigureRenderConsumer({
    pool: setup.media.pool,
    store: setup.store,
    binding: setup.binding,
    render,
    signal: stop.signal,
    pollMs: 50,
  })
  return async () => {
    stop.abort()
    await running
  }
}

/** The work's outcome, observed from now so a rejection is never unhandled. */
export async function outcomeOf<T>(work: Promise<T>): Promise<PromiseSettledResult<T>> {
  const [outcome] = await Promise.allSettled([work])
  return outcome
}

export async function renderRows(setup: Setup, purpose: 'view' | 'preview') {
  const rows = await setup.fixture.db.pool.query<{
    id: string
    state: string
    attempts: number
    recipe_digest: Buffer
    xmin: string
  }>(
    `SELECT id, state, attempts, recipe_digest, xmin::text FROM processing_figure_render
     WHERE batch_id=$1 AND purpose=$2 ORDER BY created_at, id`,
    [setup.batchId, purpose],
  )
  return rows.rows
}

/** The view render a stored question's figure shows. */
export async function figureRender(setup: Setup, questionId: string, index: number) {
  const rows = await setup.fixture.db.pool.query<{
    id: string
    state: string
    attempts: number
    view: string | null
    thumb: string | null
  }>(
    `SELECT r.id, r.state, r.attempts, encode(r.view_digest,'hex') AS view,
       encode(r.thumb_digest,'hex') AS thumb
     FROM processing_question_figure f
     JOIN processing_figure_render r ON r.purpose='view' AND r.recipe_digest=f.recipe_digest
     WHERE f.question_id=$1 AND f.figure_index=$2`,
    [questionId, index],
  )
  return rows.rows[0]
}

/** A whole-width strip of a 320 × 240 photo's page, offset by `x`, as a view recipe. */
export function stripRecipe(photo: { version: string; source: { sha256: string } }, x: number) {
  return {
    version: 'bench-intake-view/1' as const,
    source_version_id: photo.version,
    source_digest: photo.source.sha256,
    page: 1,
    page_width: 320,
    page_height: 240,
    view: {
      region: { x, y: 0, width: 32, height: 24 },
      quarter_turns: 0 as const,
      straighten_millidegrees: 0,
    },
  }
}

export async function enqueueOne(setup: Setup, batchId: string, request: FigureRenderRequest) {
  const [id] = await transaction(setup.fixture.runner.pool, (client) =>
    enqueueFigureRenders(client, batchId, [request]),
  )
  return id!
}

/** Waits until some backend is blocked by the backend `pid`, or fails after five seconds. */
export async function untilBlockedBy(setup: Setup, pid: number, what: string) {
  for (let tries = 0; tries < 200; tries += 1) {
    const blocked = await setup.fixture.db.pool.query(
      'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
      [pid],
    )
    if (blocked.rowCount) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`${what} never waited`)
}

/** Resolves with `value` after `ms`, with a cancel that clears the timer. */
export function timeout<T>(ms: number, value: T) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const done = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(value), ms)
  })
  return { done, cancel: () => clearTimeout(timer) }
}

/**
 * Runs `work` while another transaction holds the batch's media revision lock, as a remove or
 * restore edit does, with its removal row written but not yet committed; then commits it.
 */
export async function whileBatchEdited<T>(
  setup: Setup,
  removed: boolean,
  work: () => Promise<T>,
): Promise<T> {
  const editing = await setup.fixture.db.pool.connect()
  let committed = false
  try {
    await editing.query('BEGIN')
    await editing.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('bench-media-batch/1:' || $1, 0))",
      [setup.batchId],
    )
    await editing.query(
      `INSERT INTO media_evidence_removal(id, batch_id, evidence_id, revision, actor_id, removed)
       SELECT $1, $2, $3, coalesce(max(revision), 0) + 1000, $4, $5 FROM media_evidence_removal
       WHERE batch_id=$2 AND evidence_id=$3`,
      [randomUUID(), setup.batchId, setup.photo.evidence, setup.fixture.config.actorId, removed],
    )
    const result = await work()
    await editing.query('COMMIT')
    committed = true
    return result
  } finally {
    if (!committed) {
      await editing.query('ROLLBACK').catch(() => undefined)
    }
    editing.release()
  }
}

export function findById(value: unknown, id: string): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  if (!Array.isArray(value) && (value as { id?: unknown }).id === id) {
    return value as Record<string, unknown>
  }
  for (const child of Object.values(value)) {
    const found = findById(child, id)
    if (found) {
      return found
    }
  }
  return undefined
}
