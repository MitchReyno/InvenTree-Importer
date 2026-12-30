import type { IncomingHttpHeaders } from 'node:http'
import { READ_LEVEL_HEADER } from '@invimport/contracts'

/**
 * The read level that added each field. Level 1 added session continuations to the session and
 * Processing reads; level 2 added Match work and parked jobs to the header, attention, Processing
 * and activity reads; level 3 added whether a model list is being read to the catalogue read;
 * level 4 added who made a revision or a reading, and a proposal's observations, to the session
 * history and batch activity reads; level 5 added what a turn was refused for to the failure
 * details read; level 6 added the agent's reason to a record's value and origin, and a removed file's
 * versions to the media snapshot; level 7 added whether a counted batch is archived to the header
 * and attention reads, and whether more batches wait than the header counts; level 8 added the value
 * a proposed name or description would replace to the records read; level 9 added what became of a
 * message sent to one session, and each lot's brief in a group's, to the session history; level 10
 * added whether a question blocks approval to the Processing read, and flagged problems to the
 * attention read; level 11 added the answers an unknown effect takes, and what they and refusals
 * rule out, and where InvenTree put stock sent with no location, to the run reads; level 12 added
 * why a page extract failed, and where a fetched file came from, to the media snapshot, and the
 * datasheet address a Part can fetch to the records read; level 13 added what the last round did with a
 * lot to the operator review and the records read, and what can be prepared again to the run reads;
 * level 14 added how many provenance files a preparation can attach, and what became of a round's, to
 * the preparation and run reads; level 15 added which create lost the record a step needs to the run
 * reads, and that a step it ruled out was for one to the operator review and the records read;
 * level 17 added what was established about a new category's name to the Processing, session history
 * and records reads;
 * level 18 added the lot values a proposal used, and those in a Research brief, to the Processing read
 * and the session history;
 * level 19 added that a candidate Part takes no company parts to the Match read;
 * level 20 added which round made a new record to the records read;
 * level 21 added which new supplier a record is to the records read;
 * level 22 added the purchase order settings to the Capture read, and the order to the preparation read;
 * level 25 added whether a batch can ask for an order to the connection read, and a round's order to the
 * run reads;
 * level 26 added the identity revision a question was asked under and how its session closed it to the
 * Processing read and the session history, and to the history what a session is told of an identity change;
 * level 27 added what was established about each suggested tag to the Processing read and the session
 * history;
 * level 28 added the zip of a batch's files for its order to the preparation and run reads;
 * level 29 added which output one was kept from, under which identity and what was patched, to both and
 * to the records read;
 * level 30 added what a round needs of the operator to the header read and the inbox, and which of its
 * unmade steps need nobody, or which lots ask for them, to the run reads.
 * Each name is unique to its field across every response, and the field is optional.
 */
const FIELD_LEVEL: Readonly<Record<string, number>> = {
  continuation: 1,
  match_work: 2,
  parked: 2,
  resume_unavailable: 2,
  archived_batch: 2,
  read_underway: 3,
  authorship: 4,
  cited_observations: 4,
  revision_source: 4,
  change_kinds: 4,
  refused_tool: 5,
  stated_reason: 6,
  removed_versions: 6,
  batch_archived: 7,
  waiting_truncated: 7,
  undelivered: 9,
  moved_from: 9,
  moved_to: 9,
  lot_briefs: 9,
  blocks_approval: 10,
  effect_answers: 11,
  effect_answered_at: 11,
  not_sent_because: 11,
  unplaced: 11,
  extract_failure: 12,
  fetched_from: 12,
  datasheet_fetch: 12,
  last_round: 13,
  last_planned: 13,
  claimed_by: 13,
  may_prepare_again: 13,
  prepared_again: 13,
  record_file_counts: 14,
  record_files: 14,
  deleted_need: 15,
  category_check: 17,
  company_parts_apply: 19,
  made_by: 20,
  supplier_draft: 21,
  purchase_order: 22,
  order_plan: 22,
  existing_order: 22,
  purchase_orders: 25,
  round_order: 25,
  closure: 26,
  tag_checks: 27,
  evidence_archive: 28,
  round_archive: 28,
  kept_from: 29,
  kept_outputs: 29,
  kept_under: 29,
  patched_fields: 29,
  needs_nobody: 30,
  round_need: 30,
  wanted_by: 30,
  // TODO(#1336): a record's `identity`, `waits_on` and `blocks` have no level.
}

/**
 * The read level that added each later value of a field an older build already reads. Such a build
 * refuses a value it doesn't know, so the field is taken out with it. Every read that can hold the
 * value has the field optional. The header requires its `blocked_code`, but lists only claimed jobs,
 * and these two codes belong to unclaimed ones. A list holding such a value goes out whole.
 */
const VALUE_LEVEL: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  source_kind: { manufacturer_page: 6, datasheet: 6 },
  blocked_code: { unsupported_processing_input: 6, retained_evidence_required: 6 },
  waits_for: { notices_settling: 4 },
  change_kinds: { identity_hold: 26, open_question: 26, open_flag: 26 },
  conflict: {
    create_not_made: 11,
    record_kept_as_found: 11,
    earlier_stock_found: 13,
    order_not_unique: 23,
    order_differs: 23,
    order_status_changed: 23,
    order_line_differs: 23,
    order_line_received: 23,
    order_settings_changed: 23,
    order_left_as_is: 23,
    part_virtual: 23,
  },
}

/** `tags` of a Research output, a name older fields have too, and the values Records makes of them. */
const SUGGESTED_TAGS_LEVEL = 27

/**
 * The read level that added each later value of a field an item can't go without. An older build
 * refuses the whole list for one, so the item is taken out of it. Never a step of a round, or what
 * says of one: a page that hid it could approve a write it never showed. `docs/development.md` says
 * what a page from before a new kind does.
 */
const ITEM_LEVEL: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  group: { problem: 10 },
  // A Research brief's `values` entry.
  kind: { values: 18 },
}

/**
 * The read level that added each later kind of recipe. A file version or its request can't be read
 * without its recipe, so it is taken out of its list.
 */
const RECIPE_LEVEL: Readonly<Record<string, number>> = { 'pdf-page-extract/1': 12 }

/**
 * The read level that added a record edit's `base`, by operation. The field's name is older on other
 * edits, one of which requires it, so its level goes by the operation holding it.
 */
const BASE_LEVEL: Readonly<Record<string, number>> = { set_name: 8, set_description: 8 }

/** A proposal's `relies_on` gained `values`, a name older fields of other shapes have too. */
const RELIED_VALUES_LEVEL = 18

/**
 * The read level that added each later field of an InvenTree record read into a batch. A stock
 * location has fields of the same names, one of which it can't go without, so these go by holder.
 */
const OBSERVATION_LEVEL: Readonly<Record<string, number>> = { path: 16, structural: 16 }

/** The read level that gave the step that ruled another out a deleted record as its reason. */
const RULED_OUT_BY_DELETION = 15

/** The read level that added a category's place to a brief's vocabulary, gated by holder as above. */
const VOCABULARY_PATH_LEVEL = 17

/**
 * The read level that added the identity revision a question was asked under, and that an answer
 * came after the lot's identity changed. A lot's Match read has older fields of both names.
 */
const QUESTION_IDENTITY_LEVEL = 26

/**
 * The read level that lists a batch whose saved records can't be read. An older build can't read one
 * without its workflow, so it isn't told of it.
 */
const UNREADABLE_BATCH_LEVEL = 24

const LATEST = Math.max(
  QUESTION_IDENTITY_LEVEL,
  UNREADABLE_BATCH_LEVEL,
  RELIED_VALUES_LEVEL,
  SUGGESTED_TAGS_LEVEL,
  VOCABULARY_PATH_LEVEL,
  ...Object.values(FIELD_LEVEL),
  ...Object.values(BASE_LEVEL),
  ...Object.values(OBSERVATION_LEVEL),
  ...Object.values(RECIPE_LEVEL),
  RULED_OUT_BY_DELETION,
  ...[VALUE_LEVEL, ITEM_LEVEL].flatMap((fields) =>
    Object.values(fields).flatMap((values) => Object.values(values)),
  ),
)

/** The level a build needs to read a field of `holder` with this value. */
function levelOf(holder: object, key: string, value: unknown) {
  if (key === 'base' && 'op' in holder && typeof holder.op === 'string') {
    return Object.hasOwn(BASE_LEVEL, holder.op) ? BASE_LEVEL[holder.op] : 0
  }
  if (key === 'values' && 'fields' in holder && 'sources' in holder) {
    return RELIED_VALUES_LEVEL
  }
  if (key === 'tags' && 'schema_version' in holder && holder.schema_version === 'research/1') {
    return SUGGESTED_TAGS_LEVEL
  }
  if ('observed_at' in holder && Object.hasOwn(OBSERVATION_LEVEL, key)) {
    return OBSERVATION_LEVEL[key]
  }
  if (key === 'path' && 'kind' in holder && holder.kind === 'vocabulary') {
    return VOCABULARY_PATH_LEVEL
  }
  if (key === 'ruled_out_by' && value && typeof value === 'object' && 'target_deleted' in value) {
    return RULED_OUT_BY_DELETION
  }
  // A retained question, or a session's history entry of one.
  const question = 'input_sha256' in holder || ('question' in holder && 'question_id' in holder)
  const answer = 'answer_id' in holder && 'steps' in holder
  if ((key === 'identity_revision' && question) || (key === 'identity' && answer)) {
    return QUESTION_IDENTITY_LEVEL
  }
  const values = Object.hasOwn(VALUE_LEVEL, key) ? VALUE_LEVEL[key] : undefined
  const added = Object.hasOwn(FIELD_LEVEL, key) ? FIELD_LEVEL[key] : 0

  const held: unknown[] = Array.isArray(value) ? value : [value]
  const later = held.map((item) =>
    typeof item === 'string' && values && Object.hasOwn(values, item) ? values[item] : 0,
  )
  return Math.max(added, ...later)
}

/** The read level a request declares; 0 for a build from before read levels. */
function readLevel(headers: IncomingHttpHeaders) {
  const named = headers[READ_LEVEL_HEADER]
  const level = typeof named === 'string' && /^\d{1,4}$/.test(named) ? Number(named) : 0
  return level
}

/**
 * A read in the shape the requesting build reads: an older build validates against schemas
 * without a later level's fields and values and refuses a response with them, so it gets each
 * taken out.
 */
export function forReadLevel<T>(headers: IncomingHttpHeaders, value: T): T {
  const level = readLevel(headers)
  return level < LATEST ? within(value, level) : value
}

function isPlain(value: object) {
  const prototype: unknown = Object.getPrototypeOf(value)

  return prototype === Object.prototype || prototype === null
}

/** Whether a build of this level reads a list's item at all. */
function readsItem(item: unknown, level: number) {
  if (item === null || typeof item !== 'object') {
    return true
  }
  if ('workflow' in item && item.workflow === null && level < UNREADABLE_BATCH_LEVEL) {
    return false
  }
  const recipe = 'recipe' in item ? (item.recipe as { version?: unknown } | null) : null
  const version = recipe?.version
  if (typeof version === 'string' && Object.hasOwn(RECIPE_LEVEL, version)) {
    return RECIPE_LEVEL[version] <= level
  }
  return Object.entries(ITEM_LEVEL).every(([key, values]) => {
    const value = (item as Record<string, unknown>)[key]
    return typeof value !== 'string' || !Object.hasOwn(values, value) || values[value] <= level
  })
}

/**
 * A record's proposed values without the tags an older build can't read. Other lists have a `field`
 * that names a parameter, which may be `tag`, so this goes by the list's own name.
 */
function readableValues(key: string, value: unknown, level: number): unknown {
  if (key !== 'proposed_values' || !Array.isArray(value) || level >= SUGGESTED_TAGS_LEVEL) {
    return value
  }
  return value.filter((item: { field?: unknown }) => item.field !== 'tag')
}

function within<T>(value: T, level: number): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => readsItem(item, level))
      .map((item: unknown) => within(item, level)) as T
  }
  // A date or another class serialises itself; rebuilding it from its entries would empty it.
  if (value === null || typeof value !== 'object' || !isPlain(value)) {
    return value
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, item]) => levelOf(value, key, item) <= level)
      .map(([key, item]) => [key, within(readableValues(key, item, level), level)] as const)
      // A record that has proposed values has at least one.
      .filter(([key, item]) => key !== 'proposed_values' || (item as unknown[]).length > 0),
  ) as T
}
