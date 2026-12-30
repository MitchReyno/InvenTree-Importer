import { readBoundedBody } from '#/capture/bounded-body.ts'
import { decodeInventoryObservation } from '#/capture/read.ts'
import { catalogueReader, type CatalogueTarget } from '#/capture/catalogue.ts'
import { recordGone } from '#/execution/response.ts'
import { matchReader, type MatchTarget } from '#/inventory/match-reads.ts'
import type { ReadOperation } from '#/inventory/transport.ts'
import type { LookupReaders } from './inventree.service.ts'

/** The two read-only list calls and the detail read a lookup makes. */
export type LookupTarget = CatalogueTarget & MatchTarget

/** InvenTree's name for each record a lookup reads, which its missing-record reply gives. */
const MODELS = {
  get_category: 'PartCategory',
  get_company: 'Company',
  get_parameter_template: 'ParameterTemplate',
  get_category_parameter: 'PartCategoryParameterTemplate',
} as const

const isLookedUp = (kind: ReadOperation['kind']): kind is keyof typeof MODELS => kind in MODELS

/** Far more than InvenTree's missing-record reply, which is one short sentence. */
const MISSING_BODY_MAX_BYTES = 1024
const BODY_DEADLINE_MS = 5000
/** The same bound the operator's own reads keep (`captureRead`). */
const LINK_BODY_MAX_BYTES = 64 * 1024

/**
 * A 404 passes only when it is InvenTree's own for the record. A proxy's page or an unknown route
 * leaves it unknown whether InvenTree has the record, so it becomes a failed read.
 */
async function ownMissing({ kind }: ReadOperation, response: Response): Promise<Response> {
  if (response.status !== 404 || !response.body || !isLookedUp(kind)) {
    return response.status === 404 ? new Response(null, { status: 502 }) : response
  }
  const body = await readBoundedBody(response.body, MISSING_BODY_MAX_BYTES, BODY_DEADLINE_MS)
  return new Response(null, { status: recordGone(404, body, MODELS[kind]) ? 404 : 502 })
}

const unread = async () => new Response(null, { status: 404 })

/** Readers of the lookups' own, so a session's reads never make the operator's pickers busy. */
export function lookupReaders(target: LookupTarget): LookupReaders {
  const { targetContextId, list, matchList } = target

  const read = async (operation: ReadOperation) =>
    ownMissing(operation, await target.read(operation))

  return {
    catalogue: {
      // A numeric search also reads that ID for the pickers. No lookup uses the answer, so it isn't
      // asked for, and can't lose the matches.
      search: catalogueReader({ list, read: unread, targetContextId }).search,
      record: catalogueReader({ list, read, targetContextId }).record,
    },
    match: matchReader({ matchList, read, targetContextId }),
    // Decoded as the operator's reads are, so either's observation of a link is the same.
    async link(pk) {
      const response = await read({ kind: 'get_category_parameter', pk })
      if (response.status === 404) {
        return 'not_found'
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw new Error('link_read_unavailable')
      }
      const bytes = await readBoundedBody(response.body, LINK_BODY_MAX_BYTES, BODY_DEADLINE_MS)
      const { label, mapping } = decodeInventoryObservation(
        { model: 'category_parameter', pk },
        bytes,
      )
      return { label, mapping }
    },
  }
}
