import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { onCall, recordFilesRun } from '#test/support/record-files-run.ts'
import { latestFiles, runFiles } from './record-files.service.ts'

useSystemClock()

describe('record-files.service', () => {
  test('a run with no files is read without looking for their requests', async () => {
    const { client, runId, queries } = await recordFilesRun({ makes: 'stock' })
    queries.length = 0

    assert.deepEqual(await runFiles(client, runId), [])
    assert.lengthOf(queries, 1)
  })

  test('each file has its own requests’ state, and only a record’s last file is sent', async () => {
    const run = await recordFilesRun({ makes: 'stock' })
    await run.apply()
    run.faults.instead = onCall('sendRecordFile', { status: 400, body: {} }, 2)
    await run.send()

    const files = await run.files()
    assert.deepEqual(
      files.map(({ state }) => state.reason),
      [null, 'refused'],
    )
    const later = { ...files[0]!, id: 'later' }
    assert.deepEqual(
      latestFiles([...files, later]).map(({ id }) => id),
      ['later', files[1]!.id],
    )
  })
})
