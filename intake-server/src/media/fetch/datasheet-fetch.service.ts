import type { Pool, PoolClient } from 'pg'
import {
  DATASHEET_FETCH_BUDGET_MS,
  DATASHEET_SOCKET_MARGIN_MS,
  type MediaDatasheetFetchDto,
} from '@invimport/contracts'
import { isMediaLabel } from '@invimport/contracts/media'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { fail, type CaptureBinding } from '#/capture/model.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { clock } from '#/time/clock.ts'
import type { BlobStore } from '../blobs/blob-store.service.ts'
import { idempotentMedia } from '../encoding.service.ts'
import { lockMediaBatch, requireUploadCapacity } from '../batches.service.ts'
import { retainOriginal } from '../media.service.ts'
import { requireActiveLot } from '../edit-checks.ts'
import { refuseFetch } from './fetch-refusal.ts'
import type { PdfFetcher } from './source-fetch.ts'

/** How long Fetch PDF's connection may be silent: the fetch, and what is done around it. */
export const FETCH_CONNECTION_MS = DATASHEET_FETCH_BUDGET_MS + DATASHEET_SOCKET_MARGIN_MS

/** The datasheet address Research has on the lot now, if any. */
export type ResearchDatasheetUrl = (
  client: PoolClient,
  lotId: string,
) => Promise<string | undefined>

export interface DatasheetSources {
  researchUrl: ResearchDatasheetUrl
  fetch: PdfFetcher
}

/** The command has no retained reply yet, so its file still has to be fetched. */
class NotFetchedYet extends IntakeError {
  readonly code = 'datasheet_not_fetched_yet'
}

/** The file's own name in its address, or the site's. */
export function fetchedLabel(address: string) {
  const url = new URL(address)
  const segment = url.pathname.split('/').at(-1) ?? ''
  let name = segment
  try {
    name = decodeURIComponent(segment)
  } catch {
    // A malformed escape is shown as it was written.
  }
  const label = [...name].slice(0, 256).join('')
  return isMediaLabel(label) ? label : url.hostname.slice(0, 256)
}

/**
 * Fetch PDF: retains the datasheet at the address Research found for a lot, as an upload that also
 * records where and when it was fetched. The request names the address the operator saw, and it
 * must still be the lot's; no other address is ever fetched. The fetch holds no transaction, so
 * everything is checked again before anything is kept.
 */
export async function fetchDatasheet(
  pool: Pool,
  binding: CaptureBinding,
  store: BlobStore,
  { researchUrl, fetch }: DatasheetSources,
  batchId: string,
  key: string,
  request: MediaDatasheetFetchDto,
) {
  const scope = {
    actorId: binding.actorId,
    action: 'media_datasheet_fetch',
    resourceKey: `${binding.targetId}:${binding.targetContextId}:${batchId}`,
    key,
  }

  async function requireCurrent(
    client: PoolClient,
    { snapshot }: Awaited<ReturnType<typeof captureInTransaction>>,
  ) {
    if (snapshot.archived) {
      fail('batch_archived', 409)
    }
    if (!snapshot.lots.some((lot) => lot.id === request.lot_id)) {
      fail('not_found', 404)
    }
    requireActiveLot(snapshot, request.lot_id)
    if ((await researchUrl(client, request.lot_id)) !== request.url) {
      refuseFetch('datasheet_url_changed')
    }
    await requireUploadCapacity(client, batchId)
  }

  try {
    return await transaction(pool, (client) =>
      idempotentMedia(client, scope, request, async () => {
        await requireCurrent(client, await captureInTransaction(client, binding, batchId))
        throw new NotFetchedYet()
      }),
    )
  } catch (error) {
    if (!(error instanceof NotFetchedYet)) {
      throw error
    }
  }

  const fetched = await fetch(request.url).catch((refusal: unknown) => ({ refusal }))
  const fetchedAt = clock.wallNow()

  return transaction(pool, (client) =>
    idempotentMedia(client, scope, request, async () => {
      // Thrown only here, since an earlier send of this command may have kept the file meanwhile.
      if ('refusal' in fetched) {
        throw fetched.refusal
      }
      // Adding a file overwrites nothing, so it needs no media revision to still be current.
      const capture = await lockMediaBatch(client, binding, batchId, null)
      await requireCurrent(client, capture)
      return retainOriginal(client, binding, store, capture.streamId, {
        batchId,
        label: fetchedLabel(fetched.url),
        bytes: fetched.bytes,
        source: { sourceUrl: request.url, fetchedAt },
      })
    }),
  )
}
