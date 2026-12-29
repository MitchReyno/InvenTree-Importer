import { createHash } from 'node:crypto'
import { mapSubschemas } from '../../src/validation-schemas.ts'

type Json = Record<string, unknown>

interface Media extends Json {
  schema: unknown
}

interface Parameter extends Json {
  name: string
  in: string
  required?: boolean
  schema: unknown
}

export interface Operation extends Json {
  parameters?: Parameter[]
  requestBody?: { required?: boolean; content: Record<string, Media> }
  responses: Record<string, { content?: Record<string, Media> }>
}

export interface PathItem {
  parameters?: Parameter[]
  [method: string]: Operation | Parameter[] | undefined
}

export interface OpenApiDocument {
  paths: Record<string, PathItem>
  components: { schemas: Record<string, unknown> }
}

const COMPONENT_PREFIX = '#/components/schemas/'
const WRITE_METHODS = ['post', 'put', 'patch', 'delete', 'trace']
const ANNOTATIONS = ['description', 'title', '$comment', 'examples']

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * What each part of a write holds: `read` enters the digest and `ignored` is left out of it. A
 * member in neither is an error, so a new way to state a contract can't change it unseen.
 */
const MEMBERS = {
  path: {
    read: ['parameters', ...WRITE_METHODS],
    ignored: ['get', 'head', 'options', 'summary', 'description'],
  },
  operation: {
    read: ['parameters', 'requestBody', 'responses'],
    ignored: ['x-intake-client', 'operationId', 'summary', 'description', 'tags', 'deprecated'],
  },
  parameter: {
    read: ['name', 'in', 'required', 'schema'],
    ignored: ['description', 'example', 'examples', 'deprecated'],
  },
  'request body': { read: ['required', 'content'], ignored: ['description'] },
  response: { read: ['content'], ignored: ['description', 'headers'] },
  media: { read: ['schema', 'x-intake-max-bytes'], ignored: ['example', 'examples'] },
}

function requireKnownMembers(kind: keyof typeof MEMBERS, node: object) {
  const { read, ignored } = MEMBERS[kind]
  const unknown = Object.keys(node).find((key) => !read.includes(key) && !ignored.includes(key))
  if (unknown !== undefined) {
    throw new Error(
      `A write's ${kind} has "${unknown}", which the client level digest doesn't cover. ` +
        'Read it in contracts/tests/support/write-contracts.ts, or list it there as ignored.',
    )
  }
}

/** A schema with every component reference written out and its annotations left out. */
export function effectiveSchema(schema: unknown, components: Json): unknown {
  if (!isObject(schema)) {
    return schema
  }
  const constraints: Json = Object.fromEntries(
    Object.entries(schema).filter(([keyword]) => !ANNOTATIONS.includes(keyword)),
  )
  if (typeof constraints.$ref === 'string') {
    const name = constraints.$ref.slice(COMPONENT_PREFIX.length)
    if (
      Object.keys(constraints).length !== 1 ||
      !constraints.$ref.startsWith(COMPONENT_PREFIX) ||
      !Object.hasOwn(components, name)
    ) {
      throw new Error(`unsupported_schema_reference:${constraints.$ref}`)
    }
    return effectiveSchema(components[name], components)
  }
  return mapSubschemas(constraints, (child) => effectiveSchema(child, components))
}

function effectiveMedia(content: Record<string, Media>, components: Json) {
  return Object.fromEntries(
    Object.entries(content).map(([mediaType, media]) => {
      requireKnownMembers('media', media)
      return [
        mediaType,
        {
          schema: effectiveSchema(media.schema, components),
          maxBytes: media['x-intake-max-bytes'] ?? null,
        },
      ]
    }),
  )
}

/** The path item's parameters with the operation's, which replace those of the same name and place. */
function effectiveParameters(shared: Parameter[], own: Parameter[], components: Json) {
  return Object.fromEntries(
    [...shared, ...own].map((parameter) => {
      requireKnownMembers('parameter', parameter)
      return [
        `${parameter.in} ${parameter.name}`,
        {
          required: parameter.required ?? false,
          schema: effectiveSchema(parameter.schema, components),
        },
      ]
    }),
  )
}

function effectiveRequest(body: Operation['requestBody'], components: Json) {
  if (!body) {
    return null
  }
  requireKnownMembers('request body', body)
  return { required: body.required ?? false, content: effectiveMedia(body.content, components) }
}

function effectiveSuccesses(responses: Operation['responses'], components: Json) {
  return Object.fromEntries(
    Object.entries(responses)
      .filter(([status]) => status.startsWith('2'))
      .map(([status, response]) => {
        requireKnownMembers('response', response)
        return [status, effectiveMedia(response.content ?? {}, components)]
      }),
  )
}

function effectiveOperation(operation: Operation, shared: Parameter[], components: Json) {
  requireKnownMembers('operation', operation)
  return {
    parameters: effectiveParameters(shared, operation.parameters ?? [], components),
    request: effectiveRequest(operation.requestBody, components),
    responses: effectiveSuccesses(operation.responses, components),
  }
}

/** What every write in the document accepts and answers, and the one error shape they share. */
export function writeContracts(document: OpenApiDocument) {
  const components = document.components.schemas
  const operations = Object.entries(document.paths).flatMap(([path, item]) => {
    const methods = WRITE_METHODS.filter((method) => item[method])
    if (methods.length > 0) {
      requireKnownMembers('path', item)
    }
    return methods.map((method) => [
      `${method.toUpperCase()} ${path}`,
      effectiveOperation(item[method] as Operation, item.parameters ?? [], components),
    ])
  })
  return {
    operations: Object.fromEntries(operations) as Record<string, unknown>,
    error: effectiveSchema(components.ErrorDto, components),
  }
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortedKeys)
  }
  if (!isObject(value)) {
    return value
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortedKeys(value[key])]),
  )
}

/** The SHA-256 of the document's write contracts, whatever order their keys are written in. */
export function writeContractDigest(document: OpenApiDocument): string {
  const text = JSON.stringify(sortedKeys(writeContracts(document)))
  // A keyword `mapSubschemas` doesn't walk would hide a change behind its reference.
  if (text.includes(`"$ref":"${COMPONENT_PREFIX}`)) {
    throw new Error('unresolved_schema_reference')
  }
  return createHash('sha256').update(text).digest('hex')
}
