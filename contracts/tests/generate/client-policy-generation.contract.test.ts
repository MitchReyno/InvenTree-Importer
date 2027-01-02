import { assert, test } from 'vitest'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const { clientPolicies, pathParameters } = createRequire(import.meta.url)(
  '../../scripts/generate.cjs',
)

function resource() {
  return {
    'x-intake-browser-resource': true,
    responses: {
      200: { content: { 'image/png': { schema: { type: 'string', format: 'binary' } } } },
    },
  }
}

test('only explicit read-only binary browser resources may bypass JSON policy', () => {
  assert.deepEqual(clientPolicies({ '/preview': { get: resource() } }), [])
  assert.throws(
    () => clientPolicies({ '/upload': { post: resource() } }),
    /invalid_browser_resource/,
  )
  assert.throws(
    () => clientPolicies({ '/preview': { get: { ...resource(), requestBody: {} } } }),
    /invalid_browser_resource/,
  )
  const binary = resource()
  delete (binary as Partial<typeof binary>)['x-intake-browser-resource']
  assert.throws(
    () => clientPolicies({ '/preview': { get: binary } }),
    /client_json_response_required/,
  )
  const disguised = resource()
  disguised.responses[200].content['image/png'].schema.format = 'json'
  assert.throws(
    () => clientPolicies({ '/preview': { get: disguised } }),
    /invalid_browser_resource/,
  )
})

test('JSON operations require registered runtime schemas and explicit bounded policy', () => {
  const operation = {
    responses: {
      200: {
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/Health' },
          },
        },
      },
    },
  }
  assert.throws(
    () => clientPolicies({ '/invented': { put: operation } }),
    /client_operation_policy_required/,
  )
  const checked = { ...operation, 'x-intake-client': { timeoutMs: 10000, errorMode: 'typed' } }
  assert.strictEqual(clientPolicies({ '/invented': { put: checked } }).length, 1)
  assert.throws(
    () =>
      clientPolicies({
        '/invented': {
          post: {
            ...checked,
            requestBody: {
              content: {
                'application/xml': { schema: { type: 'string' } },
              },
            },
          },
        },
      }),
    /unsupported_client_request_representation/,
  )
})

/** The published path parameters of `path`, by name. */
async function publishedPathParameters(path: string): Promise<Record<string, unknown>> {
  const document = JSON.parse(
    await readFile(new URL('../../generated/openapi.json', import.meta.url), 'utf8'),
  ) as { paths: Record<string, { parameters?: { name: string; schema: unknown }[] }> }
  return Object.fromEntries(
    (document.paths[path].parameters ?? []).map((parameter) => [parameter.name, parameter.schema]),
  )
}

test('a question figure route declares its position and size, not IDs', async () => {
  const published = await publishedPathParameters(
    '/api/v1/batches/{batchId}/processing/sessions/{jobId}/questions/{questionId}/figures/{index}/{size}',
  )
  assert.deepEqual(published.index, { type: 'integer', minimum: 1, maximum: 5 })
  assert.deepEqual(published.size, { type: 'string', enum: ['view', 'thumb'] })
  assert.deepEqual(published.questionId, published.jobId)
})

test('a path parameter that is not an ID is published as what its route takes', async () => {
  const catalogue = await publishedPathParameters('/api/v1/batches/{id}/catalogue/{model}')
  assert.deepEqual(catalogue.model, {
    anyOf: ['location', 'supplier', 'category', 'manufacturer', 'parameter_template', 'part'].map(
      (value) => ({ const: value, type: 'string' }),
    ),
  })
  const photoView = await publishedPathParameters(
    '/api/v1/batches/{batchId}/processing/sessions/{jobId}/photo-views/{attemptId}/{seq}/crop',
  )
  const { pattern } = photoView.seq as { pattern: string }
  assert.match('1', new RegExp(pattern))
  assert.notMatch('0', new RegExp(pattern))
  const imageCrop = await publishedPathParameters(
    '/api/v1/batches/{batchId}/processing/images/{proposalId}/crops/{index}/{size}',
  )
  assert.deepEqual(imageCrop.index, { type: 'integer', minimum: 1, maximum: 10 })
  const fieldFigure = await publishedPathParameters(
    '/api/v1/batches/{batchId}/processing/proposals/{proposalId}/figures/{field}/{index}/{size}',
  )
  assert.deepEqual(fieldFigure.field, {
    anyOf: ['mpn', 'manufacturer', 'quantity', 'packaging', 'date_code', 'condition'].map(
      (value) => ({ const: value, type: 'string' }),
    ),
  })
  const holdings = await publishedPathParameters(
    '/api/v1/batches/{id}/records/existing/parts/{part_pk}',
  )
  const pk = new RegExp((holdings.part_pk as { pattern: string }).pattern)
  assert.match('9007199254740993', pk)
  assert.notMatch('0', pk)
})

test('a path parameter the generator does not know is refused', () => {
  const [id] = pathParameters('/api/v1/runs/{id}')
  assert.deepInclude(id, { name: 'id', in: 'path', required: true })
  assert.throws(
    () => pathParameters('/api/v1/runs/{id}/{colour}'),
    'unmapped_path_parameter:/api/v1/runs/{id}/{colour}:colour',
  )
  assert.throws(() => pathParameters('/api/v1/{toString}'), /unmapped_path_parameter/)
})

test("a route's own path parameter replaces the one its name means", () => {
  const index = {
    name: 'index',
    in: 'path',
    required: true,
    schema: { type: 'integer', maximum: 10 },
  }
  const [id, own] = pathParameters('/api/v1/crops/{id}/{index}', [index])
  assert.strictEqual(id.name, 'id')
  assert.deepEqual(own, index)
  assert.throws(
    () => pathParameters('/api/v1/crops/{id}', [index]),
    'path_parameter_not_in_path:/api/v1/crops/{id}:index',
  )
})
