import type { PoolClient } from 'pg'
import type { ProcessingInputV7Dto, SessionInputDto } from '@invimport/contracts'
import { pendingSessionInbox } from '#/agents/tools/inbox.service.ts'
import { withoutRemovedMedia } from '#/processing/brief/brief-removal.service.ts'
import { lotGroupOf, type LotGroup } from '#/processing/lot-groups.service.ts'
import { jobOpenQuestion } from '#/processing/reads.service.ts'
import { groupOpenQuestions } from '../group/group-turn.service.ts'
import { groupPendingInbox } from '../lot-delivery.service.ts'

async function openQuestions(client: PoolClient, jobId: string) {
  const open = await jobOpenQuestion(client, jobId)
  return open.length > 0
}

/** Open questions of the session: its job's, or for a lot group any of its active lots'. */
export async function openQuestionsOf(client: PoolClient, attemptId: string, jobId: string) {
  if (await lotGroupOf(client, attemptId)) {
    return groupOpenQuestions(client, attemptId)
  }
  return openQuestions(client, jobId)
}

/**
 * The input the opening is rendered from: for `/7`, its sealed brief's inline pages without
 * evidence removed since sealing, which never reaches a session. The sealed bytes are unchanged.
 */
export async function openingManifest(client: PoolClient, manifest: SessionInputDto) {
  if (manifest.schema_version !== 'bench-intake-input/7') {
    return manifest
  }
  return { ...manifest, brief: await openingBriefForInput(client, manifest) }
}

export async function openingBriefForInput(client: PoolClient, manifest: ProcessingInputV7Dto) {
  const pages = await Promise.all(
    manifest.brief.pages.map(async (page) =>
      page.entries
        ? { ...page, entries: await withoutRemovedMedia(client, manifest.batch_id, page.entries) }
        : page,
    ),
  )
  return { ...manifest.brief, pages }
}

/** The new inbox items a turn's first prompt counts. */
export async function turnPending(
  client: PoolClient,
  turn: { group: LotGroup | undefined; jobId: string },
  attemptId: string,
) {
  return turn.group
    ? groupPendingInbox(client, turn.group, true)
    : pendingSessionInbox(client, turn.jobId, attemptId)
}

/** A claim that put its session back without a turn, with the state it settled in. */
