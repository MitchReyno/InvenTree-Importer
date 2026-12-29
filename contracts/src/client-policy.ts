import type { AgentPageProblem } from './agent-settings-page.ts'
import type { Middleware } from 'openapi-fetch'
import { clientOperations } from '../generated/operations.ts'
import { schemas, validate } from './index.ts'
import { CLIENT_LEVEL, CLIENT_LEVEL_HEADER, READ_LEVEL, READ_LEVEL_HEADER } from './client-level.ts'

type SchemaName = keyof typeof schemas

export interface ClientOperation {
  timeoutMs: number
  errorMode: 'typed' | 'setup'
  requestSchema?: SchemaName
  requestMediaType?: 'application/octet-stream'
  responseSchema: SchemaName
}

export class IntakeRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    /** The question step an `invalid_answer` refusal names, when it names one. */
    public readonly stepId?: string,
    /** The stock fields a `stock_field_changed` refusal names. */
    public readonly fields?: readonly string[],
    public readonly problems?: readonly AgentPageProblem[],
    /** The companies a `manufacturer_ambiguous` refusal names. */
    public readonly companies?: readonly { pk: string; name: string }[],
  ) {
    super(code)
  }
}

function operationFor(method: string, path: string): ClientOperation {
  const operation = clientOperations.get(`${method} ${path}`)
  if (!operation) {
    throw new Error('unregistered_client_operation')
  }

  return operation
}

/**
 * A signal that aborts when either input does, with that input's reason. Browsers in the build
 * target that predate `AbortSignal.any` get the same behaviour, so no request fails for lack of it.
 */
function eitherSignal(first: AbortSignal, second: AbortSignal): AbortSignal {
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([first, second])
  }
  const controller = new AbortController()

  const follow = (signal: AbortSignal) => {
    if (signal.aborted) {
      controller.abort(signal.reason)
      return
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true })
  }

  follow(first)
  follow(second)
  return controller.signal
}

/** Runtime validation remains explicit; generated TypeScript cannot validate wire data. */
export function contractMiddleware(csrfToken?: string): Middleware {
  return {
    async onRequest({ request, schemaPath }) {
      const operation = operationFor(request.method, schemaPath)
      // The operation deadline bounds the request; a caller's own signal can still end it sooner.
      const boundedRequest = new Request(request, {
        signal: eitherSignal(request.signal, AbortSignal.timeout(operation.timeoutMs)),
      })
      boundedRequest.headers.set(CLIENT_LEVEL_HEADER, String(CLIENT_LEVEL))
      boundedRequest.headers.set(READ_LEVEL_HEADER, String(READ_LEVEL))
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        boundedRequest.headers.set('x-intake-csrf', csrfToken ?? '')
      }
      if (
        operation.requestMediaType &&
        boundedRequest.headers.get('content-type') !== operation.requestMediaType
      ) {
        throw new Error('invalid_contract')
      }
      if (operation.requestSchema) {
        validate(operation.requestSchema, await boundedRequest.clone().json())
      }

      return boundedRequest
    },

    async onResponse({ request, response, schemaPath }) {
      const operation = operationFor(request.method, schemaPath)
      if (!response.ok && operation.errorMode === 'setup') {
        throw new Error('intake_request_failed')
      }

      const value: unknown = await response.clone().json()
      if (!response.ok) {
        validate('ErrorDto', value)
        // Preserve a narrow checked field without claiming a generic decoded type.
        if (
          typeof value !== 'object' ||
          value === null ||
          !('code' in value) ||
          typeof value.code !== 'string'
        ) {
          throw new Error('invalid_contract')
        }

        const stepId =
          'step_id' in value && typeof value.step_id === 'string' ? value.step_id : undefined
        // ErrorDto validation above has checked `fields` is a list of field names.
        const fields = 'fields' in value ? (value.fields as string[]) : undefined
        const problems = 'problems' in value ? (value.problems as AgentPageProblem[]) : undefined
        const companies =
          'companies' in value ? (value.companies as { pk: string; name: string }[]) : undefined
        throw new IntakeRequestError(
          response.status,
          value.code,
          stepId,
          fields,
          problems,
          companies,
        )
      }

      validate(operation.responseSchema, value)
    },
  }
}

async function compatibleBody(request: Request) {
  if (!request.body) {
    return undefined
  }
  const mediaType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (mediaType === 'application/json') {
    return request.text()
  }

  return request.arrayBuffer()
}

/** Keep the public URL/RequestInit injection seam used by existing consumers and tests. */
export function compatibleTransport(transport: typeof fetch): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init)
    return transport(new URL(request.url), {
      method: request.method,
      headers: Object.fromEntries(request.headers),
      redirect: request.redirect,
      signal: request.signal,
      body: await compatibleBody(request),
    })
  }
}

export async function successfulData<T>(operation: Promise<{ data?: T }>): Promise<T> {
  const { data } = await operation
  if (data === undefined) {
    throw new Error('invalid_contract')
  }

  return data
}
