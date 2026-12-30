import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import {
  convertedValue,
  convertible,
  pageOf,
  templateMissing,
  templateRow,
  type TemplateRow,
} from './inventree-1.5.0-catalogue-fake.ts'
import { FIFTH_TABLES, partLocked, recordReply } from './inventree-1.5.0-records.ts'
import { found } from './inventree-1.5.0-search.ts'
import { matchRows } from './inventory-match-lists.ts'
import {
  hasFields,
  missingPk,
  modelId,
  notFoundAnswer,
  plainName,
  relatedPk,
  unmodelledAnswer,
  type Answer,
  type Client,
  type Json,
  type Turn,
} from './inventree-1.5.0-shared.ts'

// A Part's parameters under `/5`: which values InvenTree would store, and another person's edit.

/** 1.5.0's API schema: `Parameter.data`. */
const MAX_DATA_LENGTH = 500

/**
 * The value InvenTree stores for one sent for this template, or null when it takes none or what it
 * does isn't known. `sequence_parameter_update.json` and
 * `parameter_create.json` record a template that restricts nothing. The rest isn't recorded, and is
 * read from 1.5.0's source (common/models.py): `Parameter.clean` takes a listed choice, or a value
 * `convert_physical_value` (InvenTree/conversion.py) converts; `Parameter.save` rewrites a checkbox's
 * value to `True` or `False`.
 */
function storedValue(
  template: TemplateRow,
  data: unknown,
  choices = choicesOf(template),
): string | null {
  if (!plainName(data, MAX_DATA_LENGTH)) {
    return null
  }
  if (template.checkbox) {
    return TRUE_WORDS.has(data.toLowerCase()) ? 'True' : 'False'
  }
  const taken =
    choices.length > 0
      ? choices.includes(data)
      : template.units === '' || convertible(template.units, data)
  return taken ? data : null
}

/** `str2bool` (InvenTree/helpers.py): any other word is false. */
const TRUE_WORDS = new Set(['1', 'y', 'yes', 't', 'true', 'ok', 'on'])

/** `ParameterTemplate.get_choices` (common/models.py). */
function choicesOf(template: TemplateRow) {
  return template.choices
    .split(',')
    .map((choice) => choice.trim())
    .filter((choice) => choice !== '')
}

/**
 * The values in use of the template's selection list, which 1.7.8 takes in place of its choices,
 * even when there are none (`ParameterTemplate.get_choices`, `SelectionList.get_choices`,
 * common/models.py).
 */
async function choicesInUse(client: Client, template: TemplateRow) {
  if (template.selectionlist === null) {
    return choicesOf(template)
  }
  const { rows } = await client.query(
    'SELECT value FROM fake_selection_entry WHERE list = $1 AND active ORDER BY pk',
    [template.selectionlist],
  )
  return rows.map(({ value }) => value as string)
}

/** A value as `data_numeric` keeps it (`Parameter.calculate_numeric_value`, common/models.py). */
function numeric({ units }: TemplateRow, value: string) {
  if (units !== '') {
    const converted = convertedValue(units, value)
    if (converted === null) {
      throw new Error(`fake_unmodelled_conversion: ${value} to ${units}`)
    }
    return converted
  }
  return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(value) ? Number(value) : null
}

/** `numeric_range` (InvenTree/conversion.py), whose ends count: conversion loses a little. */
const nearly = (held: number, wanted: number) =>
  held >= wanted - Math.abs(wanted) * 1e-9 && held <= wanted + Math.abs(wanted) * 1e-9

const valuesOf = async (client: Client, template: string) =>
  (await client.query('SELECT * FROM fake_listed_parameter WHERE template = $1', [template]))
    .rows as { pk: string; model_type: string; model_id: string; data: string }[]

/**
 * Whether another record has a value its template takes once (`Parameter.validate_uniqueness`,
 * common/models.py in 1.7.8): a number in the same `numeric_range` when the template has units, else
 * the same text in any case, by the database's own capitals (`iexact`).
 */
async function taken(client: Client, template: TemplateRow, value: string, own?: string) {
  if (template.unique_rule === 0) {
    return false
  }
  const number = template.units === '' ? null : numeric(template, value)
  const held = await valuesOf(client, template.pk)
  const alike = await client.query<{ data: string }>(
    'SELECT data FROM unnest($1::text[]) AS held (data) WHERE upper(data) = upper($2)',
    [held.map(({ data }) => data), value],
  )
  const sameText = new Set(alike.rows.map(({ data }) => data))
  return held.some(({ pk, model_type: model, data }) => {
    const other = numeric(template, data)
    const same = number === null ? sameText.has(data) : other !== null && nearly(other, number)
    return pk !== own && (template.unique_rule === 2 || model === 'part') && same
  })
}

/**
 * A template's values on any record (`ParameterFilter` and `ParameterList.search_fields`,
 * common/api.py in 1.7.8). The search also looks in the template's own name and units, and the
 * list can't be filtered by value.
 */
export async function templateValues(turn: Turn): Promise<Answer> {
  const { client, query } = turn
  const template = await templateRow(client, query.get('template')!)
  if (!template) {
    return unmodelledAnswer('parameter_template_unseeded')
  }
  const rows = (await valuesOf(client, template.pk)).map((row) => ({
    ...row,
    template: template.pk,
    name: template.name,
    units: template.units,
  }))
  const matching = found(rows, ['data', 'name', 'units'], query.get('search')).sort((one, other) =>
    String(one.data) < String(other.data) ? -1 : 1,
  )
  return pageOf(
    turn,
    await matchRows(client, '/api/parameter/', new URLSearchParams(), matching, FIFTH_TABLES),
  )
}

/** How a Part list names the template whose value it filters by (`filter_parametric_data`). */
export const PARAMETER_FILTER = /^parameter_([1-9]\d*)$/

/**
 * The Parts with one value for a template (`filter_parameters_by_value`, common/filters.py in
 * 1.7.8). It compares numbers whether or not the template has units, and other text in the same
 * case. A checkbox isn't modelled.
 */
export async function partsByValue(turn: Turn): Promise<Answer> {
  const { client, query } = turn
  const [name, value] = [...query].find(([key]) => PARAMETER_FILTER.test(key))!
  const pk = PARAMETER_FILTER.exec(name)![1]!
  const template = await templateRow(client, pk)
  if (!template || template.checkbox) {
    return unmodelledAnswer('part_parameter_filter')
  }
  const number = numeric(template, value)
  const parts = (await valuesOf(client, pk)).filter(({ model_type: model, data }) => {
    const other = numeric(template, data)
    const same = number === null || other === null ? data === value : nearly(other, number)
    return model === 'part' && same
  })
  const { rows } = await client.query(
    `SELECT * FROM ${FIFTH_TABLES.part} WHERE pk = ANY ($1::bigint[]) ORDER BY name, pk`,
    [parts.map(({ model_id: part }) => part)],
  )
  return pageOf(turn, await matchRows(client, '/api/part/', query, rows, FIFTH_TABLES))
}

/**
 * A selection list's entries (`SelectionEntryList`, common/api.py in 1.7.8), whose PK is `id`
 * (`SelectionEntrySerializer`, common/serializers.py). A list nobody made has none.
 */
export async function selectionEntries(turn: Turn): Promise<Answer> {
  const { client, pk: list, query } = turn
  const { rows } = await client.query(
    `SELECT * FROM fake_selection_entry
     WHERE list = $1 AND active AND ($2::text IS NULL OR value = $2) ORDER BY pk`,
    [list, query.get('value')],
  )
  return pageOf(
    turn,
    rows.map((row) => ({
      id: Number(row.pk),
      list: Number(row.list),
      value: row.value,
      label: row.value,
      description: '',
      active: row.active,
    })),
  )
}

/**
 * The value to store, or the refusal of one the template doesn't take. Only a value outside a template's
 * choices, or one it takes once and has, has a known reply, read from 1.5.0's source and not recorded: `Parameter.clean`
 * (common/models.py), whose message `run_validation` (InvenTree/serializers.py) answers by field.
 */
async function valueToStore(
  client: Client,
  template: string,
  data: unknown,
  own?: string,
): Promise<{ stored: string } | { refusal: Answer }> {
  const row = await templateRow(client, template)
  if (!row) {
    return { refusal: unmodelledAnswer('parameter_template_unseeded') }
  }
  const choices = await choicesInUse(client, row)
  const stored = storedValue(row, data, choices)
  if (stored !== null) {
    // `Parameter.clean` compares the value as sent, before a checkbox's is rewritten.
    return (await taken(client, row, data as string, own))
      ? { refusal: { status: 400, body: { data: ['Parameter value must be unique'] } } }
      : { stored }
  }
  return {
    refusal:
      choices.length > 0 && plainName(data, MAX_DATA_LENGTH)
        ? { status: 400, body: { data: ['Invalid choice for parameter value'] } }
        : unmodelledAnswer('parameter_value'),
  }
}

/**
 * The refusal of a write to a locked Part's parameters, or null. Read from 1.5.0's source, not
 * recorded: `Parameter.save` asks the Part first (`check_save`, common/models.py), which refuses
 * while `PART_ENABLE_LOCKING`, on by default, is on (`check_parameter_save`, part/models.py).
 */
async function lockRefusal(client: Client, part: string): Promise<Answer | null> {
  return (await partLocked(client, part))
    ? {
        status: 400,
        body: { non_field_errors: ['Cannot modify parameters of a locked part'] },
      }
    : null
}

const parameterReply = (client: Client, pk: string) => recordReply(client, '/api/parameter/', pk)

/** `parameter_wrong_part` answers a parameter as if it belonged to Part 145. */
function onAnotherPart(row: Json, fault: string): Json {
  return fault === 'parameter_wrong_part' ? { ...row, model_id: 145 } : row
}

/**
 * `parameter_create.json`'s fields. A second value for one template on a record is unrecorded. The
 * Part isn't looked up, as `ParameterSerializer.save` (common/serializers.py) doesn't.
 * `reject_parameter` and `forbid_parameter` refuse the create.
 */
export async function createParameter({ client, body, fault, requestId }: Turn): Promise<Answer> {
  if (fault === 'reject_parameter') {
    return { status: 400, body: { data: ['Enter a valid value.'] } }
  }
  if (fault === 'forbid_parameter') {
    return { status: 403, body: { detail: 'You do not have permission.' } }
  }
  const template = relatedPk(body.template)
  const model = modelId(body.model_id)
  const fields = hasFields(body, ['template', 'data', 'model_type', 'model_id'])
  if (!fields || !template || !model || body.model_type !== 'part') {
    return unmodelledAnswer('parameter_create_fields')
  }
  // `template` is a related field of `ParameterSerializer` (common/serializers.py).
  if (await templateMissing(client, template)) {
    return { status: 400, body: { template: [missingPk(template)] } }
  }
  const twin = await client.query(
    `SELECT 1 FROM fake_listed_parameter
     WHERE model_type = 'part' AND model_id = $1 AND template = $2`,
    [model, template],
  )
  if (twin.rowCount) {
    return unmodelledAnswer('parameter_repeated')
  }
  const value = await valueToStore(client, template, body.data)
  if ('refusal' in value) {
    return value.refusal
  }
  const locked = await lockRefusal(client, model)
  if (locked) {
    return locked
  }
  const made = await client.query(
    `INSERT INTO fake_supported (family, request_id, body)
     VALUES ('parameter', $1, $2) RETURNING pk`,
    [requestId, { model_id: model, template, data: value.stored }],
  )
  const reply = await parameterReply(client, made.rows[0].pk as string)
  return { status: 201, body: reply, stored: 'parameter_create' }
}

async function storeValue(client: Client, pk: string, data: string) {
  await client.query('UPDATE fake_match_parameter SET data = $2 WHERE pk = $1', [pk, data])
  await client.query(
    `UPDATE fake_supported SET body = body || jsonb_build_object('data', $2::text)
     WHERE pk = $1 AND family = 'parameter'`,
    [pk, data],
  )
}

/** `sequence_parameter_update.json` sent the value alone. `reject_parameter` refuses it. */
export async function patchParameter({ client, pk, body, fault }: Turn): Promise<Answer> {
  const held = await parameterReply(client, pk)
  if (!held) {
    return notFoundAnswer('Parameter')
  }
  if (fault === 'reject_parameter') {
    return { status: 400, body: { data: ['Enter a valid value.'] } }
  }
  if (!hasFields(body, ['data'])) {
    return unmodelledAnswer('parameter_update_fields')
  }
  const value = await valueToStore(client, String(held.template), body.data, pk)
  if ('refusal' in value) {
    return value.refusal
  }
  const locked = await lockRefusal(client, String(held.model_id))
  if (locked) {
    return locked
  }
  await storeValue(client, pk, value.stored)
  const reply = onAnotherPart((await parameterReply(client, pk))!, fault)
  return { status: 200, body: reply, stored: 'parameter_update' }
}

/**
 * A detail read. Under `parameter_changes_after_read` the next one answers the stored value, and
 * someone changes it, to another value its template takes, before any later read. The fault then
 * clears itself. A parameter with no such value gets 501 and the fault stays.
 */
export async function parameterDetail({ client, pk, fault }: Turn): Promise<Answer> {
  const held = await parameterReply(client, pk)
  if (!held) {
    return notFoundAnswer('Parameter')
  }
  if (fault === 'parameter_changes_after_read') {
    if (!(await changeParameter(client, pk))) {
      return unmodelledAnswer('parameter_change')
    }
    await client.query("UPDATE fake_control SET fault = 'none' WHERE id = 1")
  }
  return { status: 200, body: onAnotherPart(held, fault) }
}

/** A value the template takes that isn't the one stored, or null when none is known. */
async function otherValue(client: Client, template: TemplateRow, pk: string, data: unknown) {
  const choices = await choicesInUse(client, template)
  for (const value of [...choices, 'edited', 'edited again', '1', '2', 'True', 'False']) {
    const stored = storedValue(template, value, choices) === value
    if (value !== data && stored && !(await taken(client, template, value, pk))) {
      return value
    }
  }
  return null
}

/**
 * Someone changes a parameter to another value its template takes. Returns false, changing nothing,
 * when the parameter or its template isn't held here, or the template takes no other value.
 */
async function changeParameter(client: Client, pk: string): Promise<boolean> {
  const held = await parameterReply(client, pk)
  const template = held && (await templateRow(client, String(held.template)))
  const value = template ? await otherValue(client, template, pk, held.data) : null
  if (value === null) {
    return false
  }
  await storeValue(client, pk, value)
  return true
}

/** The same edit as a test asks for it, which fails loudly when it can't be made. */
export async function editParameter(pool: Pool, pk: string) {
  if (!(await transaction(pool, (client) => changeParameter(client, pk)))) {
    throw new Error('fake_unmodelled_parameter_change')
  }
}
