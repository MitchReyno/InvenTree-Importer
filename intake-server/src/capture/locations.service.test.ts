import type { CaptureAssignedLocationChangeDto } from '@invimport/contracts'
import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { mediaGroupHistory } from '#/media/schema.ts'
import { driverRow, keepInserted } from '#test/support/driver-rows.ts'
import { applyGroupLocation, readGroupLocations } from './locations.service.ts'
import { captureGroupLocations } from './schema.ts'

const batch = { id: 'batch', actor_id: 'actor', target_id: 'target', target_context_id: 'context' }

const at = (pk: string) =>
  ({
    mode: 'set',
    value: { model: 'location', pk, observation_id: `seen-${pk}`, target_context_id: 'context' },
  }) as CaptureAssignedLocationChangeDto

/** Groups `kept` and `retired`, the assignments given, and the locations observed. */
function store(assigned: [string, string, unknown][] = [], observed: string[] = ['5']) {
  const written: Record<string, unknown>[] = []
  const fake = fakePool([
    {
      match: 'from "media_group_history"',
      reply: () => [
        driverRow(mediaGroupHistory, {
          id: 'h',
          batchId: 'batch',
          groupId: 'retired',
          revision: '2',
          label: 'Old',
          retired: true,
          actorId: 'actor',
          createdAt: '2026-01-01 00:00:00+00',
        }),
      ],
    },
    {
      match: 'from "media_group"',
      reply: () => [
        ['kept', 'Tray'],
        ['retired', 'Old'],
      ],
    },
    { match: 'from "capture_group_location"', reply: () => assigned },
    {
      match: 'from "capture_observation"',
      reply: (values) => observed.filter((pk) => values.includes(pk)).map((pk) => [`seen-${pk}`]),
    },
    {
      match: 'insert into "capture_group_location"',
      reply: keepInserted(captureGroupLocations, written),
    },
  ])
  return { ...fake, client: fake.pool as unknown as PoolClient, written }
}

describe('locations.service', () => {
  test('only set assignments of groups still active are read', async () => {
    const { client } = store([
      ['kept', '9007199254740993', at('5')],
      ['retired', '2', at('5')],
      ['unknown', '3', at('5')],
    ])

    assert.deepEqual(await readGroupLocations(client, 'batch'), [
      { group_id: 'kept', version: '9007199254740993', location: at('5') },
    ])
    const cleared = store([['kept', '4', { mode: 'unset' }]])
    assert.deepEqual(await readGroupLocations(cleared.client, 'batch'), [])
  })

  test('a location observed here is retained with its observation, and a clear with none', async () => {
    const { client, written } = store()
    await applyGroupLocation(client, batch, 'kept', at('5'), '3')
    await applyGroupLocation(client, batch, 'kept', { mode: 'unset' }, '4')

    assert.deepEqual(
      written.map((row) => [row.groupId, String(row.version), row.value, row.observationId]),
      [
        ['kept', '3', at('5'), 'seen-5'],
        ['kept', '4', { mode: 'unset' }, null],
      ],
    )
  })

  test('a retired or unknown group is not found', async () => {
    for (const group of ['retired', 'missing']) {
      const { client, written } = store()

      await expect(applyGroupLocation(client, batch, group, at('5'), '3')).rejects.toMatchObject({
        code: 'group_not_found',
        statusCode: 404,
      })
      assert.deepEqual(written, [])
    }
  })

  test('a reference never observed, from another context or of another model is invalid', async () => {
    const reference = at('5')
    assert(reference.mode === 'set')
    for (const location of [
      at('6'),
      { ...reference, value: { ...reference.value, target_context_id: 'older' } },
      { ...reference, value: { ...reference.value, model: 'company' } },
    ] as CaptureAssignedLocationChangeDto[]) {
      const { client, written } = store()

      await expect(applyGroupLocation(client, batch, 'kept', location, '3')).rejects.toMatchObject({
        code: 'invalid_reference',
      })
      assert.deepEqual(written, [])
    }
  })
})
