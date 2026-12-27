import { assert, describe, test } from 'vitest'
import { qualificationReport } from './report.ts'

describe('report', () => {
  const started = (secrets: string[] = []) => {
    const lines: string[] = []
    return { lines, report: qualificationReport((line) => lines.push(line), secrets) }
  }

  test('every check passing is a pass, and a note decides nothing', async () => {
    const { lines, report } = started()
    await report.section('Files', async () => {
      assert.isTrue(report.check('count', 1, 1))
      report.note('version', '1.7.8')
    })
    assert.isTrue(report.finish())
    assert.include(lines.join('\n'), '1 passed, 0 failed, 0 not checked')
  })

  test('nothing checked is not a pass', () => {
    assert.isFalse(started().report.finish())
  })

  test('a failed check says what was expected and found, and is repeated at the end', async () => {
    const { lines, report } = started()
    await report.section('Files', async () => {
      assert.isFalse(report.check('count', { files: 1 }, undefined))
    })
    assert.isFalse(report.finish())
    assert.include(lines.join('\n'), 'count: expected {"files":1}, found undefined')
    assert.include(lines.at(-1), 'Files: count')
  })

  test('a check that wasn’t made keeps the run from passing', async () => {
    const { lines, report } = started()
    report.check('count', 1, 1)
    report.notChecked('crash', 'the files were sent first')
    assert.isFalse(report.finish())
    assert.include(lines.join('\n'), 'crash: the files were sent first')
  })

  test('a section that throws fails, and the next still runs', async () => {
    const { report } = started()
    await report.section('First', async () => {
      throw new Error('stopped')
    })
    await report.section('Second', async () => {
      report.check('count', 1, 1)
    })
    assert.deepEqual(
      report.findings().map(({ section, outcome, text }) => [section, outcome, text]),
      [
        ['First', 'failed', 'stopped'],
        ['Second', 'passed', '1'],
      ],
    )
  })

  test('a secret in a reply is hidden wherever it is printed', async () => {
    const { lines, report } = started(['inv-secret'])
    await report.section('Files', async () => {
      report.check('reply', '', 'was inv-secret')
      report.note('reply', 'inv-secret')
      throw new Error('inv-secret')
    })
    assert.notInclude(lines.join('\n'), 'inv-secret')
  })
})
