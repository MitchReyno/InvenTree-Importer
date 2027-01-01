import type { Pool, PoolClient } from 'pg'
import type { ManualIssueDto } from '@invimport/contracts'
import type { CatalogueBinding } from '#/execution/effects/catalogue-plan.ts'
import type { PartBinding } from '#/execution/effects/effects-plan.ts'
import { failDamaged } from '#/capture/model.ts'
import {
  PART_PARAMETER_MODEL,
  type MatchParameter,
  type MatchReader,
  type MatchSelectionEntry,
} from '#/inventory/match-reads.ts'
import {
  newValueRefusal,
  sameUniqueValue,
  valueSearch,
  valueStored,
  type TemplateValues,
} from '#/inventory/parameter-values.ts'
import { storedText } from '#/inventory/stored-text.ts'
import { shortened } from './catalogue-material.ts'
import { eachOf } from './each-of.ts'
import { issue } from './issue.ts'
import { LIST_PAGE, searchList, type Unsearched } from './list-search.ts'
import { answeredReads, journalledReader, parameterRows } from './match/match-gate.service.ts'
import type { ManualMaterial } from './model.ts'
import { newPartValues, type NewPartValues, type ReadTemplate } from './new-record-issues.ts'

/** What InvenTree would refuse a value for, or why that isn't known. */
type Finding = { kind: 'not_listed' } | { kind: 'taken'; holder: string } | Unsearched

/** Parts whose value equals one as a number that are each read for how it is written. */
const SAME_NUMBER_MAX = 5

/**
 * Whether a selection list has the value in use. A list with none takes any value
 * (`Parameter.clean` and `SelectionList.get_choices`, common/models.py in InvenTree 1.7.8).
 */
async function listFinding(
  reader: MatchReader,
  selectionList: string,
  value: string,
): Promise<Finding | null> {
  const entries = { kind: 'list_selection_entries', selection_list: selectionList } as const
  // A database that ignores case answers with each entry that differs only in it.
  const listed = await searchList<MatchSelectionEntry, 'listed'>(
    reader,
    { ...entries, value, limit: LIST_PAGE, offset: 0 },
    (rows) => (rows.some((entry) => entry.value === value) ? 'listed' : null),
  )
  if (listed !== null) {
    return listed === 'listed' ? null : listed
  }
  const any = await reader.list({ ...entries, limit: 1, offset: 0 })
  if (any.kind !== 'found' || any.rows.length !== Math.min(any.count, 1)) {
    return 'unknown'
  }
  // The value may have been put in use since the first read.
  const other = any.rows.find((entry) => entry.value !== value)
  return other ? { kind: 'not_listed' } : null
}

/**
 * The Part whose value for a template InvenTree counts as this one. Its Part list compares numbers
 * for a template without units too, where uniqueness compares text, so each such Part's own value
 * is read.
 */
async function partFinding(
  reader: MatchReader,
  template: string,
  { units }: TemplateValues,
  value: string,
  deadline: number,
): Promise<Finding | null> {
  const equal = await reader.list({
    kind: 'list_parts_by_value',
    template,
    value,
    limit: SAME_NUMBER_MAX,
    offset: 0,
  })
  if (equal.kind !== 'found') {
    return 'unknown'
  }
  // A row answered twice stands for one that wasn't.
  const answered = new Set(equal.rows.map(({ pk }) => pk)).size
  if (answered < Math.min(equal.count, SAME_NUMBER_MAX)) {
    return 'unknown'
  }
  for (const { pk } of equal.rows) {
    const held = units === null ? await parameterRows(reader, pk, deadline) : null
    if (held === undefined) {
      return 'unknown'
    }
    if (
      held === null ||
      held.some((row) => row.template === template && sameUniqueValue({ units }, row.data, value))
    ) {
      return { kind: 'taken', holder: `Part #${pk}` }
    }
  }
  return equal.count > equal.rows.length ? 'too_many' : null
}

/**
 * The record that has a value its template takes once (`Parameter.validate_uniqueness`,
 * common/models.py in InvenTree 1.7.8). InvenTree's parameter list can't be filtered by value, only
 * searched for text. Its Part list can: it converts units, and matches other text in the same case.
 * TODO(#1630): another kind of record's equal value with its unit written another way isn't found.
 */
async function takenFinding(
  reader: MatchReader,
  template: string,
  values: TemplateValues,
  value: string,
  deadline: number,
): Promise<Finding | null> {
  const cased = value.toLowerCase() !== value.toUpperCase()
  // A checkbox's list matches every Part whose box is the same.
  if (values.units !== null || !(cased || values.checkbox)) {
    const onPart = await partFinding(reader, template, values, value, deadline)
    if (onPart !== null || values.unique === 'parts') {
      return onPart
    }
  }
  const search = valueSearch(values, value)
  return searchList<MatchParameter, Finding>(
    reader,
    {
      kind: 'search_template_values',
      template,
      ...(search ? { search } : {}),
      limit: LIST_PAGE,
      offset: 0,
    },
    (rows) => {
      const row = rows.find(
        ({ data, model_type: model }) =>
          (values.unique === 'all' || model === PART_PARAMETER_MODEL) &&
          sameUniqueValue(values, data, value),
      )
      return row
        ? {
            kind: 'taken',
            holder:
              row.model_type === PART_PARAMETER_MODEL ? `Part #${row.model_id}` : 'another record',
          }
        : null
    },
  )
}

async function valueFinding(
  reader: MatchReader,
  template: string,
  values: TemplateValues,
  value: string,
  deadline: number,
): Promise<Finding | null> {
  const unlisted =
    values.selectionList === null ? null : await listFinding(reader, values.selectionList, value)
  if (unlisted !== null || values.unique === 'none') {
    return unlisted
  }
  return takenFinding(reader, template, values, value, deadline)
}

function findingText(finding: Finding, { label, values }: ReadTemplate, value: string) {
  const name = `the parameter “${shortened(label, 40)}”`
  const quoted = `“${shortened(value, 40)}”`
  if (finding === 'unknown') {
    return `InvenTree couldn’t be checked for ${quoted} in ${name}. No executable preparation was created; prepare again.`
  }
  if (finding === 'too_many') {
    const change = values.units === null ? 'write a longer value, or ' : ''
    return `${quoted} can’t be checked against the many values of ${name}. Preparing again won’t help: ${change}let the parameter repeat values in InvenTree.`
  }
  if (finding.kind === 'not_listed') {
    return `InvenTree would refuse ${quoted}: it isn’t in use in the selection list of ${name}. Change the value.`
  }
  return `InvenTree would refuse ${quoted}: ${name} takes each value once, and ${finding.holder} has it. Change the value.`
}

/**
 * The values another new Part of the same round is also given, though their template takes each once.
 * TODO(#1630): one with its unit written another way is found only by InvenTree.
 */
function repeatedValues(
  parts: readonly NewPartValues[],
  templates: ReadonlyMap<string, ReadTemplate>,
) {
  const given = new Map<string, { value: string; name: string }[]>()
  return parts.flatMap(({ name, lotIds, values }) =>
    values.flatMap(({ template, value }) => {
      const read = templates.get(template)
      if (!read || read.values.unique === 'none') {
        return []
      }
      const before = given.get(template) ?? []
      given.set(template, [...before, { value, name }])
      const twin = before.find((other) =>
        sameUniqueValue(read.values, valueStored(read.values, other.value), value),
      )
      return twin
        ? lotIds.map((lotId) =>
            issue(
              'catalogue_value_refused',
              findingText(
                { kind: 'taken', holder: `the new Part “${shortened(twin.name, 40)}”` },
                read,
                value,
              ),
              lotId,
            ),
          )
        : []
    }),
  )
}

/**
 * The values of new Parts that a template's selection list or uniqueness would refuse, and those
 * whose list couldn't be read in full: a refused or partial list is never absence. The template's
 * own read says which lists there are.
 */
export async function observeParameterValues(
  pool: Pool,
  reader: MatchReader | undefined,
  scope: { batchId: string; commandId: string },
  planned: {
    material: Pick<ManualMaterial, 'effects'>
    parts: readonly PartBinding[]
    catalogue: readonly CatalogueBinding[]
  },
  templates: ReadonlyMap<string, ReadTemplate>,
  deadline: number,
): Promise<ManualIssueDto[]> {
  const parts = newPartValues(planned.material, planned.parts, planned.catalogue).map((part) => ({
    ...part,
    values: part.values.map((item) => ({ ...item, value: storedText(item.value) })),
  }))
  const issues = await eachOf(parts, async ({ subjectId, lotIds, values }) => {
    const journal =
      reader &&
      journalledReader(pool, reader, { ...scope, subjectKind: 'part', subjectId }, deadline).reader
    const found: ManualIssueDto[] = []
    for (const { template, value } of values) {
      const read = templates.get(template)
      const listed = read && (read.values.selectionList !== null || read.values.unique !== 'none')
      // One its template's own read refuses has its issue already.
      if (!listed || newValueRefusal(read.values, value)) {
        continue
      }
      const finding = journal
        ? await valueFinding(journal, template, read.values, value, deadline)
        : 'unknown'
      if (finding === null) {
        continue
      }
      const code =
        typeof finding === 'string' ? 'inventory_read_unavailable' : 'catalogue_value_refused'
      const text = findingText(finding, read, value)
      found.push(...lotIds.map((lotId) => issue(code, text, lotId)))
    }
    return found
  })
  return [...issues.flat(), ...repeatedValues(parts, templates)]
}

/**
 * Refuses a preparation whose journalled reads for its new Parts' values aren't whole and
 * answered. Which values needed a read isn't kept: the template's rules said so.
 */
export async function requireParameterValueReads(
  client: PoolClient,
  scope: { batchId: string; commandId: string },
  parts: readonly PartBinding[],
) {
  const reads = await answeredReads(client, { ...scope, subjectKind: 'part' })
  const made = new Set(parts.filter(({ prior }) => !prior).map(({ subjectId }) => subjectId))
  const sequences = new Map<string, number>()
  for (const read of reads) {
    const sequence = (sequences.get(read.subjectId) ?? 0) + 1
    if (!made.has(read.subjectId) || read.sequence !== sequence) {
      failDamaged('retained_preparation_corrupt')
    }
    sequences.set(read.subjectId, sequence)
  }
}
