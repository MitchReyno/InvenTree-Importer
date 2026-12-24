import { assert, describe, test } from 'vitest'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { supportedState } from '#test/support/effects-run-plan.ts'
import { supportedEffectResultState } from './supported-effect-result.ts'

describe('supported-effect-result', () => {
  const IDLE = { inactive: true, recoveryRequired: false }

  function result(fields: Partial<SupportedState>, run = IDLE) {
    const state = supportedState({ kind: 'parameter_fill', ...fields })
    return supportedEffectResultState(state, run, [state])
  }

  test('an unsent effect offers a resume only once its run is idle with nothing unknown', () => {
    assert.deepEqual(result({}), { recovery_action: 'resume_effect' })
    assert.deepEqual(result({}, { inactive: false, recoveryRequired: false }), {
      recovery_action: null,
    })
    assert.deepEqual(result({}, { inactive: true, recoveryRequired: true }), {
      recovery_action: null,
    })
  })

  test('an unsent effect on a deleted record says so and offers nothing, whatever the run does', () => {
    for (const inactive of [true, false]) {
      for (const recoveryRequired of [true, false]) {
        assert.deepEqual(result({ targetDeleted: true }, { inactive, recoveryRequired }), {
          recovery_action: null,
          target_deleted: true,
        })
      }
    }
  })

  test('a confirmed effect whose Part was found deleted says so and keeps its check', () => {
    const confirmed: Partial<SupportedState> = {
      certainty: 'confirmed',
      remotePks: ['5501'],
      parentDeleted: true,
    }
    assert.deepEqual(result(confirmed), { recovery_action: 'verify_effect', parent_deleted: true })
    assert.deepEqual(result(confirmed, { inactive: false, recoveryRequired: false }), {
      recovery_action: null,
      parent_deleted: true,
    })
  })

  test('an effect waiting on another offers no resume', () => {
    assert.deepEqual(result({ kind: 'stock_attachment', dependencyUnconfirmed: true }), {
      recovery_action: null,
    })
  })

  test('a recorded conflict offers nothing and names its reason', () => {
    assert.deepEqual(result({ remotePks: ['5501'], conflict: 'part_missing' }), {
      recovery_action: null,
      conflict: 'part_missing',
    })
  })

  test('a change InvenTree got in the way of names what it already holds', () => {
    const held = { pk: '88', value: 'OTHER' }
    const conflict = 'manufacturer_part_present' as const
    assert.deepEqual(result({ kind: 'add_manufacturer_part', conflict, existingRecord: held }), {
      recovery_action: null,
      conflict,
      existing_record: held,
    })
    // The supplier part of it says why it was left, and that it can't be resumed.
    assert.deepEqual(result({ kind: 'add_supplier_part', dependencyConflict: true }), {
      recovery_action: null,
      dependency_conflict: true,
    })
  })

  test('a record or datasheet sent with nothing to show is looked for by hand', () => {
    const kinds = ['add_manufacturer_part', 'add_supplier_part', 'manufacturer_datasheet']
    for (const kind of kinds) {
      assert.deepEqual(result({ kind, certainty: 'unknown' }), {
        recovery_action: null,
        manual_inspection: true,
      })
    }
  })

  test('an effect sent as one record offers its check; one with no record is inspected by hand', () => {
    assert.deepEqual(result({ certainty: 'unknown', remotePks: ['5501'] }), {
      recovery_action: 'verify_effect',
    })
    assert.deepEqual(result({ certainty: 'unknown' }), {
      recovery_action: null,
      manual_inspection: true,
    })
  })
})
