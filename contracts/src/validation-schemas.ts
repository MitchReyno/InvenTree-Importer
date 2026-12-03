type SchemaNode = Record<string, unknown>

export type SharedValidationSchemas = {
  /** Each registered schema, with repeated sub-schemas replaced by references. */
  schemas: Record<string, unknown>
  /** The shared sub-schemas, each carrying the `$id` its references name. */
  shared: SchemaNode[]
}

/** Smaller repeated sub-schemas cost more as references than they save in compiling. */
const MIN_SHARED_SCHEMA_CHARACTERS = 200
const SCHEMA_ID_PREFIX = 'urn:bench-intake:schema:'

// JSON Schema 2020-12 keywords whose values are sub-schemas. Every other keyword holds data
// (`enum`, `const`, `required`, a `properties` map itself) and is never rewritten.
const SCHEMA_MAP_KEYWORDS = ['properties', 'patternProperties', '$defs', 'dependentSchemas']
const SCHEMA_LIST_KEYWORDS = ['anyOf', 'oneOf', 'allOf', 'prefixItems']
const SCHEMA_KEYWORDS = [
  'items',
  'not',
  'if',
  'then',
  'else',
  'contains',
  'propertyNames',
  'additionalProperties',
  'unevaluatedProperties',
  'unevaluatedItems',
  'additionalItems',
]

/** Keywords that resolve against a schema resource, or depend on evaluation across references. */
const UNSUPPORTED_KEYWORDS = [
  '$ref',
  '$id',
  '$defs',
  '$anchor',
  '$dynamicRef',
  '$dynamicAnchor',
  '$recursiveRef',
  'definitions',
  'unevaluatedProperties',
  'unevaluatedItems',
]

/** Root keywords that need no type of their own; any other keyword needs `type` beside it. */
const TYPE_FREE_KEYWORDS = new Set([
  'anyOf',
  'oneOf',
  'allOf',
  'not',
  'if',
  'then',
  'else',
  'const',
  'enum',
  'title',
  'description',
  '$comment',
  'examples',
  'default',
])

function isSchemaObject(value: unknown): value is SchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A copy of `schema` with `change` applied to each of its direct sub-schemas. */
function mapSubschemas(schema: SchemaNode, change: (child: unknown) => unknown): SchemaNode {
  const copy: SchemaNode = { ...schema }
  for (const keyword of SCHEMA_MAP_KEYWORDS) {
    const members = copy[keyword]
    if (isSchemaObject(members)) {
      copy[keyword] = Object.fromEntries(
        Object.entries(members).map(([key, child]) => [key, change(child)]),
      )
    }
  }
  for (const keyword of SCHEMA_LIST_KEYWORDS) {
    const members = copy[keyword]
    if (Array.isArray(members)) {
      copy[keyword] = members.map(change)
    }
  }
  for (const keyword of SCHEMA_KEYWORDS) {
    if (isSchemaObject(copy[keyword])) {
      copy[keyword] = change(copy[keyword])
    }
  }
  return copy
}

/** Whether a contract avoids every keyword whose meaning could change once a fragment moves. */
function supported(schema: unknown): boolean {
  const serialised = JSON.stringify(schema)
  return UNSUPPORTED_KEYWORDS.every((keyword) => !serialised.includes(`"${keyword}":`))
}

/**
 * Whether a fragment validates the same as its own resource: ajv's strict types reject a
 * type-dependent keyword, such as `minLength`, at a root that no longer inherits a parent's type.
 */
function standsAlone(schema: SchemaNode): boolean {
  if ('type' in schema) {
    return true
  }
  return Object.keys(schema).every((keyword) => TYPE_FREE_KEYWORDS.has(keyword))
}

/** How often each shareable sub-schema appears, keyed by its serialised form. */
function countShareable(schemas: SchemaNode[]): Map<string, number> {
  const counts = new Map<string, number>()

  function visit(schema: unknown): unknown {
    if (!isSchemaObject(schema)) {
      return schema
    }
    const key = JSON.stringify(schema)
    if (key.length >= MIN_SHARED_SCHEMA_CHARACTERS && standsAlone(schema)) {
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    mapSubschemas(schema, visit)
    return schema
  }

  for (const schema of schemas) {
    mapSubschemas(schema, visit)
  }
  return counts
}

/**
 * Registers each sub-schema that appears more than once as one shared schema and references it
 * elsewhere, outermost first, so ajv compiles it once. TypeBox inlines nested schemas, so without
 * this the large contracts compile the same sub-schemas many times over.
 *
 * A validator compiled from the result accepts and rejects exactly what the inlined schema does:
 * contracts that use any reference or `unevaluated*` keyword are left whole, and a fragment is
 * shared only if it validates the same on its own. Its error list can be shorter, because ajv
 * stops a referenced schema at its first error even inside `anyOf`, so diagnostics must come
 * from the inlined schema.
 */
export function sharedValidationSchemas(schemas: Record<string, unknown>): SharedValidationSchemas {
  const eligible = Object.values(schemas).filter(
    (schema): schema is SchemaNode => isSchemaObject(schema) && supported(schema),
  )
  const counts = countShareable(eligible)
  // Keyed by serialised form; ids are numbered in discovery order, which is deterministic for a
  // given registry and needs no hashing, so the module also runs in the browser.
  const shared = new Map<string, { id: string; schema: SchemaNode | null }>()

  function share(schema: SchemaNode, serialised: string): SchemaNode {
    let entry = shared.get(serialised)
    if (!entry) {
      entry = { id: `${SCHEMA_ID_PREFIX}${shared.size + 1}`, schema: null }
      // Registered before rewriting its children, so each shared schema gets one id.
      shared.set(serialised, entry)
      entry.schema = { ...mapSubschemas(schema, rewrite), $id: entry.id }
    }
    return { $ref: entry.id }
  }

  function rewrite(schema: unknown): unknown {
    if (!isSchemaObject(schema)) {
      return schema
    }
    const serialised = JSON.stringify(schema)
    if ((counts.get(serialised) ?? 0) > 1) {
      return share(schema, serialised)
    }
    return mapSubschemas(schema, rewrite)
  }

  const rewritten = Object.fromEntries(
    Object.entries(schemas).map(([name, schema]) => [
      name,
      isSchemaObject(schema) && eligible.includes(schema) ? mapSubschemas(schema, rewrite) : schema,
    ]),
  )
  const sharedSchemas = [...shared.values()].map((entry) => entry.schema as SchemaNode)
  return { schemas: rewritten, shared: sharedSchemas }
}
