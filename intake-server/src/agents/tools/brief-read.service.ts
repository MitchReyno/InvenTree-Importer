import type { Pool, PoolClient } from 'pg'
import { transaction } from '#/db/database.ts'
import type {
  CaptureSnapshotDto,
  ProcessingInputV7Dto,
  SessionBriefDto,
  SessionBriefPageDto,
} from '@invimport/contracts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { MediaInputContextDto } from '@invimport/contracts/media'
import { readBatchMediaContext, readMediaInputScopeResults } from '#/media/inputs.service.ts'
import { removedVersionIds } from '#/media/removal/removal.service.ts'
import { activeMediaGroups } from '#/media/context.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import {
  assembleBrief,
  lotEvidenceEntries,
  readBriefInstructions,
  type BriefScope,
  type BriefVersion,
} from '#/processing/brief/brief.service.ts'
import { withoutRemovedMedia } from '#/processing/brief/brief-removal.service.ts'
import {
  briefDigest,
  briefPages,
  briefViewKeepable,
  keepCurrentView,
  keptCurrentView,
  lastReadEntries,
  pageToken,
  readPageToken,
  sealedBriefPage,
  type BriefPageCursor,
} from '#/processing/brief/brief-pages.service.ts'
import { ProcessingError, processingSubjectScope } from '#/processing/model.ts'
import { briefScope } from '#/processing/session-input.ts'
import type { SessionPrincipal } from './capability.service.ts'
import { estimateEvidenceMoved } from './estimate-evidence.ts'
import { refuse, ToolRefusal } from './refusal.ts'
import { lockBriefView, selectDeliveredVersions } from './history.repository.ts'

/** What a read asks for: a page token, the sealed revision, or (with neither) the current view. */
export interface BriefReadRequest {
  revision?: string
  page_token?: string
}

type StagePrincipal = SessionPrincipal & { manifest: ProcessingInputV7Dto }

const UNAVAILABLE =
  'That brief revision is no longer kept. Read the current view again without a page_token.'

/** The principal of a `/7` session, or a refusal for an earlier session, which has no brief. */
export function stagePrincipal(principal: SessionPrincipal): StagePrincipal {
  if (principal.manifest.schema_version !== 'bench-intake-input/7') {
    refuse('tool_not_allowed', 'Only stage sessions have a brief to read.')
  }
  return principal as StagePrincipal
}

/**
 * The versions the session may fetch now: those its input pinned (originals only for the lead)
 * and those sent to it since as evidence notices, less any the operator removed.
 */
async function currentVersions(client: PoolClient, principal: StagePrincipal) {
  const sealed = briefScope(principal.manifest).versions
  const notices = await selectDeliveredVersions(client, principal.lineageId, principal.batchId)
  const versions: BriefVersion[] = [...sealed]
  for (const row of notices.rows) {
    if (!versions.some((version) => version.versionId === row.version_id)) {
      versions.push({
        evidenceId: row.evidence_id,
        versionId: row.version_id,
        digest: row.digest,
        mediaType: row.media_type,
      })
    }
  }
  const removed = await removedVersionIds(
    client,
    principal.batchId,
    versions.map((version) => version.versionId),
  )
  return versions.filter((version) => !removed.has(version.versionId))
}

/**
 * The group and evidence notes of the session's media scope now. When a lot's scope can't be read
 * (its media isn't ready, or is over the input limits), the sealed ones that still apply: of
 * evidence with a version not removed, and of groups not retired.
 */
async function currentMediaContext(
  client: PoolClient,
  config: ProcessingConfig,
  principal: StagePrincipal,
  snapshot: CaptureSnapshotDto,
  sealed: MediaInputContextDto,
  versions: readonly BriefVersion[],
): Promise<MediaInputContextDto> {
  const lotId = principal.manifest.subject_id
  if (lotId === null) {
    return readBatchMediaContext(client, config, principal.batchId)
  }
  const [result] = await readMediaInputScopeResults(client, config, principal.batchId, [
    processingSubjectScope(snapshot, lotId),
  ])
  if (result.kind === 'ready') {
    return result.inputs.context
  }
  const live = await activeMediaGroups(client, principal.batchId)
  return sealedContextNow(
    sealed,
    versions.map((version) => version.evidenceId),
    live.map((group) => group.id),
  )
}

/** The sealed media notes that still apply: of evidence still current, and of groups not retired. */
export function sealedContextNow(
  sealed: MediaInputContextDto,
  evidenceIds: readonly string[],
  groupIds: readonly string[],
): MediaInputContextDto {
  const evidence = new Set(evidenceIds)
  const groups = new Set(groupIds)
  return {
    groups: sealed.groups.filter((group) => groups.has(group.id)),
    evidenceNotes: sealed.evidenceNotes.filter((item) => evidence.has(item.evidenceId)),
  }
}

/** The session's sealed scope with the versions and media notes it has now. */
async function currentScope(
  client: PoolClient,
  config: ProcessingConfig,
  principal: StagePrincipal,
  snapshot: CaptureSnapshotDto,
): Promise<BriefScope> {
  const sealed = briefScope(principal.manifest)
  const versions = await currentVersions(client, principal)
  return {
    ...sealed,
    versions,
    mediaContext: await currentMediaContext(
      client,
      config,
      principal,
      snapshot,
      sealed.mediaContext,
      versions,
    ),
  }
}

/** The session's brief as it would be sealed now, from current capture and retained state. */
async function currentBrief(
  client: PoolClient,
  config: ProcessingConfig,
  principal: StagePrincipal,
): Promise<SessionBriefDto> {
  const { snapshot } = await captureInTransaction(client, config, principal.batchId)
  const scope = await currentScope(client, config, principal, snapshot)
  return assembleBrief(client, config, snapshot, scope)
}

/**
 * Refuses a lot's estimate unless what the lot rests on is still what the session last read. The
 * caller holds the capture batch lock, which Review's removals, notes and edits take too.
 */
export async function requireEstimateEvidenceRead(
  client: PoolClient,
  config: ProcessingConfig,
  session: SessionPrincipal,
  snapshot: CaptureSnapshotDto,
  lotId: string,
) {
  const principal = stagePrincipal(session)
  const { attemptId, inputId, manifest } = principal
  const read = await lastReadEntries(client, attemptId, inputId, manifest.brief)
  const scope = await currentScope(client, config, principal, snapshot)
  const instructions = await readBriefInstructions(client, principal.batchId)
  if (estimateEvidenceMoved(read, lotEvidenceEntries(snapshot, scope, instructions), lotId)) {
    refuse(
      'stale',
      'The lot’s photos, notes or observations changed since you last read your brief; read your brief again and count the lot from it.',
    )
  }
}

/**
 * The cursor a read starts from: the token's, the sealed brief's first page, or the current
 * view's first page, which the caller keeps once the read's snapshot has committed.
 */
function startingCursor(
  principal: StagePrincipal,
  request: BriefReadRequest,
  current: SessionBriefDto,
): BriefPageCursor {
  const sealed = principal.manifest.brief
  if (request.page_token !== undefined) {
    const cursor = readPageToken(request.page_token)
    if (!cursor || cursor.attemptId !== principal.attemptId) {
      throw new ToolRefusal('validation_failed', 'That page_token is not one of this session’s.', [
        { path: '/page_token', rule: 'schema', reason: 'Use a page_token this session was given.' },
      ])
    }
    return cursor
  }
  if (request.revision !== undefined) {
    if (request.revision !== sealed.revision) {
      refuse('brief_revision_unavailable', UNAVAILABLE)
    }
    return { attemptId: principal.attemptId, view: 'sealed', digest: sealed.sha256, page: 1 }
  }
  return {
    attemptId: principal.attemptId,
    view: 'current',
    digest: briefDigest(current),
    page: 1,
  }
}

/** A current view's header, page count and one page's entries, with the view itself. */
function pageOf(view: SessionBriefDto, cursor: BriefPageCursor) {
  const pages = briefPages(view)
  if (cursor.page > pages.length) {
    refuse('brief_revision_unavailable', UNAVAILABLE)
  }
  return {
    header: view,
    pageCount: pages.length,
    entries: pages[cursor.page - 1].page.entries,
    view,
  }
}

/**
 * The page a cursor names: the sealed brief's, the current brief just assembled (its first
 * read), or a kept current view's.
 */
async function viewPage(
  client: PoolClient,
  principal: StagePrincipal,
  cursor: BriefPageCursor,
  current: SessionBriefDto,
  fresh: boolean,
) {
  const sealed = principal.manifest.brief
  if (cursor.view === 'sealed') {
    if (cursor.digest !== sealed.sha256 || cursor.page > sealed.pages.length) {
      refuse('brief_revision_unavailable', UNAVAILABLE)
    }
    return {
      header: sealed,
      pageCount: sealed.pages.length,
      entries: await sealedBriefPage(client, principal.inputId, sealed, cursor.page),
      view: null,
    }
  }
  if (fresh) {
    return pageOf(current, cursor)
  }
  const kept =
    (await keptCurrentView(client, principal.attemptId, cursor.digest)) ??
    refuse('brief_revision_unavailable', UNAVAILABLE)
  if (kept.lot_id !== principal.manifest.subject_id) {
    refuse('brief_revision_unavailable', UNAVAILABLE)
  }
  return pageOf(kept, cursor)
}

/**
 * A page read, and the current view it read, which the caller keeps (or keeps again, counting
 * it as read now) before the page's token is used. Null for a sealed page.
 */
export interface BriefRead {
  page: SessionBriefPageDto
  keep: SessionBriefDto | null
}

/**
 * One page of a `/7` session's brief, read in the caller's snapshot. A page token continues the
 * view it came from, even after an edit; each page says whether the current brief differs from
 * it. A current-view read returns its view to keep (`retainBriefView`) before the page's token
 * is used.
 */
export async function readBriefPage(
  client: PoolClient,
  config: ProcessingConfig,
  principal: StagePrincipal,
  request: BriefReadRequest,
): Promise<BriefRead> {
  try {
    const current = await currentBrief(client, config, principal)
    const cursor = startingCursor(principal, request, current)
    const fresh = request.page_token === undefined && cursor.view === 'current'
    if (fresh && !briefViewKeepable(current)) {
      refuse('brief_revision_unavailable', UNAVAILABLE)
    }
    const {
      header,
      pageCount,
      entries: viewed,
      view,
    } = await viewPage(client, principal, cursor, current, fresh)
    // A sealed page or a kept view may hold evidence removed since; it isn't served.
    const entries = await withoutRemovedMedia(client, principal.batchId, viewed)
    return {
      page: {
        view: cursor.view,
        stage: header.stage,
        lot_id: header.lot_id,
        revision: header.revision,
        sha256: cursor.digest,
        sections: header.sections,
        page: cursor.page,
        page_count: pageCount,
        entries,
        next_page_token:
          cursor.page < pageCount ? pageToken({ ...cursor, page: cursor.page + 1 }) : null,
        newer: briefDigest(current) === cursor.digest ? null : { revision: current.revision },
      },
      keep: view,
    }
  } catch (error) {
    // A view past the page bound can't be paged; the session reads again later.
    if (error instanceof ProcessingError && error.code === 'processing_input_capacity') {
      refuse('brief_revision_unavailable', UNAVAILABLE)
    }
    throw error
  }
}

/**
 * Keeps the current view a read used, in its own transaction serialized per attempt: a view a
 * read started is added, and a continued one is kept again with its read time renewed, even if a
 * read at once had dropped it meanwhile. Reads at once can't break the bound or fail on each
 * other's insert, and the views kept are the ones read most recently.
 */
export async function retainBriefView(pool: Pool, attemptId: string, read: BriefRead) {
  const view = read.keep
  if (!view) {
    return
  }
  await transaction(pool, async (client) => {
    await lockBriefView(client, attemptId)
    await keepCurrentView(client, attemptId, view)
  })
}
