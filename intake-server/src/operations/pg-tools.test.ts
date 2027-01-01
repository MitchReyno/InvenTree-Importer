import { assert, describe, expect, test } from 'vitest'
import { dumpArguments, nativePgTools } from './pg-tools.ts'

describe('pg-tools', () => {
  test('a dump is of one snapshot, and leaves raw agent output and ownership behind', () => {
    const given = dumpArguments('00000003-0000001B-1')

    assert.includeMembers(given, [
      '--format=custom',
      '--snapshot=00000003-0000001B-1',
      '--no-owner',
      '--no-acl',
      '--exclude-table-data=public.agent_session_raw_output',
      '--exclude-table-data=public.access_login',
      '--exclude-table-data=public.access_session',
    ])
  })

  test('neither tool is started for anything but a local intake database', async () => {
    for (const url of [
      'postgresql://op:secret@db.example/intake_dev',
      'postgresql://op:secret@127.0.0.1/postgres',
      'postgresql://op@127.0.0.1/intake_dev',
      'postgresql://op:secret@127.0.0.1/intake_dev?host=elsewhere',
    ]) {
      const refused = 'explicit_local_operational_database_required'

      await expect(nativePgTools.dump(url, 'snapshot', '/nowhere/dump'), url).rejects.toThrow(
        refused,
      )
      // A restore reads the database's name first, so it refuses at once rather than later.
      await expect(async () => nativePgTools.restore(url, '/nowhere/dump'), url).rejects.toThrow(
        refused,
      )
    }
  })
})
