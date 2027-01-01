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
  '$recursiveAnchor',
  '$vocabulary',
  'definitions',
  'unevaluatedProperties',
  'unevaluatedItems',
]

/** Any of them written as a key, in one pass over the text. */
const UNSUPPORTED_KEY = new RegExp(
  `"(?:${UNSUPPORTED_KEYWORDS.map((keyword) => keyword.replace('$', '\\$')).join('|')})":`,
)

function isSchemaObject(value: unknown): value is SchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A copy of `schema` with `change` applied to each direct sub-schema, told its keyword and parent. */
export function mapSubschemas(
  schema: SchemaNode,
  change: (child: unknown, keyword: string, parent: SchemaNode) => unknown,
): SchemaNode {
  const copy: SchemaNode = { ...schema }
  for (const keyword of SCHEMA_MAP_KEYWORDS) {
    const members = copy[keyword]
    if (isSchemaObject(members)) {
      copy[keyword] = Object.fromEntries(
        Object.entries(members).map(([key, child]) => [key, change(child, keyword, schema)]),
      )
    }
  }
  for (const keyword of SCHEMA_LIST_KEYWORDS) {
    const members = copy[keyword]
    if (Array.isArray(members)) {
      copy[keyword] = members.map((child) => change(child, keyword, schema))
    }
  }
  for (const keyword of SCHEMA_KEYWORDS) {
    if (isSchemaObject(copy[keyword])) {
      copy[keyword] = change(copy[keyword], keyword, schema)
    }
  }
  return copy
}

const KEYWORD_KINDS = new Map<string, 'map' | 'list' | 'schema'>([
  ...SCHEMA_MAP_KEYWORDS.map((keyword) => [keyword, 'map'] as const),
  ...SCHEMA_LIST_KEYWORDS.map((keyword) => [keyword, 'list'] as const),
  ...SCHEMA_KEYWORDS.map((keyword) => [keyword, 'schema'] as const),
])

/** Whether `check` holds for a direct sub-schema: the ones `mapSubschemas` changes, uncopied. */
function someSubschema(
  schema: SchemaNode,
  check: (child: SchemaNode, keyword: string) => boolean,
): boolean {
  return Object.keys(schema).some((keyword) => {
    const kind = KEYWORD_KINDS.get(keyword)
    const value = schema[keyword]
    if (kind === undefined || typeof value !== 'object' || value === null) {
      return false
    }
    if (kind === 'schema') {
      return isSchemaObject(value) && check(value, keyword)
    }
    if (Array.isArray(value) !== (kind === 'list')) {
      return false
    }
    return Object.values(value).some((child) => isSchemaObject(child) && check(child, keyword))
  })
}

/** What one rewrite worked out for an object. TypeBox reuses most objects many times over. */
interface ObjectCache<T> {
  get(key: object): T | undefined
  set(key: object, value: T): unknown
}

const objectCache = <T>(hooked: boolean): ObjectCache<T> =>
  hooked ? { get: () => undefined, set: () => undefined } : new WeakMap<object, T>()

const PRIMITIVE_VALUE_OF: ((this: object) => unknown)[] = [
  Boolean.prototype.valueOf,
  Number.prototype.valueOf,
  String.prototype.valueOf,
  BigInt.prototype.valueOf,
]

/**
 * True for a boxed boolean, number, string or bigint, whatever its prototype: `JSON.stringify`
 * reads the boxed value from an internal slot, which only that type's `valueOf` accepts.
 */
function isBoxedPrimitive(value: object) {
  if (!('toJSON' in value)) {
    // With no key to write, an object that isn't boxed gives `{}`, and none of its getters runs.
    try {
      return JSON.stringify(value, []) !== '{}'
    } catch {
      return true
    }
  }
  return PRIMITIVE_VALUE_OF.some((valueOf) => {
    try {
      valueOf.call(value)
      return true
    } catch {
      return false
    }
  })
}

/** Objects already found plain in one rewrite. */
interface PlainCache {
  has(value: object): boolean
  add(value: object): unknown
}

/**
 * Whether `Object.prototype` or `Array.prototype` has a `toJSON`, found without calling it. Only
 * `JSON.stringify` honours such a hook, and the hook may differ from call to call, so neither
 * cache can be trusted while one is present.
 */
function inheritedToJson() {
  return 'toJSON' in Object.prototype || 'toJSON' in Array.prototype
}

/**
 * Whether a value is plain JSON data, so its serialised form identifies it exactly. TypeBox's
 * symbol-keyed metadata is ignored. `undefined`, functions, bigints, non-finite numbers, array
 * holes, cycles, accessors and hidden keys such as `toJSON` are not plain data: `{ a: undefined }`
 * would serialise like `{}` and `Array(1)` like `[null]` while validating differently, and a cycle, such as an example that refers to its
 * parent, could not be walked at all.
 */
function isJsonData(value: unknown, plain: PlainCache, path: Set<object> = new Set()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return true
  }
  if (typeof value === 'number') {
    return Number.isFinite(value)
  }
  if (typeof value !== 'object' || path.has(value)) {
    return false
  }
  // A subtree found plain is acyclic, so it holds none of the current path and stays plain.
  if (plain.has(value)) {
    return true
  }
  const isArray = Array.isArray(value)
  if (
    Object.getPrototypeOf(value) !== (isArray ? Array.prototype : Object.prototype) ||
    (!isArray && isBoxedPrimitive(value))
  ) {
    return false
  }
  // TypeBox's symbol-keyed metadata is data and is ignored, but a symbol getter would run when a
  // schema is copied, after its form was cached.
  if (
    Object.getOwnPropertySymbols(value).some(
      (symbol) => !('value' in Object.getOwnPropertyDescriptor(value, symbol)!),
    )
  ) {
    return false
  }
  // Descriptors, so no getter runs. An accessor has no `value`, and a `toJSON` is a function, so
  // both fail the walk below; a hidden key holding plain data is ignored by JSON and by ajv alike.
  const descriptors = Object.entries(Object.getOwnPropertyDescriptors(value)).filter(
    ([key]) => !(isArray && key === 'length'),
  )
  // An array holds its indices and nothing else, so it serialises the same element by element.
  const exactIndices = descriptors.every(([key], index) => key === String(index))
  if (isArray && (descriptors.length !== value.length || !exactIndices)) {
    return false
  }
  path.add(value)
  const valid = descriptors.every(([, descriptor]) => isJsonData(descriptor.value, plain, path))
  path.delete(value)
  if (valid) {
    plain.add(value)
  }
  return valid
}

/**
 * `JSON.stringify` for registered schema data `isJsonData` accepts, kept per object, so a schema
 * must not change while one rewrite runs. TypeBox reuses objects across contracts, and each
 * nested fragment would otherwise be serialised again at every enclosing level. It reads the
 * data directly, so it assumes ordinary objects: a proxy could expose a `toJSON` through its
 * `get` trap that only `JSON.stringify` would call. With an inherited `toJSON` (`hooked`), it is
 * `JSON.stringify` itself.
 */
function serialiser(hooked: boolean): (value: unknown) => string {
  if (hooked) {
    return (value) => JSON.stringify(value)
  }
  const forms = new WeakMap<object, string>()

  function serialise(value: unknown): string {
    if (typeof value !== 'object' || value === null) {
      return JSON.stringify(value)
    }
    let form = forms.get(value)
    if (form === undefined) {
      form = Array.isArray(value) ? serialiseArray(value) : serialiseObject(value as SchemaNode)
      forms.set(value, form)
    }
    return form
  }

  // Elements by index and keys as `Object.keys` lists them, which is how `JSON.stringify` reads them.
  function serialiseArray(value: unknown[]): string {
    const items: string[] = []
    for (let index = 0; index < value.length; index += 1) {
      items.push(serialise(value[index]))
    }
    return `[${items.join(',')}]`
  }

  function serialiseObject(value: SchemaNode): string {
    const members = Object.keys(value).map(
      (key) => `${JSON.stringify(key)}:${serialise(value[key])}`,
    )
    return `{${members.join(',')}}`
  }

  return serialise
}

/**
 * Whether a contract can be rewritten: it is plain JSON data, and avoids every keyword whose
 * meaning could change once a fragment moves.
 */
function supported(
  schema: unknown,
  plain: PlainCache,
  serialise: (value: unknown) => string,
  declared: ObjectCache<boolean>,
): boolean {
  if (!isJsonData(schema, plain)) {
    return false
  }
  return (
    !UNSUPPORTED_KEY.test(serialise(schema)) && !usesNodeKeyword(schema as SchemaNode, declared)
  )
}

/**
 * Keywords checked at schema nodes rather than in the serialised text, since contracts have
 * properties of these names: draft 7's `dependencies`, which ajv still evaluates but the walk
 * skips, and `$schema`, which declares another draft.
 */
const NODE_KEYWORDS = ['dependencies', '$schema']

function usesNodeKeyword(schema: SchemaNode, declared: ObjectCache<boolean>): boolean {
  let found = declared.get(schema)
  if (found === undefined) {
    found =
      NODE_KEYWORDS.some((keyword) => Object.hasOwn(schema, keyword)) ||
      someSubschema(schema, (child) => usesNodeKeyword(child, declared))
    declared.set(schema, found)
  }
  return found
}

/**
 * Applicator branches describe the same value as their parent and siblings, so strict mode reads
 * them together: a `required` anywhere in that scope may name a property only a branch defines.
 */
const BRANCH_KEYWORDS = new Set([
  'allOf',
  'anyOf',
  'oneOf',
  'if',
  'then',
  'else',
  'not',
  'dependentSchemas',
  // Property names are strings; ajv checks the schema in that context, which a reference resets.
  'propertyNames',
])

const structuredData = new WeakMap<SchemaNode, boolean>()

function isStructured(value: unknown): boolean {
  return typeof value === 'object' && value !== null
}

/**
 * Whether a schema, or any schema inside it, has an object or array `const` or `enum` value. Ajv
 * compares those by deep equality, which an identical object passes at once but an equal copy
 * from another fragment may not, so such fragments are never merged.
 */
function holdsStructuredData(schema: SchemaNode): boolean {
  let found = structuredData.get(schema)
  if (found === undefined) {
    found =
      isStructured(schema.const) ||
      (Array.isArray(schema.enum) && schema.enum.some(isStructured)) ||
      someSubschema(schema, holdsStructuredData)
    structuredData.set(schema, found)
  }
  return found
}

/** Whether every property a schema requires is defined in its own `properties`. */
function definesWhatItRequires(schema: SchemaNode): boolean {
  const required = Array.isArray(schema.required) ? schema.required : []
  const properties = isSchemaObject(schema.properties) ? schema.properties : {}
  return required.every((name) => typeof name === 'string' && Object.hasOwn(properties, name))
}

/**
 * Whether a fragment validates the same as its own resource at this position. Under strict mode
 * ajv checks keywords against the types and properties around them, so a shared fragment must
 * declare its own type and define every property it requires, and it is never an applicator
 * branch, whose properties belong to the same value as its siblings'. Its children, which
 * describe other values, can still be shared. Ajv also picks how to
 * compare `uniqueItems` from the item schema's type, so `items` under it stays inline.
 */
function shareableAt(schema: SchemaNode, keyword: string, parent: SchemaNode): boolean {
  if (
    !('type' in schema) ||
    'patternProperties' in schema ||
    !definesWhatItRequires(schema) ||
    holdsStructuredData(schema)
  ) {
    return false
  }
  if (BRANCH_KEYWORDS.has(keyword)) {
    return false
  }
  return !(keyword === 'items' && parent.uniqueItems === true)
}

/** The serialised form of each shareable sub-schema that appears more than once. */
function repeatedShareable(
  schemas: SchemaNode[],
  serialise: (value: unknown) => string,
  visits: ObjectCache<number>,
): Set<string> {
  const seen = new Set<string>()
  const repeated = new Set<string>()

  function visitChildren(schema: SchemaNode): void {
    // Two visits to an object show that everything in it repeats, so a third adds nothing.
    const visited = visits.get(schema) ?? 0
    if (visited > 1) {
      return
    }
    visits.set(schema, visited + 1)
    someSubschema(schema, (child, keyword) => {
      const key = serialise(child)
      if (key.length >= MIN_SHARED_SCHEMA_CHARACTERS && shareableAt(child, keyword, schema)) {
        const known = seen.has(key) ? repeated : seen
        known.add(key)
      }
      visitChildren(child)
      return false
    })
  }

  schemas.forEach(visitChildren)
  return repeated
}

/**
 * Registers each sub-schema that appears more than once as one shared schema and references it
 * elsewhere, outermost first, so ajv compiles it once. TypeBox inlines nested schemas, so without
 * this the large contracts compile the same sub-schemas many times over.
 *
 * A validator compiled from the result accepts and rejects exactly what the inlined schema does:
 * contracts that use any reference or `unevaluated*` keyword, or hold data that is not plain
 * JSON, are left out, and a fragment is shared only where it validates the same on its own. Its error list can be shorter, because ajv
 * stops a referenced schema at its first error even inside `anyOf`, so diagnostics must come
 * from the inlined schema.
 */
export function sharedValidationSchemas(schemas: Record<string, unknown>): SharedValidationSchemas {
  const hooked = inheritedToJson()
  const plain: PlainCache = hooked ? { has: () => false, add: (value) => value } : new WeakSet()
  const serialise = serialiser(hooked)
  const declared = objectCache<boolean>(hooked)
  // A contract registered under two names is compiled, and so counted, once for each.
  const eligible = Object.values(schemas).filter(
    (schema): schema is SchemaNode =>
      isSchemaObject(schema) && supported(schema, plain, serialise, declared),
  )
  const repeated = repeatedShareable(eligible, serialise, objectCache(hooked))
  const rewritable = new Set(eligible)
  // Keyed by serialised form; ids are numbered in discovery order, which is deterministic for a
  // given registry and needs no hashing, so the module also runs in the browser.
  const shared = new Map<string, { id: string; schema: SchemaNode | null }>()

  // An object's own sub-schemas are rewritten the same way wherever it stands.
  const copies = objectCache<SchemaNode>(hooked)

  function rewriteChildren(schema: SchemaNode): SchemaNode {
    let copy = copies.get(schema)
    if (!copy) {
      copy = mapSubschemas(schema, rewrite)
      copies.set(schema, copy)
    }
    return copy
  }

  function share(schema: SchemaNode, serialised: string): SchemaNode {
    let entry = shared.get(serialised)
    if (!entry) {
      entry = { id: `${SCHEMA_ID_PREFIX}${shared.size + 1}`, schema: null }
      // Registered before rewriting its children, so each shared schema gets one id.
      shared.set(serialised, entry)
      entry.schema = { ...rewriteChildren(schema), $id: entry.id }
    }
    return { $ref: entry.id }
  }

  function rewrite(schema: unknown, keyword: string, parent: SchemaNode): unknown {
    if (!isSchemaObject(schema)) {
      return schema
    }
    const serialised = serialise(schema)
    if (repeated.has(serialised) && shareableAt(schema, keyword, parent)) {
      return share(schema, serialised)
    }
    return rewriteChildren(schema)
  }

  const rewritten = Object.fromEntries(
    Object.entries(schemas)
      .filter(([, schema]) => isSchemaObject(schema) && rewritable.has(schema))
      .map(([name, schema]) => [name, rewriteChildren(schema as SchemaNode)]),
  )
  const sharedSchemas = [...shared.values()].map((entry) => entry.schema as SchemaNode)
  return { schemas: rewritten, shared: sharedSchemas }
}
