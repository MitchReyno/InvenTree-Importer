import type { PoolClient } from 'pg'
import type {
  BriefVocabularyEntryDto,
  CategoryLookupDto,
  SessionReadVocabularyArgsDto,
} from '@invimport/contracts'
import { observationsInTransaction } from '#/capture/capture.service.ts'
import { storableText } from '#/db/storable-text.ts'
import {
  requestLookup,
  settledLookup,
  type SettledLookup,
} from '#/agents/category-lookup/ask.service.ts'
import { catalogueVocabulary } from '#/processing/vocabulary.ts'
import { stagePrincipal } from './brief-read.service.ts'
import type { SessionPrincipal } from './capability.service.ts'
import { refuse, ToolRefusal } from './refusal.ts'
import { ok, validated, withSession } from './session-envelope.service.ts'
import type { SessionToolContext, SessionToolOutput } from './session-tool-context.ts'
import { readVocabulary } from './stage-reads.service.ts'

/** The text to search InvenTree for, or null when the call asks for no InvenTree search. */
function categoryQuery({ kind, search, page_token }: SessionReadVocabularyArgsDto) {
  if (kind !== 'category' || search === undefined || page_token !== undefined) {
    return null
  }
  const query = search.trim()
  if (!query || /\p{Cc}/u.test(query) || !storableText(query)) {
    throw new ToolRefusal('validation_failed', 'Search for a category by plain text.', [
      { path: '/search', rule: 'schema', reason: 'Give words, without line breaks or tabs.' },
    ])
  }
  return query
}

function requireAlone(input: SessionReadVocabularyArgsDto) {
  if (Object.keys(input).length > 1) {
    throw new ToolRefusal('validation_failed', 'Send category alone, to read that one category.', [
      { path: '/category', rule: 'schema', reason: 'Leave out kind, search and page_token.' },
    ])
  }
}

/** The batch's categories Research can cite, oldest read first, so the last of one ID is its latest. */
async function heldCategories(
  client: PoolClient,
  context: SessionToolContext,
  principal: SessionPrincipal,
) {
  const observations = await observationsInTransaction(client, context.config, principal.batchId)
  const entries = new Map(
    catalogueVocabulary(observations, context.config.targetContextId).map((entry) => [
      entry.reference.observation_id,
      entry,
    ]),
  )
  return observations.flatMap(({ id, model }) => {
    const entry = model === 'category' ? entries.get(id) : undefined
    return entry ? [entry] : []
  })
}

const oneEntry = (entry: BriefVocabularyEntryDto) => ({
  vocabulary: { entries: [entry], total: 1 },
})

const UNREAD = {
  code: 'tool_unavailable',
  says: () =>
    "InvenTree couldn't be read. Carry on: propose the category as new and say in its reason that InvenTree wasn't checked.",
} as const

/** Why a category asked for by ID has no reference to cite, by how its lookup ended. */
const REFUSALS = {
  not_found: {
    code: 'validation_failed',
    says: (pk: string) => `InvenTree has no category ${pk}. Search for it by name.`,
  },
  parent_only: {
    code: 'validation_failed',
    says: (pk: string) =>
      `Category ${pk} holds only subcategories, so a Part can't go in it. Choose one under it.`,
  },
  full: {
    code: 'capacity_reached',
    says: () =>
      'This batch has no room for another category. Choose one it has, or propose the category as new and name the existing one in its reason.',
  },
  unavailable: UNREAD,
  expired: UNREAD,
  // Neither ends a lookup without its category, short of a fault.
  pending: UNREAD,
  answered: UNREAD,
} as const

/** What InvenTree answered a search with, each match with its reference when the batch holds it. */
function searched(
  lookup: SettledLookup,
  held: readonly BriefVocabularyEntryDto[],
): CategoryLookupDto {
  if (lookup.state !== 'answered') {
    return { state: 'not_searched', reason: 'unavailable' }
  }
  const references = new Map(held.map(({ reference }) => [reference.pk, reference]))
  return {
    state: 'searched',
    results: lookup.matches!.map(({ pk, name, path, structural }) => {
      const reference = structural ? undefined : references.get(pk)
      return {
        pk,
        name,
        path,
        ...(structural ? { parent_only: true as const } : {}),
        ...(reference ? { reference } : {}),
      }
    }),
    total: lookup.total!,
  }
}

/**
 * `read_vocabulary`: the batch's catalogue records, and for a category InvenTree's too. The call
 * is checked and its lookup requested in one transaction, waited for outside any, then answered
 * in another that checks the session again.
 */
export async function readVocabularyTool(
  context: SessionToolContext,
  token: string,
  args: unknown,
): Promise<SessionToolOutput> {
  let input: SessionReadVocabularyArgsDto = {}
  let lookupId: string | null = null
  let limited = false
  const first = await withSession(context, token, { capture: false }, async (client, principal) => {
    input = validated<SessionReadVocabularyArgsDto>('SessionReadVocabularyArgs', args)
    if (stagePrincipal(principal).manifest.stage !== 'research') {
      refuse('tool_not_allowed', 'Only Research sessions look up the catalogue vocabulary.')
    }
    const { category } = input
    if (category !== undefined) {
      requireAlone(input)
      const held = await heldCategories(client, context, principal)
      const entry = held.findLast(({ reference }) => reference.pk === category)
      if (entry) {
        return ok(client, principal, oneEntry(entry))
      }
      lookupId =
        (await requestLookup(client, context.config, principal, { categoryPk: category })) ??
        refuse(
          'capacity_reached',
          'This session has made all its InvenTree lookups. Choose a category the batch has, or propose a new one.',
        )
      return ok(client, principal)
    }
    const query = categoryQuery(input)
    if (query !== null) {
      lookupId = await requestLookup(client, context.config, principal, { query })
      limited = lookupId === null
    }
    return ok(client, principal, {
      ...(await readVocabulary(client, context.config, principal.batchId, input)),
      ...(limited
        ? { categories: { state: 'not_searched' as const, reason: 'limit_reached' as const } }
        : {}),
    })
  })
  if (!first.result.ok || lookupId === null) {
    return first
  }

  const lookup = await settledLookup(context.pool, lookupId)
  return withSession(context, token, { capture: false }, async (client, principal) => {
    const held = await heldCategories(client, context, principal)
    if (input.category !== undefined) {
      const entry = held.find(({ reference }) => reference.observation_id === lookup.observationId)
      return entry
        ? ok(client, principal, oneEntry(entry))
        : refuse(REFUSALS[lookup.state].code, REFUSALS[lookup.state].says(input.category))
    }
    // Read again: the batch may have gained records while InvenTree was searched.
    return ok(client, principal, {
      ...(await readVocabulary(client, context.config, principal.batchId, input)),
      categories: searched(lookup, held),
    })
  })
}
