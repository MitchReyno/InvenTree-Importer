import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { readFile } from 'node:fs/promises'
import type { FastifyInstance, RouteOptions } from 'fastify'
import { schemas } from '@invimport/contracts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { registerAccess } from '#/access/routes.ts'
import { CALLBACK_PATH } from '#/access/sign-in.service.ts'
import { registerAgents } from '#/agents/routes.ts'
import { registerAttention } from '#/attention/routes.ts'
import { lockCaptureForEdit } from '#/capture/capture.service.ts'
import { registerCapture } from '#/capture/routes.ts'
import { devConfig, processingConfig } from '#/config.ts'
import { registerHeader } from '#/header/routes.ts'
import { registerInventoryCredential } from '#/inventory/credential-routes.ts'
import { registerLive } from '#/live/routes.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { registerMediaRoutes } from '#/media/routes.ts'
import { registerReadiness } from '#/operations/readiness.ts'
import { registerProcessing } from '#/processing/routes.ts'
import { registerRecords } from '#/records/routes.ts'
import { registerManual } from '#/review/routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { createServer, LIVE_ROUTE } from './server.ts'

useSystemClock()

type Schema = Record<string, unknown>
type Parameter = { name: string; in: string; required?: boolean; schema: Schema }
type Content = Record<string, { schema: Schema }>
type Operation = {
  'x-intake-browser-resource'?: true
  parameters?: Parameter[]
  requestBody?: { required?: boolean; content: Content }
  responses: Record<string, { content?: Content }>
}
type PathItem = Record<string, Operation> & { parameters?: Parameter[] }

/** Served on purpose without a place in the document. */
const UNPUBLISHED: Readonly<Record<string, string>> = {
  [`GET ${LIVE_ROUTE}`]: 'A WebSocket, which OpenAPI cannot describe.',
  [`GET ${CALLBACK_PATH}`]: 'The identity provider redirects the browser here; no client calls it.',
}

/**
 * What a handler reads for itself, so its route declares no schema to compare: each name, with `?`
 * when it may be left out. A new query belongs in the route's own `querystring` schema instead.
 */
const HAND_PARSED_QUERIES: Readonly<Record<string, readonly string[]>> = {
  'GET /api/v1/agent-sessions': Object.keys(schemas.AgentSessionQuery.properties).map(
    (name) => `${name}?`,
  ),
  'GET /api/v1/agent-sessions/{attemptId}/failures/{failureId}': ['job_id?'],
  'GET /api/v1/batches/{batchId}/media/observations/{resourceId}/crop': ['rev?', 'size?'],
  'GET /api/v1/batches/{batchId}/media/previews/{resourceId}': ['size?'],
  'GET /api/v1/batches/{batchId}/media/removal-impact': ['evidence_ids'],
}
/** The headers the document publishes, which no route declares. */
const PUBLISHED_HEADERS: Readonly<Record<string, readonly string[]>> = {
  'POST /api/v1/batches/{batchId}/media/originals': [
    'x-intake-media-label',
    'x-intake-media-revision',
  ],
}

/** Bodies a route streams, so it declares no schema: the media type it takes. */
const RAW_BODIES: Readonly<Record<string, string>> = {
  'POST /api/v1/batches/{batchId}/media/originals': 'application/octet-stream',
}

/** What `main.ts` registers that adds no route. */
const WITHOUT_API_ROUTES = [
  'registerCatalogueLookups',
  'registerFrontendAssets',
  'registerMatchSweep',
]

const unused = () => {
  throw new Error('route_registration_only')
}

/** Each registration `main.ts` makes, with stand-ins for what only a request would use. */
function registrations(app: FastifyInstance): Record<string, () => void> {
  const { pool } = fakePool([])
  const config = devConfig({})
  const processing = processingConfig(config, {})
  return {
    registerReadiness: () => registerReadiness(app, pool, config, true, undefined),
    registerLive: () => registerLive(app, pool, config, undefined),
    registerCapture: () => registerCapture(app, pool, config),
    registerProcessing: () => registerProcessing(app, pool, processing, lockCaptureForEdit),
    registerAgents: () => registerAgents(app, pool, processing, unused, {} as never),
    registerHeader: () =>
      registerHeader(
        app,
        config,
        Object.assign(() => unused(), { check: unused }),
        unused,
      ),
    registerInventoryCredential: () =>
      registerInventoryCredential(app, {
        secretsDir: undefined,
        target: undefined,
        fence: unused,
        changed: unused,
      }),
    registerMediaRoutes: () => registerMediaRoutes(app, pool, config, {} as BlobStore),
    registerAttention: () => registerAttention(app, config, unused),
    registerRecords: () => registerRecords(app, config, unused),
    registerManual: () =>
      registerManual(app, pool, config, undefined, undefined, processing, {}, undefined),
  }
}

const template = (url: string) => url.replace(/:([A-Za-z_]+)/g, '{$1}')

/** Creates the server, calling `record` for every route it is given, its own included. */
function recordedServer(record: (route: RouteOptions) => void): FastifyInstance {
  // The server registers routes as it is made, before a caller could add a hook.
  const listen = (message: unknown) => {
    const { fastify } = message as { fastify: FastifyInstance }
    fastify.addHook('onRoute', record)
  }
  subscribe('fastify.initialization', listen)
  try {
    return createServer(devConfig({}))
  } finally {
    unsubscribe('fastify.initialization', listen)
  }
}

/** The routes under `/api/`, by `METHOD path`, as the assembled server declares them. */
async function servedRoutes(): Promise<Map<string, RouteOptions>> {
  const routes = new Map<string, RouteOptions>()
  const app = recordedServer((route) => {
    for (const method of [route.method].flat()) {
      // Fastify adds a HEAD route to each GET.
      if (method !== 'HEAD' && route.url.startsWith('/api/')) {
        routes.set(`${method} ${template(route.url)}`, route)
      }
    }
  })
  registerAccess(app, {} as never, {} as never, {} as never)
  for (const register of Object.values(registrations(app))) {
    register()
  }
  // Loads the routes without `ready()`, whose hooks start work.
  await app.after()
  return routes
}

/** An operation's parameters: its own, and each of its path's that it does not declare again. */
function effectiveParameters(shared: Parameter[], own: Parameter[] = []): Parameter[] {
  const replaced = (parameter: Parameter) =>
    own.some(({ name, in: place }) => name === parameter.name && place === parameter.in)
  return [...shared.filter((parameter) => !replaced(parameter)), ...own]
}

/** The document's operations, each with every parameter that applies to it. */
async function publishedOperations(): Promise<
  Map<string, Operation & { parameters: Parameter[] }>
> {
  const file = new URL('../../../contracts/generated/openapi.json', import.meta.url)
  const document = JSON.parse(await readFile(file, 'utf8')) as { paths: Record<string, PathItem> }
  return new Map(
    Object.entries(document.paths).flatMap(([path, { parameters: shared = [], ...methods }]) =>
      Object.entries(methods as Record<string, Operation>).map(
        ([method, operation]) =>
          [
            `${method.toUpperCase()} ${path}`,
            { ...operation, parameters: effectiveParameters(shared, operation.parameters) },
          ] as const,
      ),
    ),
  )
}

const REFERENCE = '#/components/schemas/'

/** Each media type a body is published in, with the registered contract it names, or null. */
function publishedContent(content: Content = {}): [string, unknown][] {
  return Object.entries(content).map(([mediaType, { schema }]) => {
    const reference = schema.$ref
    const contract =
      typeof reference === 'string'
        ? schemas[reference.slice(REFERENCE.length) as keyof typeof schemas]
        : null
    return [mediaType, contract]
  })
}

/** What a route's declared body or response schema is as published content. */
const declaredContent = (schema: unknown): [string, unknown][] =>
  schema === undefined ? [] : [['application/json', schema]]

const sameSchema = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)

type ObjectSchema = { properties: Record<string, Schema>; required?: string[] }
type RouteSchema = {
  params?: ObjectSchema
  querystring?: ObjectSchema
  body?: unknown
  response?: Record<string, unknown>
}

/** What the document and a route's own schemas say differently, one line each. */
function differences(key: string, route: RouteOptions, operation: Operation): string[] {
  const schema = (route.schema ?? {}) as RouteSchema
  const parameters = operation.parameters ?? []
  const found: string[] = []

  for (const [place, declared] of [
    ['path', schema.params],
    ['query', schema.querystring],
  ] as const) {
    const published = parameters.filter((parameter) => parameter.in === place)
    if (!declared) {
      continue
    }
    const names = Object.keys(declared.properties)
    if (!sameSchema(names.toSorted(), published.map(({ name }) => name).toSorted())) {
      found.push(`${key}: ${place} parameters are ${names.join(', ')}`)
    }
    for (const { name, required = false, schema: shape } of published) {
      if (name in declared.properties && !sameSchema(declared.properties[name], shape)) {
        found.push(`${key}: ${place} parameter ${name} takes another shape`)
      }
      if (required !== (declared.required ?? []).includes(name)) {
        found.push(`${key}: ${place} parameter ${name} is ${required ? 'optional' : 'required'}`)
      }
    }
  }

  for (const [place, read] of [
    ['query', schema.querystring ? undefined : (HAND_PARSED_QUERIES[key] ?? [])],
    ['header', PUBLISHED_HEADERS[key] ?? []],
  ] as const) {
    const names = parameters
      .filter((parameter) => parameter.in === place)
      .map(({ name, required }) => (required ? name : `${name}?`))
    if (read && !sameSchema(names.toSorted(), read.toSorted())) {
      found.push(`${key}: publishes ${place} ${names.join(', ') || '(none)'}, but reads others`)
    }
  }

  const rawBody = RAW_BODIES[key]
  const body = rawBody ? [[rawBody, null]] : declaredContent(schema.body)
  if (!sameSchema(body, publishedContent(operation.requestBody?.content))) {
    found.push(`${key}: takes another body`)
  }
  if (body.length > 0 && !operation.requestBody?.required) {
    found.push(`${key}: requires its body`)
  }

  const succeeds = ([status]: [string, unknown]) => status.startsWith('2')
  const answers = Object.entries(schema.response ?? {})
    .filter(succeeds)
    .map(([status, response]) => [status, declaredContent(response)])
  const published = Object.entries(operation.responses)
    .filter(succeeds)
    .map(([status, { content }]) => [status, publishedContent(content)])
  // A browser resource sends bytes, so its route declares no response.
  const expected = operation['x-intake-browser-resource'] ? [] : published
  if (!sameSchema(answers, expected)) {
    found.push(`${key}: answers with another status or body`)
  }
  return found
}

describe('published routes', () => {
  test('every registration main.ts makes is made here', async () => {
    const main = await readFile(new URL('../main.ts', import.meta.url), 'utf8')
    const made = new Set([...main.matchAll(/\b(register[A-Z]\w*)\(/g)].map(([, name]) => name))
    const here = Object.keys(registrations(createServer(devConfig({}))))
    assert.deepEqual([...made].toSorted(), [...here, ...WITHOUT_API_ROUTES].toSorted())
  })

  test('the document lists exactly the routes the server serves', async () => {
    const served = [...(await servedRoutes()).keys()]
    const published = [...(await publishedOperations()).keys()]
    assert.deepEqual([...published, ...Object.keys(UNPUBLISHED)].toSorted(), served.toSorted())
  })

  test('each operation publishes what its route declares', async () => {
    const [served, published] = [await servedRoutes(), await publishedOperations()]
    const found = [...published].flatMap(([key, operation]) => {
      const route = served.get(key)
      return route ? differences(key, route, operation) : []
    })
    assert.deepEqual(found, [])
  })

  test('each hand-parsed query belongs to a route that still declares none', async () => {
    const served = await servedRoutes()
    for (const key of Object.keys(HAND_PARSED_QUERIES)) {
      const route = served.get(key)
      assert.isDefined(route, key)
      assert.notProperty(route!.schema ?? {}, 'querystring', key)
    }
  })
})
