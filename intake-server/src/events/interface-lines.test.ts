import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { afterEach, assert, beforeEach, describe, test, vi } from 'vitest'
import { LogRedactor } from '#/redaction/log-redaction.ts'
import { writeMarker, writeResult, writeTurnClaimed } from './interface-lines.ts'

describe('interface-lines', () => {
  let written: { fd: number; text: string }[]

  // Standard output and error belong to the test runner, so writes to them are recorded instead.
  beforeEach(() => {
    written = []
    vi.spyOn(fs, 'writeSync').mockImplementation(((fd: number, bytes: Buffer, from: number) => {
      const rest = bytes.subarray(from)
      written.push({ fd, text: rest.toString('utf8') })
      return rest.length
    }) as typeof fs.writeSync)
    syncBuiltinESMExports()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    syncBuiltinESMExports()
  })

  test('a marker goes to its own stream exactly as given, as one line', () => {
    writeMarker('stdout', 'READY')
    writeMarker('stderr', 'stopped sk-ant-abcdefghijklmnop')

    assert.deepEqual(written, [
      { fd: 1, text: 'READY\n' },
      { fd: 2, text: 'stopped sk-ant-abcdefghijklmnop\n' },
    ])
  })

  test('the claimed marker is the text the relay matches, on standard error', () => {
    writeTurnClaimed()

    assert.deepEqual(written, [{ fd: 2, text: 'bench-turn-claimed\n' }])
  })

  test('a result keeps its key order and redacts every string but its event', () => {
    const redactor = new LogRedactor([{ value: 'planted-secret', kind: 'secret' }])
    writeResult(
      'stdout',
      {
        z: 1,
        event: 'planted-secret',
        path: '/tmp/planted-secret',
        nested: { list: ['planted-secret', 2, null, false], event: 'planted-secret' },
      },
      redactor,
    )

    assert.deepEqual(written, [
      {
        fd: 1,
        text: '{"z":1,"event":"planted-secret","path":"/tmp/[redacted: secret]","nested":{"list":["[redacted: secret]",2,null,false],"event":"[redacted: secret]"}}\n',
      },
    ])
  })
})
