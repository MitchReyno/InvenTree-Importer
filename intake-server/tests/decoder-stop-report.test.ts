import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  ownerFailureLine,
  ownerFailureMessage,
  stopEventLine,
  stopReport,
} from '#/media/stop-report.ts'

test('a stopped decoder reports its name, message, code and stack, and nothing else', () => {
  const error = Object.assign(new Error('socket hang up'), {
    code: 'ECONNRESET',
    connection: 'postgres://app:secret@127.0.0.1/intake',
    password: 'secret',
  })
  error.stack = 'Error: socket hang up\n    at reserve'

  const line = stopEventLine('development_decoder_stopped', error)
  assert.equal(line.includes('\n'), false)
  const report = JSON.parse(line) as Record<string, unknown>
  assert.deepEqual(report, {
    event: 'development_decoder_stopped',
    name: 'Error',
    message: 'socket hang up',
    code: 'ECONNRESET',
    stack: 'Error: socket hang up\n    at reserve',
  })
  assert.equal(JSON.stringify(report).includes('secret'), false)
})

test('a non-error stop has a fixed unknown report', () => {
  assert.deepEqual(stopReport('decoder_interrupted'), { name: 'unknown', message: 'unknown' })
})

test('an owner failure keeps the sqlite errcode and drops every other field', () => {
  const error = Object.assign(new Error('database disk image is malformed'), {
    errcode: 11,
    path: 'private-owner-file',
  })
  const message = ownerFailureMessage(error)
  assert.equal(message.failed, true)
  assert.equal(message.errcode, 11)
  assert.equal('path' in message, false)

  const line = ownerFailureLine(message)
  assert.equal(typeof line, 'string')
  assert.equal(line?.includes('\n'), false)
  const report = JSON.parse(line ?? '') as Record<string, unknown>
  assert.equal(report.event, 'local_decoder_owner_failed')
  assert.equal(report.message, 'database disk image is malformed')
  assert.equal(report.errcode, 11)
  assert.equal(JSON.stringify(report).includes('private-owner-file'), false)
})

test('an owner message that is not a failure report is not logged', () => {
  assert.equal(ownerFailureLine('ready'), undefined)
  assert.equal(ownerFailureLine('failed'), undefined)
  assert.equal(ownerFailureLine({ failed: true, password: 'secret' }), undefined)
  assert.equal(ownerFailureLine(null), undefined)
})

test(
  'the development decoder prints the exception that stopped it',
  { timeout: 20_000 },
  async () => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(new URL('../src/dev/media-main.ts', import.meta.url))],
      { env: { PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let output = ''
    child.stdout.on('data', (bytes: Buffer) => {
      output += bytes.toString()
    })
    child.stderr.on('data', (bytes: Buffer) => {
      output += bytes.toString()
    })
    const timer = setTimeout(() => child.kill('SIGTERM'), 15_000)
    try {
      const [code] = await once(child, 'close')
      assert.equal(code, 1)
      const report = output
        .split('\n')
        .map((line) => {
          try {
            return JSON.parse(line) as Record<string, unknown>
          } catch {
            return undefined
          }
        })
        .find((line) => line?.event === 'development_decoder_stopped')
      assert.equal(typeof report?.name, 'string')
      assert.equal(typeof report?.message, 'string')
      assert.match(output, /Development decoder stopped; inspect retained commands\./)
    } finally {
      clearTimeout(timer)
    }
  },
)

test(
  'the local decoder owner sends its exception on the message channel',
  { timeout: 20_000 },
  async () => {
    const child = fork(
      fileURLToPath(new URL('../src/media/local-dispatcher-main.ts', import.meta.url)),
      [],
      {
        execArgv: ['--import', 'tsx'],
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: { PATH: process.env.PATH },
      },
    )
    let stderr = ''
    child.stderr?.on('data', (bytes: Buffer) => {
      stderr += bytes.toString()
    })
    const timer = setTimeout(() => child.kill('SIGTERM'), 15_000)
    try {
      const [message] = await once(child, 'message')
      const line = ownerFailureLine(message)
      const report = JSON.parse(line ?? '') as Record<string, unknown>
      assert.equal(report.event, 'local_decoder_owner_failed')
      assert.equal(report.message, 'local_owner_configuration_required')
      assert.equal(stderr.includes('local_owner_configuration_required'), false)
    } finally {
      clearTimeout(timer)
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
      }
    }
  },
)

test('a failure report is clipped to its field bounds', () => {
  const line = ownerFailureLine({
    failed: true,
    name: 'n'.repeat(200),
    message: 'm'.repeat(800),
    code: 'c'.repeat(200),
    stack: 's'.repeat(5_000),
    errcode: 1.5,
  })
  const report = JSON.parse(line ?? '') as Record<string, unknown>
  assert.equal(report.name, 'n'.repeat(80))
  assert.equal(report.message, 'm'.repeat(500))
  assert.equal(report.code, 'c'.repeat(80))
  assert.equal(report.stack, 's'.repeat(4_000))
  assert.equal('errcode' in report, false)
})
