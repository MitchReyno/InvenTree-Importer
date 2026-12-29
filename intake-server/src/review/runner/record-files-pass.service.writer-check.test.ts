import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, onTestFinished, test } from 'vitest'
import type { Designation } from '#/execution/designation.service.ts'
import { requestFiles, stopFiles } from '#/execution/record-files/record-file-requests.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import {
  ends,
  latestDispatch,
  recordFilesRound,
  sendRoundFiles,
} from '#test/support/record-files-round.ts'
import { manualRunSnapshot } from '#/review/runs.service.ts'

useSystemClock()

describe('record-files-pass.service', () => {
  describe('a writer check that can’t pass for now', () => {
    const failing = (error: Error) => async () => {
      throw error
    }

    for (const reason of [
      'server_version_unsupported',
      'server_version_unreadable',
      'writer_identity_changed',
      'writer_identity_unreadable',
    ] as const) {
      test(`leaves the files queued and says ${reason} once, until it passes`, async () => {
        const round = await recordFilesRound()
        const read = async () =>
          (await manualRunSnapshot(round.client, round.config, RUN.runId)).record_files!
        const checkWriter = failing(new Error(reason))
        assert.notProperty(await read(), 'waiting_on')

        await expect(sendRoundFiles(round, { checkWriter })).rejects.toThrow(reason)
        assert.deepInclude(await read(), { state: 'queued', waiting_on: reason, can_stop: true })
        assert.lengthOf(round.started, 0)

        const events = round.events().length
        await expect(sendRoundFiles(round, { checkWriter })).rejects.toThrow(reason)
        assert.lengthOf(round.events(), events, 'the same reason moves nothing')

        await sendRoundFiles(round)
        assert.deepInclude(await read(), { state: 'ended', ended: 'done' })
        assert.notProperty(await read(), 'waiting_on')
      })
    }

    test('is the one made before a dispatch: a server upgraded too far gets no file', async () => {
      const asked: string[] = []
      let running = { version: '1.8.0', apiVersion: 580 }
      const server = createServer(({ url }, response) => {
        asked.push(url!)
        const root = { server: 'InvenTree', ...running }
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify(url === '/api/' ? root : { pk: 7, username: 'writer' }))
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      onTestFinished(() => void server.close())
      const designation: Designation = {
        deploymentId: testId('b', 2),
        targetId: testId('b', 3),
        contextId: testId('b', 4),
        origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        capability: 'inventree-effects/2',
        kind: 'local',
        label: 'Bench',
        writerUsername: 'writer',
        writerUserId: '7',
        apiVersion: 570,
      }
      const round = await recordFilesRound({
        routes: [
          {
            match: /from "deployment_designation" inner join/,
            reply: () => [Object.values(designation)],
          },
        ],
      })
      const config = {
        ...round.pass.config,
        profile: {
          ...round.pass.config.profile,
          kind: 'designated-inventree' as const,
          origin: designation.origin,
        },
      }
      const designated = { config, checkWriter: undefined }

      await expect(sendRoundFiles(round, designated)).rejects.toThrow('server_version_unsupported')
      assert.deepEqual(asked, ['/api/'])
      assert.lengthOf(round.started, 0)

      running = { version: '1.7.8', apiVersion: 570 }
      await sendRoundFiles(round, designated)
      assert.deepEqual(ends(round), ['done'])
    })

    test('because the database is lost records nothing', async () => {
      const round = await recordFilesRound()
      const checkWriter = failing(Object.assign(new Error('lost'), { code: 'ECONNREFUSED' }))

      await expect(sendRoundFiles(round, { checkWriter })).rejects.toThrow('lost')

      assert.lengthOf(round.requests(), 0)
    })

    test('is forgotten when the operator stops the files', async () => {
      const round = await recordFilesRound()
      const checkWriter = failing(new Error('server_version_unsupported'))
      await expect(sendRoundFiles(round, { checkWriter })).rejects.toThrow()
      await stopFiles(round.client, RUN.runId, latestDispatch(round))

      await sendRoundFiles(round, { checkWriter })

      assert.deepInclude(round.requests()[0], { end_code: 'stopped', wait_code: null })
    })
  })

  test('a stop is taken up while InvenTree is down', async () => {
    const round = await recordFilesRound()
    await requestFiles(round.client, RUN.runId, RUN.actorId, 1n)
    await stopFiles(round.client, RUN.runId, latestDispatch(round))

    await sendRoundFiles(round, {
      checkWriter: async () => {
        throw new Error('writer_identity_unreadable')
      },
    })

    assert.deepEqual(ends(round), ['stopped'])
  })
})
