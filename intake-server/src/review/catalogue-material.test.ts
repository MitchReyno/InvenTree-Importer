import { assert, describe, test } from 'vitest'
import { validate, type CapturePartSpecDto } from '@invimport/contracts'
import {
  catalogueSnapshot,
  COMPONENTS,
  EPROM,
  GRADE,
  GRADE_LINK,
  MEMORY,
  RESISTANCE,
  RESISTANCE_LINK,
  UNUSED,
  type DraftValues,
} from '#test/support/catalogue-snapshot.ts'
import type { CatalogueRecord } from '#/execution/effects/catalogue-plan.ts'
import {
  draftIssue,
  draftName,
  neededDrafts,
  refusedDraftIssue,
  refusedValueIssues,
  reviewedDrafts,
} from './catalogue-material.ts'

const LOT = '30000000-0000-4000-8000-000000000003'

function needed(values: DraftValues = {}, change: Partial<CapturePartSpecDto> = {}) {
  const { catalogue_drafts: drafts, parts } = catalogueSnapshot(values, change)
  const { choice } = parts[0]!
  const spec = (choice as { spec: CapturePartSpecDto }).spec
  const records = new Map(neededDrafts(spec, drafts).map((draft) => [draft.record.draftId, draft]))
  return { records, spec, drafts, record: (id: string) => records.get(id)!.record }
}
const refusal = (record: CatalogueRecord) => refusedDraftIssue(record, LOT)?.message ?? null

describe('catalogue-material', () => {
  test('a Part needs its drafts and all they name, each as InvenTree will store it', () => {
    const { records, record } = needed({
      memory: { name: 'Non\u00a0volatile\u200e' },
      grade: { choices: ['Mil\u00a0spec'], units: null },
    })
    assert.isFalse(records.has(UNUSED))
    assert.deepEqual(record(MEMORY), {
      draftId: MEMORY,
      kind: 'category',
      spec: { name: 'Non volatile', parent: { pk: COMPONENTS.pk } },
    })
    assert.deepEqual(record(EPROM).spec, { name: 'EPROM', parent: { draftId: MEMORY } })
    assert.deepEqual(record(GRADE).spec, {
      name: 'Grade',
      units: null,
      choices: ['Mil spec'],
      checkbox: false,
    })
    assert.deepEqual(record(RESISTANCE_LINK).spec, {
      category: { draftId: EPROM },
      template: { pk: RESISTANCE.pk },
    })
  })

  test('each record already in InvenTree is named with its observation', () => {
    const { records } = needed()
    assert.deepEqual(records.get(MEMORY)!.names, [
      { model: 'category', pk: '81', observationId: COMPONENTS.observation_id },
    ])
    assert.deepEqual(records.get(RESISTANCE_LINK)!.names, [
      { model: 'parameter_template', pk: '11', observationId: RESISTANCE.observation_id },
    ])
    assert.deepEqual(records.get(GRADE_LINK)!.names, [])
  })

  test('a Part that names no draft needs none', () => {
    const { records, spec, drafts } = needed(
      {},
      { category: COMPONENTS, parameters: [], manufacturer: null },
    )
    assert.strictEqual(records.size, 0)
    assert.isEmpty(reviewedDrafts(spec, drafts))
    assert.isEmpty(neededDrafts(needed().spec, undefined))
  })

  test('a review binds the drafts as they were typed, in one order', () => {
    const { spec, drafts } = needed({ memory: { name: 'Non\u00a0volatile' } })
    const bound = reviewedDrafts(spec, drafts)
    assert.deepEqual(bound, reviewedDrafts(spec, [...drafts!].reverse()))
    assert.deepInclude(bound[0], { draftId: MEMORY, kind: 'category' })
    assert.deepInclude(bound[0]!.value, { name: 'Non\u00a0volatile' })
    assert.lengthOf(bound, 6)
  })

  test('what InvenTree would refuse is said, with the draft it is about', () => {
    const template = (spec: object): CatalogueRecord => ({
      draftId: GRADE,
      kind: 'parameter_template',
      spec: { name: 'Grade', units: null, choices: [], checkbox: false, ...spec },
    })
    for (const [record, reason] of [
      [template({ name: '<i>Grade</i>' }), 'its name would be read as HTML'],
      [template({ units: 'V&amp;' }), 'its units would be read as HTML'],
      [template({ choices: ['a', '&lt;5'] }), 'its choices would be read as HTML'],
      [template({ name: '' }), 'its name would be empty'],
      [template({ choices: ['a', 'a'] }), 'two of its choices would be the same'],
      [template({ checkbox: true, units: 'V' }), 'a checkbox can’t have units or choices'],
      [template({ checkbox: true, choices: ['a'] }), 'a checkbox can’t have units or choices'],
    ] as const) {
      assert.include(refusal(record), reason)
    }
    assert.isNull(refusal(template({ choices: ['< 5 V', 'R&D'], units: 'V' })))
    assert.isNull(refusal(needed().record(GRADE_LINK)))
  })

  test('a value outside a new parameter’s choices is named, as InvenTree compares them', () => {
    const refused = (value: string, values: DraftValues = {}) => {
      const { records, spec } = needed(values)
      const parameters = [{ ...spec.parameters[0]!, value }, spec.parameters[1]!]
      const drafts = [...records.values()].map(({ record }) => record)
      return refusedValueIssues({ parameters }, drafts, LOT)
    }
    const [issue] = refused('military')
    validate('ManualIssue', issue)
    assert.strictEqual(issue!.code, 'catalogue_value_refused')
    assert.strictEqual(issue!.catalogue!.draft_id, GRADE)
    assert.include(issue!.message, '“military”: it isn’t one of the choices of the new parameter')
    assert.isEmpty(refused(' Military '))
    assert.isEmpty(refused('anything', { grade: { choices: [] } }))
  })

  test('an issue names its draft shortly, and fits the contract', () => {
    const { record } = needed({ memory: { name: '𝄞'.repeat(100) } })
    assert.strictEqual(draftName(record(MEMORY)), `the new category “${'𝄞'.repeat(59)}…”`)
    assert.strictEqual(draftName(record(GRADE)), 'the new parameter “Grade”')
    assert.strictEqual(draftName(record(GRADE_LINK)), 'the new template link')
    const issue = draftIssue('catalogue_record_exists', 'Taken.', record(GRADE), LOT, {
      pk: '165',
      label: 'GRADE',
    })
    validate('ManualIssue', issue)
    assert.deepEqual(issue.catalogue, {
      draft_id: GRADE,
      kind: 'parameter_template',
      existing: { pk: '165', label: 'GRADE' },
    })
  })
})
