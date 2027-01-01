import { testId } from '@invimport/contracts/testing'
import { DecodeError } from '@invimport/contracts/json'
import { testCleanup } from '@invimport/test-kit'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { InvalidAgentPage } from '#/agents/agent-page.service.ts'
import { captureRead } from '#/capture/read.ts'
import { CaptureError, CompanyAmbiguousError, FieldQuestionChangedError } from '#/capture/model.ts'
import { CommandPayloadConflict } from '#/db/authority.ts'
import { StoredDataRefusal } from '#/errors/stored-data-fault.ts'
import type { ErrorRecord } from '#/events/error-record.ts'
import { ProcessingError } from '#/processing/model.ts'
import { registrations } from '#test/support/all-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { loggedServer } from '#test/support/web-logging.ts'

useSystemClock()

const BATCH = testId('b', 1)

const REFUSALS = {
  capture: new CaptureError(409, 'revision_conflict'),
  captureFields: new CaptureError(409, 'stock_field_changed', ['quantity']),
  questions: new FieldQuestionChangedError([]),
  companies: new CompanyAmbiguousError([
    { pk: '1', name: 'Acme' },
    { pk: '2', name: 'Acme' },
  ]),
  unavailable: new CaptureError(503, 'target_unavailable'),
  processing: new ProcessingError('stale_attempt'),
  processingStep: new ProcessingError('invalid_answer', 422, 'step'),
  agentPage: new InvalidAgentPage([]),
  reusedKey: new CommandPayloadConflict(),
}

type Wording = { message: string; recovery: string }

/** One route of each module that has an error handler, and how that module words a refusal. */
const ROUTES: Record<string, { url: string; command?: true; answers: (code: string) => Wording }> =
  {
    agents: {
      url: '/api/v1/agent-settings',
      answers: (code) => ({
        message: 'Agent request could not be accepted.',
        recovery: code === 'revision_conflict' ? 'refresh' : 'none',
      }),
    },
    attention: {
      url: `/api/v1/batches/${BATCH}/attention`,
      answers: () => ({ message: 'Batch attention is unavailable.', recovery: 'none' }),
    },
    capture: {
      url: `/api/v1/batches/${BATCH}`,
      answers: (code) =>
        code === 'revision_conflict'
          ? {
              message: 'Another client saved first. Your unsaved input has not been applied.',
              recovery: 'refresh',
            }
          : { message: 'Capture request could not be accepted.', recovery: 'none' },
    },
    header: {
      url: '/api/v1/connection-status',
      answers: () => ({ message: 'Header observation is unavailable.', recovery: 'none' }),
    },
    inventoryCredential: {
      url: '/api/v1/inventory-credential',
      command: true,
      answers: () => ({ message: 'The read token could not be changed.', recovery: 'none' }),
    },
    media: {
      url: `/api/v1/batches/${BATCH}/media`,
      answers: (code) => ({
        message: 'The evidence request could not be accepted.',
        recovery: code === 'revision_conflict' ? 'refresh' : 'none',
      }),
    },
    operatorReview: {
      url: `/api/v1/batches/${BATCH}/operator-review`,
      answers: (code) => {
        if (code === 'payload_conflict') {
          return {
            message: 'This request key was already used for a different command.',
            recovery: 'none',
          }
        }
        return code === 'revision_conflict'
          ? {
              message: 'Another client saved first. Your unsaved input has not been applied.',
              recovery: 'refresh',
            }
          : {
              message:
                'This review command could not be accepted; inspect the current review state.',
              recovery: 'review',
            }
      },
    },
    processing: {
      url: '/api/v1/processing-activity',
      answers: (code) => ({
        message: 'Processing request could not be accepted.',
        recovery: ['revision_conflict', 'stale_attempt'].includes(code) ? 'refresh' : 'none',
      }),
    },
    records: {
      url: `/api/v1/batches/${BATCH}/records`,
      answers: () => ({ message: 'Batch records are unavailable.', recovery: 'none' }),
    },
    review: {
      url: '/api/v1/activity',
      answers: (code) =>
        code === 'revision_conflict'
          ? {
              message: 'Saved state changed. Refresh before submitting this command.',
              recovery: 'refresh',
            }
          : {
              message:
                'This manual command could not be accepted; inspect current review or original-run results.',
              recovery: 'review',
            },
    },
  }

/** What each refusal adds to its body. */
const DETAILS: Partial<Record<keyof typeof REFUSALS, object>> = {
  captureFields: { fields: ['quantity'] },
  questions: { questions: [] },
  companies: {
    companies: [
      { pk: '1', name: 'Acme' },
      { pk: '2', name: 'Acme' },
    ],
  },
  processingStep: { step_id: 'step' },
  agentPage: { problems: [] },
}

const STATUS: Partial<Record<keyof typeof REFUSALS, number>> = {
  unavailable: 503,
  processingStep: 422,
  agentPage: 422,
}

/** The assembled app, where whatever a request asks for first fails with `failure`. */
function failingServer(failure: Error) {
  const refuse = () => {
    throw failure
  }
  const { pool } = fakePool([{ match: /^/, reply: refuse }])
  return loggedServer((app, _log, config) => {
    for (const register of Object.values(registrations(app, { config, pool, read: refuse }))) {
      register()
    }
  })
}

type FailingServer = Awaited<ReturnType<typeof failingServer>>

const send = (server: FailingServer, { url, command }: { url: string; command?: true }) => {
  const { 'content-type': _type, ...headers } = server.commandHeaders
  return server.send(command ? { path: url, method: 'DELETE', headers } : { path: url })
}

const failures = (server: FailingServer) =>
  server.log.records.filter((record) => record.event === 'request_failed')

const innermost = (error: ErrorRecord): ErrorRecord =>
  error.cause ? innermost(error.cause) : error

describe('refusals', () => {
  for (const [name, refusal] of Object.entries(REFUSALS)) {
    test(`${name} is answered with its own status, code and details on every module route`, async (t) => {
      const server = await failingServer(refusal)
      testCleanup(t).after(() => server.app.close())
      const kind = name as keyof typeof REFUSALS
      const answered: Record<string, unknown> = {}
      const expected: Record<string, unknown> = {}
      for (const [module, route] of Object.entries(ROUTES)) {
        const response = await send(server, route)
        const { correlation_id, ...body } = response.json()
        assert.isString(correlation_id)
        answered[module] = { status: response.status, ...body }
        expected[module] = {
          status: STATUS[kind] ?? 409,
          code: refusal.code,
          ...route.answers(refusal.code),
          ...DETAILS[kind],
        }
      }
      assert.deepEqual(answered, expected)
      assert.deepEqual(failures(server), [])
    })
  }

  const fault = new CaptureError(409, 'retained_preparation_corrupt', undefined, { damaged: true })
  const CAUSED = {
    'a command refused for damaged stored data': new StoredDataRefusal(fault),
    'a credential command that met it': new ProcessingError(
      'credential_unavailable',
      503,
      undefined,
      { cause: new StoredDataRefusal(fault) },
    ),
  }
  for (const [name, refusal] of Object.entries(CAUSED)) {
    test(`${name} keeps its own answer, and its fault is logged`, async (t) => {
      const server = await failingServer(refusal)
      testCleanup(t).after(() => server.app.close())
      for (const [module, route] of Object.entries(ROUTES)) {
        const response = await send(server, route)
        const { code, correlation_id } = response.json()
        assert.deepEqual([response.status, code], [refusal.statusCode, refusal.code], module)
        const record = failures(server).at(-1)!
        assert.strictEqual(record.request_id, correlation_id, module)
        assert.strictEqual(innermost(record.error as ErrorRecord).code, fault.code, module)
      }
      assert.lengthOf(failures(server), Object.keys(ROUTES).length)
    })
  }

  test('an InvenTree answer that can’t be read is a refusal, not damaged stored data', async (t) => {
    const read = captureRead(async () => new Response('<html>Sign in</html>'))
    const refusal = await read({ model: 'part', pk: '1' }).then(
      () => assert.fail('expected a refusal'),
      (error: unknown) => error as Error,
    )
    const server = await failingServer(refusal)
    testCleanup(t).after(() => server.app.close())

    const response = await send(server, ROUTES.capture)

    assert.deepEqual([response.status, response.json().code], [503, 'inventory_read_unavailable'])
    assert.deepEqual(failures(server), [])
  })

  const FAILURES = {
    'a failure': new Error('disk'),
    'damaged stored data with a refusal’s status': new ProcessingError(
      'retained_question_binding_invalid',
      409,
      undefined,
      { damaged: true },
    ),
    'stored bytes that fail their check': new DecodeError('retained_bytes_corrupt'),
  }
  for (const [name, failure] of Object.entries(FAILURES)) {
    test(`${name} is a logged server error on every module route`, async (t) => {
      const server = await failingServer(failure)
      testCleanup(t).after(() => server.app.close())
      for (const [module, route] of Object.entries(ROUTES)) {
        const response = await send(server, route)
        assert.strictEqual(response.status, 500, module)
        assert.strictEqual(response.json().code, 'internal_error', module)
      }
      assert.lengthOf(failures(server), Object.keys(ROUTES).length)
    })
  }
})
