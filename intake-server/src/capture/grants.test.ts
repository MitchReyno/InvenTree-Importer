import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import {
  grantCapture,
  grantCaptureAgentWrites,
  grantCaptureInputLocks,
  grantCaptureRead,
} from './grants.ts'

const ROLE = 'intake_worker'
type Grant = (pool: Parameters<typeof grantCapture>[0], role: string) => Promise<void>
const GRANTS: Grant[] = [
  grantCapture,
  grantCaptureAgentWrites,
  grantCaptureInputLocks,
  grantCaptureRead,
]
const granting = () => fakePool([{ match: /^(GRANT|DO) /, reply: () => [] }])

/** What a grant gives the role on each table, as `INSERT table` or `UPDATE(column) table`. */
async function held(grant: Grant) {
  const { pool, queries } = granting()
  await grant(pool, ROLE)
  const statements = queries
    .filter(({ text }) => text.startsWith('GRANT'))
    .flatMap(({ text }) => text.replace(/--[^\n]*/g, '').match(/GRANT [^;]+/g) ?? [])
  return new Set(
    statements.flatMap((statement) => {
      const [, privileges, tables] = /^GRANT (.+?)\s+ON\s+(.+?)\s+TO /s.exec(statement) ?? []
      // The marker role is granted as a membership, not on a table.
      return (privileges?.match(/[A-Z]+(\([^)]*\))?/g) ?? []).flatMap((privilege) => {
        const [, verb, columns] = /^([A-Z]+)(?:\((.*)\))?$/.exec(privilege)!
        const each = columns ? columns.split(',').map((column) => `${verb}(${column})`) : [verb]
        return tables!.split(',').flatMap((table) => each.map((part) => `${part} ${table.trim()}`))
      })
    }),
  )
}
const writes = (privileges: Set<string>) =>
  [...privileges].filter((entry) => !entry.startsWith('SELECT')).sort()

describe('grants', () => {
  test('a reader may write nothing, and a locker may only take row locks', async () => {
    assert.deepEqual(writes(await held(grantCaptureRead)), [])
    assert.deepEqual(writes(await held(grantCaptureInputLocks)), [
      'UPDATE(id) capture_subject',
      'UPDATE(revision) capture_batch',
    ])
  })

  test('an agent cannot write what only the operator decides', async () => {
    const agent = writes(await held(grantCaptureAgentWrites))
    const reserved = [
      'capture_note',
      'capture_selection',
      'capture_issue_disposition',
      'capture_fill_confirmation',
      'capture_company_part_confirmation',
      'capture_bought_as',
      'capture_lot_retirement',
      'capture_instruction',
    ]

    assert.deepEqual(
      agent.filter((entry) => reserved.includes(entry.split(' ')[1]!)),
      [],
    )
    // Nor may it mark a row as edited by the operator, or change a batch's title.
    assert.notInclude(agent.join(), 'operator_edited')
    assert.notInclude(agent, 'UPDATE(title) capture_batch')
    assert.include(agent, 'INSERT capture_evidence_observation')
  })

  test('the API writes those, and keeps every correction it records', async () => {
    const api = writes(await held(grantCapture))

    assert.includeMembers(api, [
      'INSERT capture_note',
      'INSERT capture_selection',
      'INSERT capture_fill_confirmation',
      'INSERT capture_company_part_confirmation',
      'INSERT capture_bought_as',
      'UPDATE(operator_edited) capture_lot',
    ])
    assert.deepEqual(
      api.filter((entry) => entry.endsWith('capture_evidence_observation_correction')),
      ['INSERT capture_evidence_observation_correction'],
    )
  })

  test('no capture row a decision rests on may be deleted', async () => {
    const deletable = [...(await held(grantCapture)), ...(await held(grantCaptureAgentWrites))]
      .filter((entry) => entry.startsWith('DELETE'))
      .map((entry) => entry.split(' ')[1]!)

    assert.sameMembers(
      [...new Set(deletable)],
      [
        'capture_edit_publication',
        'capture_evidence_observation',
        'capture_lot_evidence_observation',
      ],
    )
  })

  test('only a runtime role is granted anything on a table', async () => {
    for (const grant of GRANTS) {
      const { pool, queries } = granting()

      await expect(grant(pool, 'postgres')).rejects.toThrow('invalid_runtime_role')
      assert.isFalse(queries.some(({ text }) => text.startsWith('GRANT')))
    }
  })
})
