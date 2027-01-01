import { assert, describe, test } from 'vitest'
import { cataloguePlan, DRAFTS } from '#test/support/catalogue-plan.ts'
import { id, supportedState } from '#test/support/effects-run-plan.ts'
import {
  attributedCreatePks,
  catalogueCreateBody,
  plannedCategoryPk,
  plannedPartSpec,
  resolvedInput,
  sameBody,
  usablePks,
} from './catalogue-body.ts'

const PRIOR = { runId: id(901), intentId: id(902), pk: '610' }
const none = () => null
const { plan, keys } = cataloguePlan()

describe('catalogue-body', () => {
  test('each create sends InvenTree’s own fields, and nothing the draft leaves unset', () => {
    const { memory, eprom, resistance, grade, gradeLink, acme } = DRAFTS
    const body = (draft: { draftId: string }, created = none as (key: string) => string | null) =>
      catalogueCreateBody(plan, draft.draftId, created)
    const made = (key: string) => (key === keys.grade ? '620' : '611')

    assert.deepEqual(body(memory), { name: 'Memory', parent: '81' })
    assert.deepEqual(body(eprom, made), { name: 'EPROM', parent: '611' })
    assert.deepEqual(body(resistance), { name: 'Pull-up', units: 'ohm' })
    assert.deepEqual(body(grade), { name: 'Grade', choices: 'Commercial,Military' })
    assert.deepEqual(body(gradeLink, made), { category: '611', template: '620' })
    assert.deepEqual(body(acme), { name: 'Acme', is_manufacturer: true, is_supplier: false })
  })

  test('a checkbox is sent as one, and a top-level category without a parent', () => {
    const checkbox = { name: 'Tested', units: null, choices: [], checkbox: true }
    const { plan: other } = cataloguePlan({
      drafts: {
        memory: { ...DRAFTS.memory, spec: { name: 'Memory', parent: null } },
        grade: { ...DRAFTS.grade, spec: checkbox },
      },
    })
    assert.deepEqual(catalogueCreateBody(other, DRAFTS.memory.draftId, none), { name: 'Memory' })
    assert.deepEqual(catalogueCreateBody(other, DRAFTS.grade.draftId, none), {
      name: 'Tested',
      checkbox: true,
    })
  })

  test('a create has no body while a record it names has no PK', () => {
    assert.isNull(catalogueCreateBody(plan, DRAFTS.eprom.draftId, none))
    assert.isNull(catalogueCreateBody(plan, DRAFTS.gradeLink.draftId, none))
    assert.isNull(plannedPartSpec(plan, plan.parts[0]!, none))
    assert.throws(() => catalogueCreateBody(plan, id(1), none), 'catalogue_draft_missing')
  })

  test('a Part’s category is the record its draft became', () => {
    const [part] = plan.parts
    assert.strictEqual(
      plannedCategoryPk(plan, part!, () => '612'),
      '612',
    )
    assert.isNull(plannedCategoryPk(plan, part!, none))
    const reused = cataloguePlan({ priors: { eprom: PRIOR } }).plan
    assert.strictEqual(plannedCategoryPk(reused, part!, none), PRIOR.pk)
  })

  test('a changed or deleted record is attributed still, but not used', () => {
    const operationKey = keys.memory
    const state = { operationKey, kind: 'create_category', remotePks: ['611'] }
    const pks = (fields: object) => {
      const states = [supportedState({ ...state, ...fields })]
      return [usablePks(states)(operationKey), attributedCreatePks(states)(operationKey)]
    }
    assert.deepEqual(pks({ certainty: 'confirmed' }), ['611', '611'])
    assert.deepEqual(pks({ certainty: 'confirmed', recordDeleted: true }), [null, '611'])
    assert.deepEqual(pks({ certainty: 'confirmed', verification: 'missing_or_changed' }), [
      null,
      '611',
    ])
    assert.deepEqual(pks({ certainty: 'unknown' }), [null, '611'])
    assert.deepEqual(pks({ certainty: 'unknown', remotePks: [] }), [null, null])
    assert.isNull(attributedCreatePks([])(operationKey))
  })

  test('an input names each new record by its PK', () => {
    const input = { template_operation_key: keys.grade, data: 'Military' }
    assert.deepEqual(
      resolvedInput(input, () => '620'),
      { template: '620', data: 'Military' },
    )
    assert.isNull(resolvedInput(input, none))
    assert.deepEqual(resolvedInput({ template: '11' }, none), { template: '11' })
  })

  test('bodies are the same whatever order their fields are in', () => {
    assert.isTrue(sameBody({ name: 'A', parent: '1' }, { parent: '1', name: 'A' }))
    assert.isFalse(sameBody({ name: 'A' }, { name: 'B' }))
    assert.isFalse(sameBody({ name: 'A' }, null))
  })
})
