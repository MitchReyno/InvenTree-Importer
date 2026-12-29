import { assert, describe, test } from 'vitest'
import { draftBindings, DRAFTS, type DraftName } from '#test/support/catalogue-plan.ts'
import { id } from '#test/support/effects-run-plan.ts'
import { supplierBinding } from '#test/support/new-supplier.ts'
import type { CatalogueRecord } from '#/execution/effects/catalogue-plan.ts'
import { clashIn, clashRead, twinIn, twinRead } from './catalogue-clashes.ts'

const PRIOR = { runId: id(901), intentId: id(902), pk: '610' }
const PAGE = { limit: 100, offset: 0 }

function planned(records: Parameters<typeof draftBindings>[0] = {}) {
  const bindings = draftBindings(records)
  const catalogue = [...bindings.values()]
  const of = (name: DraftName) => bindings.get(DRAFTS[name].draftId)!
  return {
    read: (name: DraftName) => clashRead(catalogue, of(name)),
    clash: (name: DraftName, rows: Parameters<typeof clashIn>[2]) =>
      clashIn(catalogue, of(name), rows),
    twinRead: (name: DraftName) => twinRead(catalogue, of(name)),
    twin: (name: DraftName, rows: Parameters<typeof twinIn>[1]) => twinIn(of(name), rows),
  }
}

describe('catalogue-clashes', () => {
  test('each draft is looked for in the list that would hold its twin', () => {
    const { read } = planned({ priors: { eprom: PRIOR } })
    assert.deepEqual(read('memory'), {
      kind: 'list_child_categories',
      parent: '81',
      name: 'Memory',
      ...PAGE,
    })
    assert.deepEqual(read('grade'), {
      kind: 'search_parameter_templates',
      search: 'Grade',
      ...PAGE,
    })
    assert.deepEqual(read('existingLink'), { kind: 'list_category_parameters', category: '610' })
    assert.deepEqual(read('acme'), { kind: 'list_companies', name: 'Acme', ...PAGE })
    const memory: CatalogueRecord = {
      ...DRAFTS.memory,
      spec: { name: 'Memory', parent: null },
    }
    assert.deepEqual(planned({ drafts: { memory } }).read('memory'), {
      kind: 'list_top_categories',
      name: 'Memory',
      ...PAGE,
    })
  })

  test('nothing can clash with a draft inside another new one', () => {
    const { read, twinRead: twins } = planned()
    assert.isNull(read('eprom'))
    assert.isNull(twins('eprom'))
    assert.isNull(read('existingLink'))
    assert.isNull(planned({ priors: { eprom: PRIOR } }).read('gradeLink'))
  })

  test('only the record InvenTree’s own rule compares is a clash', () => {
    const { clash } = planned({ priors: { eprom: PRIOR } })
    assert.deepEqual(clash('memory', [{ pk: '5', name: 'Memory' }]), { pk: '5', label: 'Memory' })
    assert.isNull(clash('memory', [{ pk: '5', name: 'memory' }]))
    // Template names are unique in any case (`template_create_duplicate_name_other_case.json`).
    assert.deepEqual(
      clash('grade', [
        { pk: '6', name: 'Grade 2' },
        { pk: '7', name: 'GRADE' },
      ]),
      { pk: '7', label: 'GRADE' },
    )
    // A deleted category's list is every category's (`CategoryParameterList`, part/api.py).
    assert.isNull(clash('existingLink', [{ pk: '8', category: '99', template: '11' }]))
    assert.isNull(clash('existingLink', [{ pk: '8', category: '610', template: '12' }]))
    assert.deepInclude(clash('existingLink', [{ pk: '8', category: '610', template: '11' }]), {
      pk: '8',
    })
  })

  test('a company clashes by name with a blank email, and may lack the role', () => {
    const { clash } = planned()
    const row = { pk: '9', name: 'Acme', email: '', is_manufacturer: true }
    assert.deepEqual(clash('acme', [row]), { pk: '9', label: 'Acme' })
    for (const email of ['sales@acme.test', null]) {
      assert.isNull(clash('acme', [{ ...row, email }]))
    }
    assert.isNull(clash('acme', [{ ...row, name: 'ACME' }]))
    assert.deepEqual(clash('acme', [{ ...row, is_manufacturer: false }]), {
      pk: '9',
      label: 'Acme',
      lacksRole: true,
    })
  })

  test('a new supplier is looked for by name in any role, and clashes as a manufacturer does', () => {
    const rockby = supplierBinding()
    assert.deepEqual(clashRead([], rockby), { kind: 'list_companies', name: 'Rockby', ...PAGE })
    const row = { pk: '9', name: 'Rockby', email: '', is_manufacturer: false, is_supplier: true }
    assert.deepEqual(clashIn([], rockby, [row]), { pk: '9', label: 'Rockby' })
    for (const email of ['sales@rockby.test', null]) {
      assert.isNull(clashIn([], rockby, [{ ...row, email }]))
    }
    assert.isNull(clashIn([], rockby, [{ ...row, name: 'ROCKBY' }]))
    const maker = { ...row, is_manufacturer: true, is_supplier: false }
    assert.deepEqual(clashIn([], rockby, [maker]), { pk: '9', label: 'Rockby', lacksRole: true })
  })

  test('a name that differs only in case is a twin, of a category or a manufacturer', () => {
    const { twinRead: search, twin } = planned()
    assert.deepInclude(search('memory'), {
      kind: 'list_child_categories',
      parent: '81',
      search: 'Memory',
    })
    assert.deepInclude(search('acme'), { kind: 'list_companies', search: 'Acme' })
    assert.isNull(search('grade'))
    assert.isNull(search('gradeLink'))
    const rows = [
      { pk: '4', name: 'Memory cards' },
      { pk: '5', name: 'memory' },
    ]
    assert.deepEqual(twin('memory', rows), { pk: '5', label: 'memory' })
    assert.isNull(twin('memory', [{ pk: '5', name: 'Memory' }]))
  })
})
