import { assert, describe, test } from 'vitest'
import type { AnswerFacts } from '#/execution/effects/create-answers.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { answerFacts, supportedState } from '#test/support/effects-run-plan.ts'
import { supportedEffectResultState } from './supported-effect-result.ts'

useSystemClock()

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
    assert.deepEqual(result({ ...confirmed, movedToPart: '201' }), {
      recovery_action: 'verify_effect',
      parent_deleted: true,
      moved_to_part: '201',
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
    assert.deepEqual(result({ kind: 'add_supplier_part', ruledOutBy: 'not_made' }), {
      recovery_action: null,
      not_sent_because: 'not_made',
    })
  })

  test('an effect sent as one record offers its check', () => {
    assert.deepEqual(result({ certainty: 'unknown', remotePks: ['5501'] }), {
      recovery_action: 'verify_effect',
    })
  })

  describe('answers', () => {
    const SENT = new Date('2020-01-01T00:00:00Z')

    function lost(fields: Partial<SupportedState> = {}, facts: Partial<AnswerFacts> = {}) {
      return {
        certainty: 'unknown' as const,
        answerFacts: answerFacts({ sentAt: SENT, ...facts }),
        ...fields,
      }
    }

    test('a lost create says when “nothing was made” is accepted, and names nothing meanwhile', () => {
      const { effect_answers: answers, recovery_action } = result(lost())

      assert.isNull(recovery_action)
      assert.deepEqual(answers, {
        lost: {
          not_made_from: '2020-01-01T00:05:00.000Z',
          not_made_ready: true,
          matching_stock: [],
          stock_unread: false,
        },
        check: null,
      })
    })

    test('no answer is offered while the run may still be sending', () => {
      const running = result(lost(), { inactive: false, recoveryRequired: true })

      assert.deepEqual(running, { recovery_action: null })
    })

    test('a stock item that contradicts the answer is shown as InvenTree gave it', () => {
      const item = {
        pk: '9',
        quantity: '5',
        location: null,
        batch: 'A1',
        created: '2026-09-01 10:00',
      }
      const { effect_answers: answers } = result(
        lost({ kind: 'create_stock' }, { matchingStock: [item] }),
      )

      assert.deepEqual(answers?.lost?.matching_stock, [
        {
          pk: '9',
          quantity: '5',
          location_pk: null,
          batch: 'A1',
          inventree_created: '2026-09-01 10:00',
        },
      ])
    })

    test('a known record that differs can be kept or checked again', () => {
      const check = {
        intentId: 'read',
        remotePk: '42',
        found: 'differs' as const,
        fields: ['data'],
      }
      const own = result(lost({ remotePks: ['42'] }, { check }))

      assert.strictEqual(own.recovery_action, 'verify_effect')
      assert.isNull(own.effect_answers!.lost)
      assert.deepEqual(own.effect_answers!.check, {
        remote_pk: '42',
        found: 'differs',
        fields: ['data'],
        keepable: true,
      })
    })

    test('an answered effect says when, and a later refusal offers nothing', () => {
      const conflictAt = new Date('2026-09-02T00:00:00Z')

      assert.deepEqual(result({ conflict: 'create_not_made', conflictAt }), {
        recovery_action: null,
        conflict: 'create_not_made',
        effect_answered_at: '2026-09-02T00:00:00.000Z',
      })
      assert.deepEqual(result({ conflict: 'part_missing', conflictAt }), {
        recovery_action: null,
        conflict: 'part_missing',
      })
      assert.deepEqual(result({ rejected: true }), { recovery_action: null })
    })

    test('a step ruled out by an answer says why and offers nothing, whatever the run does', () => {
      for (const inactive of [true, false]) {
        assert.deepEqual(
          result({ ruledOutBy: 'not_made' }, { inactive, recoveryRequired: false }),
          {
            recovery_action: null,
            not_sent_because: 'not_made',
          },
        )
      }
    })
  })
})
