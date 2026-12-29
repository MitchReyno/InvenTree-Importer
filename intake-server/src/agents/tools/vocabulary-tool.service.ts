import {
  CATALOGUE_LOOKUP_KINDS,
  type BriefVocabularyEntryDto,
  type CaptureObservationDto,
  type CatalogueLookupDto,
  type CatalogueLookupKindDto,
  type SessionReadVocabularyArgsDto,
} from '@invimport/contracts'
import { observationsInTransaction } from '#/capture/capture.service.ts'
import { storableText } from '#/db/storable-text.ts'
import {
  requestLookup,
  settledLookup,
  type SettledLookup,
} from '#/agents/catalogue-lookup/ask.service.ts'
import type { FoundCategory, FoundCompany } from '#/agents/catalogue-lookup/lookup-model.ts'
import { catalogueVocabulary } from '#/processing/vocabulary.ts'
import { refuse, ToolRefusal } from './refusal.ts'
import { ok, validated, withSession } from './session-envelope.service.ts'
import type { SessionToolContext, SessionToolOutput } from './session-tool-context.ts'
import { vocabularyPage } from './stage-reads.service.ts'

const isLookupKind = (kind: string | undefined): kind is CatalogueLookupKindDto =>
  (CATALOGUE_LOOKUP_KINDS as readonly (string | undefined)[]).includes(kind)

/** The search to make of InvenTree, or null when the call asks for none. */
function inventreeSearch({ kind, search, page_token }: SessionReadVocabularyArgsDto) {
  if (!isLookupKind(kind) || search === undefined || page_token !== undefined) {
    return null
  }
  const query = search.trim()
  if (!query || /\p{Cc}/u.test(query) || !storableText(query)) {
    throw new ToolRefusal('validation_failed', 'Search by plain text.', [
      { path: '/search', rule: 'schema', reason: 'Give words, without line breaks or tabs.' },
    ])
  }
  return { model: kind, query }
}

/** The one record the call asks for by ID, or null when it asks for none. */
function inventreeRecord({ kind, pk, ...more }: SessionReadVocabularyArgsDto) {
  if (pk === undefined) {
    return null
  }
  if (!isLookupKind(kind) || Object.keys(more).length > 0) {
    throw new ToolRefusal('validation_failed', 'To read one record, send its kind and pk alone.', [
      {
        path: '/pk',
        rule: 'schema',
        reason: `Send kind (${CATALOGUE_LOOKUP_KINDS.join(' or ')}) with it, and leave out search and page_token.`,
      },
    ])
  }
  return { model: kind, pk }
}

/** The batch's records of a kind Research can cite, oldest read first, so the last of one ID is its latest. */
function heldRecords(
  observations: readonly CaptureObservationDto[],
  targetContextId: string,
  kind: CatalogueLookupKindDto,
) {
  const entries = new Map(
    catalogueVocabulary(observations, targetContextId).map((entry) => [
      entry.reference.observation_id,
      entry,
    ]),
  )
  return observations.flatMap(({ id, model }) => {
    const entry = model === kind ? entries.get(id) : undefined
    return entry ? [entry] : []
  })
}

const oneEntry = (entry: BriefVocabularyEntryDto) => ({
  vocabulary: { entries: [entry], total: 1 },
})

/** What to do about a record with no reference to cite, so a match already found isn't lost. */
const PROPOSE_NEW =
  'propose it as new. If a search listed the record, name it first in your reason, so the operator can choose it. If not, say InvenTree was not checked.'

const UNREAD = {
  code: 'tool_unavailable',
  says: ({ model }: { model: string }) =>
    `InvenTree couldn't be read, so it isn't known whether it has this ${model}. Carry on: ${PROPOSE_NEW}`,
} as const

/** Why a record asked for by ID has no reference to cite, by how its lookup ended. */
const REFUSALS = {
  not_found: {
    code: 'validation_failed',
    says: ({ model, pk }: { model: string; pk: string }) =>
      `InvenTree has no ${model} ${pk}. Search for it by name.`,
  },
  parent_only: {
    code: 'validation_failed',
    says: ({ pk }: { pk: string }) =>
      `Category ${pk} holds only subcategories, so a Part can't go in it. Choose one under it.`,
  },
  full: {
    code: 'capacity_reached',
    says: ({ model, pk }: { model: string; pk: string }) =>
      `InvenTree has ${model} ${pk}, but Research can add no more records to this batch. Choose one it has, or propose yours as new and name ${model} ${pk} first in your reason, so the operator can choose it.`,
  },
  unavailable: UNREAD,
  expired: UNREAD,
  // Neither ends a lookup without its record, short of a fault.
  pending: UNREAD,
  answered: UNREAD,
} as const

/** What InvenTree answered a search with, each match with its reference when the batch holds it. */
function searched(
  model: CatalogueLookupKindDto,
  lookup: SettledLookup,
  held: readonly BriefVocabularyEntryDto[],
): CatalogueLookupDto {
  if (lookup.state !== 'answered') {
    return { state: 'not_searched', reason: 'unavailable' }
  }
  const references = new Map(held.map(({ reference }) => [reference.pk, reference]))

  const cited = (pk: string) => {
    const reference = references.get(pk)
    return reference ? { reference } : {}
  }

  const total = lookup.total!
  if (model === 'company') {
    const results = (lookup.matches as FoundCompany[]).map(({ pk, name, manufacturer }) => ({
      pk,
      name,
      ...(manufacturer ? {} : { not_manufacturer: true as const }),
      ...cited(pk),
    }))
    return { state: 'searched', kind: model, results, total }
  }
  const results = (lookup.matches as FoundCategory[]).map(({ pk, name, path, structural }) => ({
    pk,
    name,
    path,
    ...(structural ? { parent_only: true as const } : cited(pk)),
  }))
  return { state: 'searched', kind: model, results, total }
}

/**
 * `read_vocabulary`: the batch's catalogue records, and for the kinds a lookup covers
 * InvenTree's too. The call is checked and its lookup requested in one transaction, waited for
 * outside any, then answered in another that checks the session again.
 */
export async function readVocabularyTool(
  context: SessionToolContext,
  token: string,
  args: unknown,
): Promise<SessionToolOutput> {
  const { config } = context
  let input: SessionReadVocabularyArgsDto = {}
  let lookupId: string | null = null
  let limited = false
  const first = await withSession(context, token, { capture: false }, async (client, principal) => {
    input = validated<SessionReadVocabularyArgsDto>('SessionReadVocabularyArgs', args)
    if (principal.manifest.stage !== 'research') {
      refuse('tool_not_allowed', 'Only Research sessions look up the catalogue vocabulary.')
    }
    const observations = await observationsInTransaction(client, config, principal.batchId)
    const record = inventreeRecord(input)
    if (record) {
      const held = heldRecords(observations, config.targetContextId, record.model)
      const entry = held.findLast(({ reference }) => reference.pk === record.pk)
      if (entry) {
        return ok(client, principal, oneEntry(entry))
      }
      lookupId =
        (await requestLookup(client, config, principal, record)) ??
        refuse(
          'capacity_reached',
          `This session has made all its InvenTree lookups. Choose a record the batch has, or ${PROPOSE_NEW}`,
        )
      return ok(client, principal)
    }
    const search = inventreeSearch(input)
    if (search) {
      lookupId = await requestLookup(client, config, principal, search)
      limited = lookupId === null
    }
    return ok(client, principal, {
      ...vocabularyPage(observations, config.targetContextId, input),
      ...(limited
        ? { inventree: { state: 'not_searched' as const, reason: 'limit_reached' as const } }
        : {}),
    })
  })
  if (!first.result.ok || lookupId === null) {
    return first
  }

  const lookup = await settledLookup(context.pool, lookupId)
  return withSession(context, token, { capture: false }, async (client, principal) => {
    // Requested only for a kind a lookup covers.
    const model = input.kind as CatalogueLookupKindDto
    // Read again, and once: the batch may have gained records while InvenTree was searched, and the
    // answer's two lists must show the same ones.
    const observations = await observationsInTransaction(client, config, principal.batchId)
    const held = heldRecords(observations, config.targetContextId, model)
    if (input.pk !== undefined) {
      // Another session or the operator may have read it meanwhile, whatever kept this read back.
      const citable = lookup.state !== 'not_found' && lookup.state !== 'parent_only'
      const entry = citable
        ? held.findLast(({ reference }) => reference.pk === input.pk)
        : undefined
      return entry
        ? ok(client, principal, oneEntry(entry))
        : refuse(REFUSALS[lookup.state].code, REFUSALS[lookup.state].says({ model, pk: input.pk }))
    }
    return ok(client, principal, {
      ...vocabularyPage(observations, config.targetContextId, input),
      inventree: searched(model, lookup, held),
    })
  })
}
