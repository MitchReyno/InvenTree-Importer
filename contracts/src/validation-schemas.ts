type SchemaNode = Record<string, unknown>

export type SharedValidationSchemas = {
  /**
   * Each eligible contract, with repeated sub-schemas replaced by references. A contract left
   * out must be compiled from its original schema, apart from the shared ones.
   */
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

function isSchemaObject(value: unknown): value is SchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A copy of `schema` with `change` applied to each direct sub-schema, told its keyword. */
function mapSubschemas(
  schema: SchemaNode,
  change: (child: unknown, keyword: string) => unknown,
): SchemaNode {
  const copy: SchemaNode = { ...schema }
  for (const keyword of SCHEMA_MAP_KEYWORDS) {
    const members = copy[keyword]
    if (isSchemaObject(members)) {
      copy[keyword] = Object.fromEntries(
        Object.entries(members).map(([key, child]) => [key, change(child, keyword)]),
      )
    }
  }
  for (const keyword of SCHEMA_LIST_KEYWORDS) {
    const members = copy[keyword]
    if (Array.isArray(members)) {
      copy[keyword] = members.map((child) => change(child, keyword))
    }
  }
  for (const keyword of SCHEMA_KEYWORDS) {
    if (isSchemaObject(copy[keyword])) {
      copy[keyword] = change(copy[keyword], keyword)
    }
  }
  return copy
}

/**
 * Whether a contract can be rewritten: it serialises to JSON, and avoids every keyword whose
 * meaning could change once a fragment moves.
 */
function supported(schema: unknown): boolean {
  let serialised: string
  try {
    serialised = JSON.stringify(schema)
  } catch {
    // A value JSON cannot hold, such as a bigint default, cannot be compared by its text.
    return false
  }
  return UNSUPPORTED_KEYWORDS.every((keyword) => !serialised.includes(`"${keyword}":`))
}

/**
 * Whether a fragment validates the same as its own resource. Under strict mode ajv checks a
 * keyword against the types and properties around it: an untyped fragment can lose the type its
 * parent gave its keywords, and an `allOf` member's `required` can name properties its siblings
 * define. A fragment is shared only when it declares its type and every property it requires.
 */
function standsAlone(schema: SchemaNode, keyword: string): boolean {
  if (keyword === 'allOf' || !('type' in schema) || 'patternProperties' in schema) {
    return false
  }
  const required = Array.isArray(schema.required) ? schema.required : []
  const properties = isSchemaObject(schema.properties) ? schema.properties : {}
  return required.every((name) => typeof name === 'string' && Object.hasOwn(properties, name))
}

/** How often each shareable sub-schema appears, keyed by its serialised form. */
function countShareable(schemas: SchemaNode[]): Map<string, number> {
  const counts = new Map<string, number>()

  function visit(schema: unknown, keyword: string): unknown {
    if (!isSchemaObject(schema)) {
      return schema
    }
    const key = JSON.stringify(schema)
    if (key.length >= MIN_SHARED_SCHEMA_CHARACTERS && standsAlone(schema, keyword)) {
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
 * contracts that use any reference or `unevaluated*` keyword, or cannot be serialised, are left
 * out, and a fragment is shared only if it validates the same on its own. Its error list can be shorter, because ajv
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

  function rewrite(schema: unknown, keyword: string): unknown {
    if (!isSchemaObject(schema)) {
      return schema
    }
    const serialised = JSON.stringify(schema)
    if ((counts.get(serialised) ?? 0) > 1 && standsAlone(schema, keyword)) {
      return share(schema, serialised)
    }
    return mapSubschemas(schema, rewrite)
  }

  const rewritten = Object.fromEntries(
    Object.entries(schemas)
      .filter(([, schema]) => isSchemaObject(schema) && eligible.includes(schema))
      .map(([name, schema]) => [name, mapSubschemas(schema as SchemaNode, rewrite)]),
  )
  const sharedSchemas = [...shared.values()].map((entry) => entry.schema as SchemaNode)
  return { schemas: rewritten, shared: sharedSchemas }
}
