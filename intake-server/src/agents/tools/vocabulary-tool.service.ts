import {
  CATALOGUE_SEARCH_KINDS,
  VOCABULARY_KINDS,
  type BriefVocabularyEntryDto,
  type CaptureObservationDto,
  type CatalogueLookupDto,
  type CatalogueSearchKindDto,
  type SessionReadVocabularyArgsDto,
  type VocabularyKindDto,
} from '@invimport/contracts'
import { observationsInTransaction } from '#/capture/capture.service.ts'
import { storableText } from '#/db/storable-text.ts'
import {
  requestLookup,
  settledLookup,
  type SettledLookup,
} from '#/agents/catalogue-lookup/ask.service.ts'
import {
  type CatalogueLookupRequest,
  type FoundCategory,
  type FoundCompany,
  type FoundLink,
  type FoundTemplate,
} from '#/agents/catalogue-lookup/lookup-model.ts'
import { catalogueVocabulary } from '#/processing/vocabulary.ts'
import { refuse, ToolRefusal } from './refusal.ts'
import { ok, validated, withSession } from './session-envelope.service.ts'
import type { SessionToolContext, SessionToolOutput } from './session-tool-context.ts'
import { vocabularyPage } from './stage-reads.service.ts'

const isSearchKind = (kind: string | undefined): kind is CatalogueSearchKindDto =>
  (CATALOGUE_SEARCH_KINDS as readonly (string | undefined)[]).includes(kind)

/** The search to make of InvenTree, or null when the call asks for none. */
function inventreeSearch({ kind, search, page_token }: SessionReadVocabularyArgsDto) {
  if (!isSearchKind(kind) || search === undefined || page_token !== undefined) {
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
  if (kind === undefined || Object.keys(more).length > 0) {
    throw new ToolRefusal('validation_failed', 'To read one record, send its kind and pk alone.', [
      {
        path: '/pk',
        rule: 'schema',
        reason: `Send kind (${VOCABULARY_KINDS.join(', ')}) with it, and nothing else.`,
      },
    ])
  }
  return { model: kind, pk }
}

/** The category whose template links the call asks for, or null when it asks for none. */
function inventreeLinks({ kind, category, ...more }: SessionReadVocabularyArgsDto) {
  if (category === undefined) {
    return null
  }
  if (kind !== 'category_parameter' || Object.keys(more).length > 0) {
    throw new ToolRefusal(
      'validation_failed',
      'To list a category’s templates, send kind category_parameter and category alone.',
      [{ path: '/category', rule: 'schema', reason: 'Send kind category_parameter with it only.' }],
    )
  }
  return { model: kind, category }
}

/** The batch's records of a kind Research can cite, by ID, each as it was last read. */
function heldRecords(
  observations: readonly CaptureObservationDto[],
  targetContextId: string,
  kind: VocabularyKindDto,
) {
  const entries = new Map(
    catalogueVocabulary(observations, targetContextId).map((entry) => [
      entry.reference.observation_id,
      entry,
    ]),
  )
  const latest = new Map<string, BriefVocabularyEntryDto>()
  for (const { id, model } of observations) {
    const entry = model === kind ? entries.get(id) : undefined
    if (entry) {
      latest.set(entry.reference.pk, entry)
    }
  }
  return latest
}

/**
 * The record asked for, as the batch holds it, or nothing. A link comes with its template, which a
 * parameter cites beside it, so one without the other isn't the whole answer.
 */
function heldRecord(
  observations: readonly CaptureObservationDto[],
  targetContextId: string,
  { model, pk }: { model: VocabularyKindDto; pk: string },
) {
  const entry = heldRecords(observations, targetContextId, model).get(pk)
  if (entry?.mapping?.kind !== 'category_parameter') {
    return entry ? onlyEntries(entry) : undefined
  }
  const template = heldRecords(observations, targetContextId, 'parameter_template').get(
    entry.mapping.template_id,
  )
  return template ? onlyEntries(entry, template) : undefined
}

const onlyEntries = (...entries: BriefVocabularyEntryDto[]) => ({
  vocabulary: { entries, total: entries.length },
})

type Asked = { model: VocabularyKindDto; pk: string }

const NAMES: Record<VocabularyKindDto, string> = {
  category: 'category',
  parameter_template: 'parameter template',
  category_parameter: 'category_parameter link',
  company: 'company',
}

const recordName = ({ model, pk }: Asked) => `${NAMES[model]} ${pk}`

/** How a proposal goes on without a record: only a category or company can be proposed as new. */
const without = (model: VocabularyKindDto) =>
  model === 'category' || model === 'company'
    ? { goOn: 'propose yours as new', where: 'reason' }
    : { goOn: 'leave the template null and list the gap', where: 'gap' }

/** What to do about a record with no reference to cite, so a match already found isn't lost. */
const goOn = (model: VocabularyKindDto) =>
  `${without(model).goOn}. If a search listed the record, name it first in your ${without(model).where}, so the operator can choose it. If not, say InvenTree was not checked.`

const UNREAD = {
  code: 'tool_unavailable',
  says: ({ model }: Asked) =>
    `InvenTree couldn't be read, so it isn't known whether it has this ${NAMES[model]}. Carry on: ${goOn(model)}`,
} as const

/** Why a record asked for by ID has no reference to cite, by how its lookup ended. */
const REFUSALS = {
  not_found: {
    code: 'validation_failed',
    says: (asked: Asked) =>
      `InvenTree has no ${recordName(asked)}. ${asked.model === 'category_parameter' ? 'List the category’s links again.' : 'Search for it by name.'}`,
  },
  parent_only: {
    code: 'validation_failed',
    says: ({ pk }: Asked) =>
      `Category ${pk} holds only subcategories, so a Part can't go in it. Choose one under it.`,
  },
  unusable: {
    code: 'validation_failed',
    says: (asked: Asked) =>
      `InvenTree doesn't let a Part use the template of ${recordName(asked)}. Choose another, or leave the template null and list the gap.`,
  },
  full: {
    code: 'capacity_reached',
    says: (asked: Asked) =>
      `InvenTree has ${recordName(asked)}, but Research can't add it to this batch. Choose one it has, or ${without(asked.model).goOn} and name ${recordName(asked)} first in your ${without(asked.model).where}, so the operator can choose it.`,
  },
  unavailable: UNREAD,
  expired: UNREAD,
  // Neither ends a lookup without its record, short of a fault.
  pending: UNREAD,
  answered: UNREAD,
} as const

const templateFacts = ({ units, usable }: FoundTemplate) => ({
  ...(units === null ? {} : { units }),
  ...(usable ? {} : { unusable: true as const }),
})

/** What InvenTree answered a search or listing with, each match with its reference when the batch holds it. */
function searched(
  model: VocabularyKindDto,
  lookup: SettledLookup,
  held: (kind: VocabularyKindDto) => ReadonlyMap<string, BriefVocabularyEntryDto>,
): CatalogueLookupDto {
  if (lookup.state !== 'answered') {
    return { state: 'not_searched', reason: 'unavailable' }
  }
  const state = 'searched' as const
  const total = lookup.total!
  const own = held(model)

  const cited = (pk: string) => {
    const reference = own.get(pk)?.reference
    return reference ? { reference } : {}
  }

  switch (model) {
    case 'company': {
      const results = (lookup.matches as FoundCompany[]).map(({ pk, name, manufacturer }) => ({
        pk,
        name,
        ...(manufacturer ? {} : { not_manufacturer: true as const }),
        ...cited(pk),
      }))
      return { state, kind: model, results, total }
    }
    case 'category': {
      const results = (lookup.matches as FoundCategory[]).map(({ pk, name, path, structural }) => ({
        pk,
        name,
        path,
        ...(structural ? { parent_only: true as const } : cited(pk)),
      }))
      return { state, kind: model, results, total }
    }
    case 'parameter_template': {
      const results = (lookup.matches as FoundTemplate[]).map((template) => ({
        pk: template.pk,
        name: template.name,
        ...templateFacts(template),
        ...(template.usable ? cited(template.pk) : {}),
      }))
      return { state, kind: model, results, total }
    }
    case 'category_parameter': {
      const templates = held('parameter_template')
      const results = (lookup.matches as FoundLink[]).map(({ pk, template, inherited }) => {
        const reference = template.usable ? templates.get(template.pk)?.reference : undefined
        return {
          pk,
          name: template.name,
          template: template.pk,
          ...templateFacts(template),
          ...(inherited ? { inherited: true as const } : {}),
          ...(template.usable && !inherited ? cited(pk) : {}),
          ...(reference ? { template_reference: reference } : {}),
        }
      })
      return { state, kind: model, results, total }
    }
  }
}

/**
 * The batch's records, without those the search beside them shows no Part can use now. The batch
 * may have read them before that changed.
 */
function withoutUnusable(
  { vocabulary }: Partial<ReturnType<typeof vocabularyPage>>,
  lookup: SettledLookup,
) {
  if (!vocabulary) {
    return {}
  }
  const unusable = new Set(
    (lookup.matches ?? [])
      .filter(
        (match) =>
          ('usable' in match && !match.usable) || ('structural' in match && match.structural),
      )
      .map(({ pk }) => pk),
  )
  const entries = vocabulary.entries.filter(({ reference }) => !unusable.has(reference.pk))
  const total = vocabulary.total - (vocabulary.entries.length - entries.length)
  return { vocabulary: { ...vocabulary, entries, total } }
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
  let request: CatalogueLookupRequest | null = null
  let lookupId: string | null = null

  // A listing's answer is InvenTree's links alone; a search's has the batch's records beside it.
  const page = (observations: readonly CaptureObservationDto[]) =>
    input.category === undefined ? vocabularyPage(observations, config.targetContextId, input) : {}

  const first = await withSession(context, token, { capture: false }, async (client, principal) => {
    input = validated<SessionReadVocabularyArgsDto>('SessionReadVocabularyArgs', args)
    if (principal.manifest.stage !== 'research') {
      refuse('tool_not_allowed', 'Only Research sessions look up the catalogue vocabulary.')
    }
    const observations = await observationsInTransaction(client, config, principal.batchId)
    const record = inventreeRecord(input)
    const held = record && heldRecord(observations, config.targetContextId, record)
    if (held) {
      return ok(client, principal, held)
    }
    request = record ?? inventreeLinks(input) ?? inventreeSearch(input)
    lookupId = request && (await requestLookup(client, config, principal, request))
    if (record) {
      return lookupId
        ? ok(client, principal)
        : refuse(
            'capacity_reached',
            `This session has made all its InvenTree lookups. Choose a record the batch has, or ${goOn(record.model)}`,
          )
    }
    return ok(client, principal, {
      ...page(observations),
      ...(request && !lookupId
        ? { inventree: { state: 'not_searched' as const, reason: 'limit_reached' as const } }
        : {}),
    })
  })
  if (!first.result.ok || lookupId === null) {
    return first
  }

  const lookup = await settledLookup(context.pool, lookupId)
  return withSession(context, token, { capture: false }, async (client, principal) => {
    const { model } = request!
    // Read again, and once: the batch may have gained records while InvenTree was searched, and the
    // answer's two lists must show the same ones.
    const observations = await observationsInTransaction(client, config, principal.batchId)
    if (input.pk !== undefined) {
      const asked = { model, pk: input.pk }
      // Another session or the operator may have read it meanwhile, whatever kept this read back.
      const refused = ['not_found', 'parent_only', 'unusable'].includes(lookup.state)
      const held = refused ? undefined : heldRecord(observations, config.targetContextId, asked)
      const { code, says } = REFUSALS[lookup.state]
      return held ? ok(client, principal, held) : refuse(code, says(asked))
    }
    if (input.category !== undefined && lookup.state === 'not_found') {
      const asked = { model: 'category' as const, pk: input.category }
      return refuse(REFUSALS.not_found.code, REFUSALS.not_found.says(asked))
    }
    return ok(client, principal, {
      ...withoutUnusable(page(observations), lookup),
      inventree: searched(model, lookup, (kind) =>
        heldRecords(observations, config.targetContextId, kind),
      ),
    })
  })
}
