import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { templateMissing, templateRow, type TemplateRow } from './inventree-1.5.0-catalogue-fake.ts'
import { partLocked, recordReply } from './inventree-1.5.0-records.ts'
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

/** `docs/InvenTree API.yaml`: `Parameter.data`. */
const MAX_DATA_LENGTH = 500

/** `template_create_units.json`: the one unit InvenTree was recorded to accept. */
const RECORDED_UNIT = 'ohm'

/**
 * The value InvenTree stores for one sent for this template, or null when it takes none or what it
 * does isn't known. `sequence_parameter_update.json` and
 * `parameter_create.json` record a template that restricts nothing. The rest isn't recorded, and is
 * read from 1.5.0's source (common/models.py): `Parameter.clean` takes a listed choice, or a value
 * `convert_physical_value` (InvenTree/conversion.py) converts, such as a plain number alone or with
 * the template's own unit; `Parameter.save` rewrites a checkbox's value to `True` or `False`.
 */
function storedValue(template: TemplateRow, data: unknown): string | null {
  if (!plainName(data, MAX_DATA_LENGTH)) {
    return null
  }
  if (template.checkbox) {
    return TRUE_WORDS.has(data.toLowerCase()) ? 'True' : 'False'
  }
  const taken =
    template.choices !== ''
      ? choicesOf(template).includes(data)
      : template.units === '' ||
        (template.units === RECORDED_UNIT && /^[0-9]{1,9}(\.[0-9]{1,9})?( ?ohm)?$/.test(data))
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
 * The value to store, or the refusal of one the template doesn't take. Only a value outside a template's
 * choices has a known reply, read from 1.5.0's source and not recorded: `Parameter.clean`
 * (common/models.py), whose message `run_validation` (InvenTree/serializers.py) answers by field.
 */
async function valueToStore(
  client: Client,
  template: string,
  data: unknown,
): Promise<{ stored: string } | { refusal: Answer }> {
  const row = await templateRow(client, template)
  if (!row) {
    return { refusal: unmodelledAnswer('parameter_template_unseeded') }
  }
  const stored = storedValue(row, data)
  if (stored !== null) {
    return { stored }
  }
  return {
    refusal:
      row.choices !== '' && plainName(data, MAX_DATA_LENGTH)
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
  const value = await valueToStore(client, String(held.template), body.data)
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
function otherValue(template: TemplateRow, data: unknown) {
  const candidates = [...choicesOf(template), 'edited', 'edited again', '1', '2', 'True', 'False']
  return candidates.find((value) => value !== data && storedValue(template, value) === value) ?? null
}

/**
 * Someone changes a parameter to another value its template takes. Returns false, changing nothing,
 * when the parameter or its template isn't held here, or the template takes no other value.
 */
async function changeParameter(client: Client, pk: string): Promise<boolean> {
  const held = await parameterReply(client, pk)
  const template = held && (await templateRow(client, String(held.template)))
  const value = template ? otherValue(template, held.data) : null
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
