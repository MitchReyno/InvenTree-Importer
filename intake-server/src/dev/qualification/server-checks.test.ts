import { assert, describe, expect, test } from 'vitest'
import { RECORD_FILE_MODELS } from '#/execution/record-files/model.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { qualificationInventree, type Differences } from '#test/support/qualification-inventree.ts'
import { basic, inventreeUser, token } from './inventree-user.ts'
import { qualificationReport } from './report.ts'
import {
  checkDeleted,
  checkFiles,
  checkHiddenRecords,
  checkTakenName,
  makeRecords,
  type MadeRecords,
} from './server-checks.ts'

useSystemClock()

describe('server-checks', () => {
  async function checked(differences?: Differences) {
    const server = qualificationInventree(differences)
    const user = (authorization: string) => inventreeUser(authorization, server.send)
    const accounts = {
      writer: user(token('writer')),
      reader: user(token('reader')),
      admin: user(basic('admin', 'secret')),
      signIn: user,
    }
    const lines: string[] = []
    const report = qualificationReport((line) => lines.push(line))
    const made = await makeRecords(accounts, { stamp: 'abc', category: '1', location: '2' })
    await checkFiles(report, accounts, made, 'abc')
    await checkTakenName(report, accounts, made)
    await checkHiddenRecords(report, accounts, made, { stamp: 'abc', password: 'long' })
    await checkDeleted(report, accounts, made)
    const wrong = report.findings().filter(({ outcome }) => outcome !== 'passed')
    return { server, report, lines, wrong: wrong.map(({ name, outcome }) => [outcome, name]) }
  }

  test('a server that does all provenance files rely on passes every check', async () => {
    const { report, server, wrong } = await checked()
    assert.deepEqual(wrong, [])
    const names = report.findings().map(({ name }) => name)
    for (const model of RECORD_FILE_MODELS) {
      assert.isTrue(names.includes(`the files on a ${model} are in its list, newest first`))
      assert.isTrue(
        names.includes(
          `without it, a ${model}'s files list empty with a 200 and its read is a 403`,
        ),
      )
    }
    // The account and its group are gone again.
    assert.deepEqual([server.table('user'), server.table('user/group')], [[], []])
  })

  test('the second file’s path is as long as one on a record with a seven-digit ID', async () => {
    const { server } = await checked()
    const [path] = [...server.files.keys()].filter((each) => each.includes('_a1B2c3D'))
    assert.strictEqual(
      path!.length,
      '/media/attachments/manufacturerpart/1234567/provenance-01234567-0123456789ab_a1B2c3D.json'
        .length,
    )
  })

  test('a list that is oldest first is a failure', async () => {
    const { wrong } = await checked({ oldestFirst: true })
    assert.strictEqual(wrong.length, RECORD_FILE_MODELS.length)
    assert.isTrue(wrong.every(([, name]) => name!.endsWith('newest first')))
  })

  test('each removal is tried though another fails, and says what may be left', async () => {
    const { lines, server } = await checked({ throwsOn: 'DELETE /api/user/' })
    assert.deepEqual([server.table('user').length, server.table('user/group').length], [1, 0])
    const left = lines.filter((line) => line.includes('may be left'))
    assert.strictEqual(left.length, 1)
    assert.include(left[0], 'qualification-abc may be left at /api/user/')
    assert.include(left[0], 'socket hang up')
  })

  test('an account or group whose creation had no answer is said to be there', async () => {
    for (const path of ['/api/user/', '/api/user/group/']) {
      const lines: string[] = []
      const server = qualificationInventree({ throwsOn: `POST ${path}` })
      const user = (authorization: string) => inventreeUser(authorization, server.send)
      const accounts = { writer: user('w'), reader: user('r'), admin: user('a'), signIn: user }
      const report = qualificationReport((line) => lines.push(line))
      const checking = checkHiddenRecords(report, accounts, {} as MadeRecords, {
        stamp: 'abc',
        password: 'long',
      })
      await expect(checking).rejects.toThrow('socket hang up')
      assert.lengthOf(server.table('user/group'), 0)
      assert.strictEqual(lines.length, 1)
      assert.include(lines[0], `qualification-abc may be left at ${path},`)
    }
  })

  test('a hidden record whose files are refused rather than empty is a failure', async () => {
    const { wrong } = await checked({ hiddenList: 403 })
    assert.strictEqual(wrong.length, RECORD_FILE_MODELS.length)
    assert.isTrue(wrong.every(([outcome]) => outcome === 'failed'))
  })

  test('a download with other bytes is a failure', async () => {
    const { wrong } = await checked({ downloads: Buffer.from('other') })
    // Both accounts for each model, and both files under one name.
    assert.strictEqual(wrong.length, 2 * RECORD_FILE_MODELS.length + 2)
  })

  test('a deleted record whose 404 says something else is a failure', async () => {
    const { wrong } = await checked({ gone: 'Not found.' })
    assert.deepEqual(wrong, [
      ['failed', 'a deleted supplierpart is read as deleted'],
      ['failed', 'a deleted manufacturerpart is read as deleted'],
    ])
  })

  test('a deletion that is refused leaves the check not made', async () => {
    const { wrong } = await checked({ deletion: 403 })
    assert.deepEqual(wrong, [['not_checked', 'a deleted supplierpart']])
  })
})
