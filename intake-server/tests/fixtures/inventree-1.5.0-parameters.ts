import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { templateRow, type TemplateRow } from './inventree-1.5.0-catalogue-fake.ts'
import {
  hasFields,
  lockRecords,
  modelId,
  notFoundAnswer,
  plainName,
  relatedPk,
  type Answer,
  type Client,
  type Json,
} from './inventree-1.5.0-shared.ts'

// Which parameter values `/5` may store, and the edit another person makes to one.

/** `docs/InvenTree API.yaml`: `Parameter.data`. */
const MAX_DATA_LENGTH = 500

/** `template_create_units.json`: the one unit InvenTree was recorded to accept. */
const RECORDED_UNIT = 'ohm'

/**
 * Whether InvenTree stores a value for this template as sent. `sequence_parameter_update.json` and
 * `parameter_create.json` record a template that restricts nothing. The rest isn't recorded, and is
 * read from 1.5.0's source (common/models.py): `Parameter.clean` takes a listed choice, or a value
 * `convert_physical_value` (InvenTree/conversion.py) converts, such as a plain number alone or with
 * the template's own unit; `Parameter.save` rewrites a checkbox's value to `True` or `False`.
 */
function valueTaken(template: TemplateRow, data: unknown): data is string {
  if (!plainName(data, MAX_DATA_LENGTH)) {
    return false
  }
  if (template.checkbox) {
    return data === 'True' || data === 'False'
  }
  if (template.choices !== '') {
    return choicesOf(template).includes(data)
  }
  if (template.units !== '') {
    return template.units === RECORDED_UNIT && /^[0-9]{1,9}(\.[0-9]{1,9})?( ?ohm)?$/.test(data)
  }
  return true
}

/** `ParameterTemplate.get_choices` (common/models.py). */
function choicesOf(template: TemplateRow) {
  return template.choices
    .split(',')
    .map((choice) => choice.trim())
    .filter((choice) => choice !== '')
}

async function valueRefusal(client: Client, template: string, data: unknown) {
  const row = await templateRow(client, template)
  if (!row) {
    return 'parameter_template_unseeded'
  }
  return valueTaken(row, data) ? null : 'parameter_value'
}

/** `parameter_create.json`'s fields. A second value for one template on a record is unrecorded. */
export async function parameterCreateRefusal(client: Client, body: Json) {
  const template = relatedPk(body.template)
  const model = modelId(body.model_id)
  const fields = hasFields(body, ['template', 'data', 'model_type', 'model_id'])
  if (!fields || !template || !model || body.model_type !== 'part') {
    return 'parameter_create_fields'
  }
  const twin = await client.query(
    `SELECT 1 FROM fake_match_parameter
     WHERE model_type IN ('part', 'part.part') AND model_id = $1 AND template = $2
     UNION ALL
     SELECT 1 FROM fake_supported
     WHERE family = 'parameter' AND body->>'model_id' = $1::text AND body->>'template' = $2::text`,
    [model, template],
  )
  return twin.rowCount ? 'parameter_repeated' : valueRefusal(client, template, body.data)
}

async function heldParameter(client: Client, pk: string) {
  const result = await client.query(
    `SELECT template::text, data FROM fake_match_parameter WHERE pk = $1
     UNION ALL
     SELECT body->>'template', body->>'data' FROM fake_supported
     WHERE pk = $1 AND family = 'parameter'`,
    [pk],
  )
  return result.rows[0] as { template: string; data: string } | undefined
}

/** `sequence_parameter_update.json` sent the value alone. */
export async function parameterUpdateRefusal(
  client: Client,
  pk: string,
  body: Json,
): Promise<string | Answer | null> {
  const held = await heldParameter(client, pk)
  if (!held) {
    return notFoundAnswer('Parameter')
  }
  return hasFields(body, ['data'])
    ? valueRefusal(client, held.template, body.data)
    : 'parameter_update_fields'
}

/** A value the template takes that isn't the one stored, or null when none is known. */
function otherValue(template: TemplateRow, data: string) {
  const candidates = [...choicesOf(template), 'edited', 'edited again', '1', '2', 'True', 'False']
  return candidates.find((value) => value !== data && valueTaken(template, value)) ?? null
}

/**
 * Someone changes a parameter to another value its template takes. Returns false, changing nothing,
 * when the parameter or its template isn't held here, or the template takes no other value.
 */
export async function changeParameter(client: Client, pk: string): Promise<boolean> {
  const held = await heldParameter(client, pk)
  const template = held && (await templateRow(client, held.template))
  const value = template ? otherValue(template, held.data) : null
  if (value === null) {
    return false
  }
  await client.query('UPDATE fake_match_parameter SET data = $2 WHERE pk = $1', [pk, value])
  await client.query(
    `UPDATE fake_supported SET body = body || jsonb_build_object('data', $2::text)
     WHERE pk = $1 AND family = 'parameter'`,
    [pk, value],
  )
  return true
}

/** The same edit as a test asks for it, which fails loudly when it can't be made. */
export async function editParameter(pool: Pool, pk: string) {
  const changed = await transaction(pool, async (client) => {
    await lockRecords(client)
    return changeParameter(client, pk)
  })
  if (!changed) {
    throw new Error('fake_unmodelled_parameter_change')
  }
}
