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

/** A schema with every component reference written out and its annotations left out. */
export function effectiveSchema(schema: unknown, components: Json): unknown {
  if (!isObject(schema)) {
    return schema
  }
  if (typeof schema.$ref === 'string') {
    const name = schema.$ref.slice(COMPONENT_PREFIX.length)
    if (Object.keys(schema).length !== 1 || !Object.hasOwn(components, name)) {
      throw new Error(`unsupported_schema_reference:${schema.$ref}`)
    }
    return effectiveSchema(components[name], components)
  }
  const constraints = Object.fromEntries(
    Object.entries(schema).filter(([keyword]) => !ANNOTATIONS.includes(keyword)),
  )
  return mapSubschemas(constraints, (child) => effectiveSchema(child, components))
}

function effectiveMedia(content: Record<string, Media>, components: Json) {
  return Object.fromEntries(
    Object.entries(content).map(([mediaType, media]) => [
      mediaType,
      {
        schema: effectiveSchema(media.schema, components),
        constraints: Object.fromEntries(
          Object.entries(media).filter(([key]) => key.startsWith('x-intake-')),
        ),
      },
    ]),
  )
}

/** The path item's parameters with the operation's, which replace those of the same name and place. */
function effectiveParameters(shared: Parameter[], own: Parameter[], components: Json) {
  return Object.fromEntries(
    [...shared, ...own].map((parameter) => [
      `${parameter.in} ${parameter.name}`,
      {
        required: parameter.required ?? false,
        schema: effectiveSchema(parameter.schema, components),
      },
    ]),
  )
}

function effectiveOperation(operation: Operation, shared: Parameter[], components: Json) {
  const { requestBody } = operation
  const successes = Object.entries(operation.responses).filter(([status]) => status.startsWith('2'))
  return {
    parameters: effectiveParameters(shared, operation.parameters ?? [], components),
    request: requestBody
      ? {
          required: requestBody.required ?? false,
          content: effectiveMedia(requestBody.content, components),
        }
      : null,
    responses: Object.fromEntries(
      successes.map(([status, response]) => [
        status,
        effectiveMedia(response.content ?? {}, components),
      ]),
    ),
  }
}

/** What every write in the document accepts and answers, and the one error shape they share. */
export function writeContracts(document: OpenApiDocument) {
  const components = document.components.schemas
  const operations = Object.entries(document.paths).flatMap(([path, item]) =>
    WRITE_METHODS.filter((method) => item[method]).map((method) => [
      `${method.toUpperCase()} ${path}`,
      effectiveOperation(item[method] as Operation, item.parameters ?? [], components),
    ]),
  )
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
