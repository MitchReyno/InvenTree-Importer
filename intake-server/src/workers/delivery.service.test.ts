import { createHash } from 'node:crypto'
import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { deliverCommand, requireHandlerVersion } from './delivery.service.ts'

const COMMAND = '11111111-1111-4111-8111-111111111111'
const payload = Buffer.from('{"batch":"b1","revision":"2"}')
const digest = createHash('sha256').update(payload).digest()

/** The workflow DBOS holds once this command's delivery was accepted. */
const accepted = {
  applicationVersion: 'build-1',
  workflowName: 'intakeCommand',
  workflowClassName: '',
  workflowConfigName: '',
  queueName: 'intake',
  input: [{ revision: '2', batch: 'b1' }] as unknown[],
}

interface Setup {
  /** The command's retained digest; null when there is no such command. */
  commandDigest?: Buffer | null
  /** The outbox row's conflict; undefined when the row is missing. */
  outbox?: { conflict: string | null } | null
  /** How the retained workflow differs from `accepted`; null when there is none. */
  existing?: Partial<typeof accepted> | null
  enqueueError?: Error
  ackedRows?: number
}

function delivery({
  commandDigest = digest,
  outbox = { conflict: null },
  existing = {},
  enqueueError,
  ackedRows = 1,
}: Setup = {}) {
  const enqueued: unknown[][] = []
  const asked: string[] = []
  const updates: string[] = []
  const store = fakePool([
    {
      match: 'from "command"',
      // In the table's column order, as the query builder reads a whole row.
      reply: () =>
        commandDigest
          ? [
              [
                COMMAND,
                'actor',
                'target',
                'context',
                'capture',
                'build-1',
                'workflow-1',
                'intake',
                payload,
                commandDigest,
                '2026-01-01 00:00:00+00',
              ],
            ]
          : [],
    },
    { match: /^select .*from "outbox"/, reply: () => (outbox ? [[outbox.conflict]] : []) },
    {
      match: 'update "outbox"',
      reply: (values, text) => {
        updates.push(text.includes('"acked_at" = now()') ? 'acked' : String(values[0]))
        return { rows: [], rowCount: ackedRows }
      },
    },
  ])
  const scheduler = {
    async enqueue(...args: unknown[]) {
      enqueued.push(args)
      if (enqueueError) {
        throw enqueueError
      }
      return { workflowID: 'workflow-1' }
    },
    async getWorkflow(workflowID: string) {
      asked.push(workflowID)
      return existing ? { ...accepted, ...existing } : undefined
    },
  } as unknown as DBOSClient
  return { run: () => deliverCommand(store.pool, scheduler, COMMAND), enqueued, asked, updates }
}

describe('delivery.service', () => {
  test('a command is enqueued under its retained identity and build, then acknowledged', async () => {
    const { run, enqueued, asked, updates } = delivery()

    assert.strictEqual(await run(), 'acked')
    assert.deepEqual(enqueued, [
      [
        {
          workflowID: 'workflow-1',
          workflowName: 'intakeCommand',
          queueName: 'intake',
          appVersion: 'build-1',
        },
        { batch: 'b1', revision: '2' },
      ],
    ])
    assert.deepEqual(asked, ['workflow-1'])
    assert.deepEqual(updates, ['acked'])
  })

  test('a workflow already there with the same arguments is this delivery', async () => {
    const { run, updates } = delivery({ enqueueError: new Error('duplicate') })

    assert.strictEqual(await run(), 'acked')
    assert.deepEqual(updates, ['acked'])
  })

  test('a transport failure with no workflow stays unacknowledged with its own error', async () => {
    const failure = new Error('connection lost')
    const { run, updates } = delivery({ enqueueError: failure, existing: null })

    await expect(run()).rejects.toBe(failure)
    assert.deepEqual(updates, [])
  })

  test('a workflow already there under another build is a version conflict', async () => {
    const { run, updates } = delivery({
      enqueueError: new Error('duplicate'),
      existing: { applicationVersion: 'build-2', input: [] },
    })

    assert.strictEqual(await run(), 'conflict')
    assert.deepEqual(updates, ['version_conflict'])
  })

  test('a workflow with any other identity or argument is a payload conflict', async () => {
    const others: Partial<typeof accepted>[] = [
      { workflowName: 'other' },
      { workflowClassName: 'Class' },
      { workflowConfigName: 'config' },
      { queueName: 'other' },
      { input: [{ revision: '3', batch: 'b1' }] },
      { input: [] },
      // A number has no canonical form, so it can't be compared and stays a conflict.
      { input: [{ revision: 2, batch: 'b1' }] },
    ]
    for (const existing of others) {
      const { run, updates } = delivery({ existing })

      assert.strictEqual(await run(), 'conflict', JSON.stringify(existing))
      assert.deepEqual(updates, ['payload_conflict'])
    }
  })

  test('a retained conflict is final: nothing is sent again', async () => {
    const { run, enqueued, updates } = delivery({ outbox: { conflict: 'payload_conflict' } })

    assert.strictEqual(await run(), 'conflict')
    assert.deepEqual([enqueued, updates], [[], []])
  })

  test('a conflict recorded meanwhile turns the acknowledgement into a conflict', async () => {
    assert.strictEqual(await delivery({ ackedRows: 0 }).run(), 'conflict')
  })

  test('a missing command or outbox row, or a damaged payload, sends nothing', async () => {
    const refusals: [Setup, string][] = [
      [{ commandDigest: null }, 'command_missing'],
      [{ outbox: null }, 'outbox_missing'],
      [{ commandDigest: Buffer.alloc(32) }, 'retained_bytes_corrupt'],
    ]
    for (const [setup, code] of refusals) {
      const { run, enqueued } = delivery(setup)

      await expect(run()).rejects.toThrow(code)
      assert.deepEqual(enqueued, [])
    }
  })

  test('a worker runs only the build the command was authorized for', () => {
    assert.doesNotThrow(() => requireHandlerVersion('build-1', 'build-1'))
    assert.throws(() => requireHandlerVersion('build-2', 'build-1'), 'worker_version_conflict')
  })
})
