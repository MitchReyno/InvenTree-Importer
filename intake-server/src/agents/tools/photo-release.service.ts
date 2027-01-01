import type { Pool, PoolClient } from 'pg'
import { transaction } from '#/db/database.ts'
import { appendSessionOutbox } from './outbox.service.ts'
import { lockSessionRow } from '#/agents/session/sessions.repository.ts'
import { selectReleasedPages, selectViewRelease } from './outbox.repository.ts'

/**
 * Records that the image of one of an attempt's photo views was handed to the provider. Only the
 * component that handed it over records it, after the handover; a view that has no release, such
 * as a withheld reply, can't be cited. Recording a view twice keeps the first release.
 */
export async function recordPhotoRelease(pool: Pool, attemptId: string, viewSeq: string) {
  await transaction(pool, async (client) => {
    // The session row's lock first, as every outbox append takes it: a release committed by a
    // racing call is then visible to the check below, which runs after the lock is held.
    await lockSessionRow(client, attemptId)
    const views = await selectViewRelease(client, attemptId, viewSeq)
    const view = views.rows[0]
    if (!view) {
      throw new Error('photo_view_not_found')
    }
    if (view.released) {
      return
    }
    await appendSessionOutbox(client, attemptId, {
      kind: 'photo_release',
      payload: { view_seq: viewSeq },
    })
  })
}

/** The pages of each evidence version whose view was released to an attempt, by version. */
export async function releasedPages(client: PoolClient, attemptId: string) {
  const rows = await selectReleasedPages(client, attemptId)
  const pages = new Map<string, Set<number>>()
  for (const row of rows.rows) {
    const versionPages = pages.get(row.version_id) ?? new Set<number>()
    versionPages.add(row.page)
    pages.set(row.version_id, versionPages)
  }
  return pages
}
