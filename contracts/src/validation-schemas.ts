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

/** How often each sub-schema large enough to share appears, keyed by its serialised form. */
function countSubschemas(schemas: Record<string, unknown>): Map<string, number> {
  const counts = new Map<string, number>()

  function visit(schema: unknown): unknown {
    if (!isSchemaObject(schema)) {
      return schema
    }
    const key = JSON.stringify(schema)
    if (key.length >= MIN_SHARED_SCHEMA_CHARACTERS) {
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    mapSubschemas(schema, visit)
    return schema
  }

  for (const schema of Object.values(schemas)) {
    visit(schema)
  }
  return counts
}

/**
 * Registers each sub-schema that appears more than once as one shared schema and references it
 * everywhere else, outermost first, so ajv compiles it once. TypeBox inlines nested schemas, so
 * without this the large contracts compile the same sub-schemas many times. The contracts use
 * no `$ref`, `$id` or `unevaluated*` keywords, so a reference validates exactly as the copy did.
 */
export function sharedValidationSchemas(schemas: Record<string, unknown>): SharedValidationSchemas {
  const counts = countSubschemas(schemas)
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
      isSchemaObject(schema) ? mapSubschemas(schema, rewrite) : schema,
    ]),
  )
  const sharedSchemas = [...shared.values()].map((entry) => entry.schema as SchemaNode)
  return { schemas: rewritten, shared: sharedSchemas }
}
