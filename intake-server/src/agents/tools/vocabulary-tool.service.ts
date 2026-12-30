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
  type FoundRecord,
  type FoundTemplate,
} from '#/agents/catalogue-lookup/lookup-model.ts'
import { catalogueVocabulary } from '#/processing/vocabulary.ts'
import { refuse, ToolRefusal } from './refusal.ts'
import { ok, validated, withSession } from './session-envelope.service.ts'
import type { SessionToolContext, SessionToolOutput } from './session-tool-context.ts'
import { vocabularyPage } from './stage-reads.service.ts'

const isSearchKind = (kind: string | undefined): kind is CatalogueSearchKindDto =>
  (CATALOGUE_SEARCH_KINDS as readonly (string | undefined)[]).includes(kind)

/** The words of a search of InvenTree, refused when they aren't plain text. */
export function searchWords(search: string) {
  const query = search.trim()
  if (!query || /\p{Cc}/u.test(query) || !storableText(query)) {
    throw new ToolRefusal('validation_failed', 'Search by plain text.', [
      { path: '/search', rule: 'schema', reason: 'Give words, without line breaks or tabs.' },
    ])
  }
  return query
}

/** The search to make of InvenTree, or null when the call asks for none. */
function inventreeSearch({ kind, search, page_token }: SessionReadVocabularyArgsDto) {
  if (!isSearchKind(kind) || search === undefined || page_token !== undefined) {
    return null
  }
  return { model: kind, query: searchWords(search) }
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
  return new Map(
    catalogueVocabulary(observations, targetContextId).flatMap((entry) =>
      entry.reference.model === kind ? [[entry.reference.pk, entry]] : [],
    ),
  )
}

/**
 * What a lookup by ID read, by the observations it settled with, or nothing if the batch lacks one.
 * A link comes with its template, which a parameter cites beside it.
 */
function lookedUp(
  observations: readonly CaptureObservationDto[],
  targetContextId: string,
  { observationId, templateObservationId }: SettledLookup,
) {
  const entries = [observationId, templateObservationId].flatMap((id) =>
    id === null
      ? []
      : [
          catalogueVocabulary(
            observations.filter((observation) => observation.id === id),
            targetContextId,
          )[0],
        ],
  )
  return entries.length > 0 && entries.every((entry) => entry !== undefined)
    ? { vocabulary: { entries, total: entries.length } }
    : undefined
}

type Asked = { model: VocabularyKindDto; pk: string }

const NAMES: Record<VocabularyKindDto, string> = {
  category: 'category',
  parameter_template: 'parameter template',
  category_parameter: 'category_parameter link',
  company: 'company',
}

const recordName = ({ model, pk }: Asked) => `${NAMES[model]} ${pk}`

const PROPOSE_NEW = { goOn: 'propose yours as new', where: 'reason' }
const LIST_GAP = { goOn: 'leave the template null and list the gap', where: 'gap' }

/** How a proposal goes on without a record: only a category or company can be proposed as new. */
const WITHOUT: Record<VocabularyKindDto, { goOn: string; where: string }> = {
  category: PROPOSE_NEW,
  company: PROPOSE_NEW,
  parameter_template: LIST_GAP,
  // The batch can hold the template without the link.
  category_parameter: {
    ...LIST_GAP,
    goOn: `cite its template with a null category_mapping if you have that reference, or ${LIST_GAP.goOn}`,
  },
}

/** What to do about a record with no reference to cite, so a match already found isn't lost. */
const goOn = (model: VocabularyKindDto) =>
  `${WITHOUT[model].goOn}. If a search listed the record, name it first in your ${WITHOUT[model].where}, so the operator can choose it. If not, say InvenTree was not checked.`

const heldList = (model: VocabularyKindDto) =>
  `To see the records this batch already has, send kind ${model} alone.`

const UNREAD = {
  code: 'tool_unavailable',
  says: ({ model }: Asked) =>
    `InvenTree couldn't be read, so it isn't known whether it has this ${NAMES[model]}. ${heldList(model)} Carry on if it isn't there: ${goOn(model)}`,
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
      `InvenTree has ${recordName(asked)}, but Research can't add it to this batch. Choose one it has, or ${WITHOUT[asked.model].goOn} and name ${recordName(asked)} first in your ${WITHOUT[asked.model].where}, so the operator can choose it.`,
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

/**
 * Whether the batch's read of a match still says what InvenTree says now. Only then is its reference
 * given. Preparation refuses a choice whose label or mapping has changed (`target_choice_changed`), so
 * this compares all of both that InvenTree's lists can change, and a category's path.
 */
function agrees(match: FoundRecord, { label, path, mapping }: BriefVocabularyEntryDto) {
  if ('structural' in match) {
    return !match.structural && label === match.name && path === match.path
  }
  if ('usable' in match) {
    return (
      match.usable &&
      label === match.name &&
      mapping?.kind === 'parameter_template' &&
      mapping.model_type === match.model_type
    )
  }
  if ('manufacturer' in match) {
    return (
      label === match.name &&
      mapping?.kind === 'company' &&
      mapping.manufacturer === match.manufacturer &&
      mapping.supplier === match.supplier
    )
  }
  return (
    match.template.usable &&
    mapping?.kind === 'category_parameter' &&
    mapping.category_id === match.category &&
    mapping.template_id === match.template.pk
  )
}

/**
 * Whether a search leaves the batch's record with no reference to give: InvenTree was searched, and
 * no match says the record is as the batch read it. It may be renamed or gone.
 */
const unconfirmed = (lookup: SettledLookup, entry: BriefVocabularyEntryDto) =>
  lookup.state === 'answered' &&
  !(lookup.matches as FoundRecord[] | null)?.some(
    (match) => match.pk === entry.reference.pk && agrees(match, entry),
  )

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

  const cited = (match: FoundRecord) => {
    const entry = own.get(match.pk)
    return entry && agrees(match, entry) ? { reference: entry.reference } : {}
  }

  switch (model) {
    case 'company': {
      const results = (lookup.matches as FoundCompany[]).map((company) => ({
        pk: company.pk,
        name: company.name,
        ...(company.manufacturer ? {} : { not_manufacturer: true as const }),
        ...cited(company),
      }))
      return { state, kind: model, results, total }
    }
    case 'category': {
      const results = (lookup.matches as FoundCategory[]).map((category) => ({
        pk: category.pk,
        name: category.name,
        path: category.path,
        ...(category.structural ? { parent_only: true as const } : {}),
        ...cited(category),
      }))
      return { state, kind: model, results, total }
    }
    case 'parameter_template': {
      const results = (lookup.matches as FoundTemplate[]).map((template) => ({
        pk: template.pk,
        name: template.name,
        ...templateFacts(template),
        ...cited(template),
      }))
      return { state, kind: model, results, total }
    }
    case 'category_parameter': {
      const templates = held('parameter_template')
      const results = (lookup.matches as FoundLink[]).map((link) => {
        const { template, inherited } = link
        const own = templates.get(template.pk)
        return {
          pk: link.pk,
          name: template.name,
          template: template.pk,
          ...templateFacts(template),
          ...(inherited ? { inherited: true as const } : {}),
          ...(inherited ? {} : cited(link)),
          ...(own && agrees(template, own) ? { template_reference: own.reference } : {}),
        }
      })
      return { state, kind: model, results, total }
    }
  }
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
  const page = (observations: readonly CaptureObservationDto[], lookup?: SettledLookup) =>
    input.category === undefined
      ? vocabularyPage(
          observations,
          config.targetContextId,
          input,
          (entry) => lookup !== undefined && unconfirmed(lookup, entry),
        )
      : {}

  const first = await withSession(context, token, { capture: false }, async (client, principal) => {
    input = validated<SessionReadVocabularyArgsDto>('SessionReadVocabularyArgs', args)
    if (principal.manifest.stage !== 'research') {
      refuse('tool_not_allowed', 'Only Research sessions look up the catalogue vocabulary.')
    }
    const observations = await observationsInTransaction(client, config, principal.batchId)
    const record = inventreeRecord(input)
    request = record ?? inventreeLinks(input) ?? inventreeSearch(input)
    lookupId = request && (await requestLookup(client, config, principal, request))
    if (record) {
      return lookupId
        ? ok(client, principal)
        : refuse(
            'capacity_reached',
            `This session has made all its InvenTree lookups. ${heldList(record.model)} Choose one of those, or ${goOn(record.model)}`,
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
      // Only this read says the record is still as the batch has it.
      const held =
        lookup.state === 'answered'
          ? lookedUp(observations, config.targetContextId, lookup)
          : undefined
      const { code, says } = REFUSALS[lookup.state]
      return held ? ok(client, principal, held) : refuse(code, says(asked))
    }
    if (input.category !== undefined && lookup.state === 'not_found') {
      const asked = { model: 'category' as const, pk: input.category }
      return refuse(REFUSALS.not_found.code, REFUSALS.not_found.says(asked))
    }
    return ok(client, principal, {
      ...page(observations, lookup),
      inventree: searched(model, lookup, (kind) =>
        heldRecords(observations, config.targetContextId, kind),
      ),
    })
  })
}
