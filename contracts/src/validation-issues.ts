import type { ErrorObject } from 'ajv'
import { Type, type Static } from '@sinclair/typebox'

export const ContractValidationIssue = Type.Object(
  {
    path: Type.String({ maxLength: 256 }),
    rule: Type.String({ minLength: 1, maxLength: 32 }),
    reason: Type.String({ minLength: 1, maxLength: 160 }),
  },
  { additionalProperties: false },
)
export type ValidationIssue = Static<typeof ContractValidationIssue>

const MAX_ISSUES = 8
const MAX_ISSUE_BYTES = 2048
const MAX_PATH_CHARACTERS = 256
const MAX_REASON_CHARACTERS = 160
const reasons: Record<string, string> = {
  required: 'This field is required.',
  additionalProperties: 'An unsupported field is present.',
  type: 'Use the required value type.',
  enum: 'Use one of the allowed choices.',
  const: 'Use the required constant value.',
  pattern: 'Use the required text format.',
  format: 'Use the required value format.',
  minLength: 'The text is too short.',
  maxLength: 'The text is too long.',
  minimum: 'The number is below the allowed minimum.',
  maximum: 'The number exceeds the allowed maximum.',
  minItems: 'More items are required.',
  maxItems: 'Too many items were supplied.',
  uniqueItems: 'Duplicate items are not allowed.',
  anyOf: 'Use one of the supported shapes.',
  oneOf: 'Use exactly one supported shape.',
}

type SchemaNode = Record<string, unknown>

/** A union the value failed, and what it asks for. */
interface Union {
  /** Where the value is, as path tokens. */
  tokens: string[]
  settled: Settled
}

interface Traced {
  error: ErrorObject
  /** The schema holding the refused keyword. */
  owner: SchemaNode
  /** Each union the error passed through, with the branch that reported it, or none for its own. */
  choices: { union: Union; branch: number | null }[]
}

/** What a union asks of a value: one fault that names the choice, or the branches it may mean. */
type Settled = { issue: ValidationIssue } | { branches: number[] }

function node(value: unknown): SchemaNode {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as SchemaNode)
    : {}
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function pointerTokens(pointer: string): string[] {
  return pointer
    .split('/')
    .slice(1)
    .map((token) => token.replace(/~1/g, '/').replace(/~0/g, '~'))
}

function child(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined
}

function variants(schema: SchemaNode): SchemaNode[] {
  const alternatives = ['anyOf', 'oneOf', 'allOf'].flatMap((key) =>
    Array.isArray(schema[key]) ? schema[key] : [],
  )
  return [schema, ...alternatives.flatMap((alternative) => variants(node(alternative)))]
}

/** Only schema-owned field names and array indexes may appear in public paths. */
function safePath(schema: unknown, tokens: readonly string[]): string {
  let candidates = variants(node(schema))
  const path: string[] = []
  for (const token of tokens) {
    const next: SchemaNode[] = []
    for (const candidate of candidates) {
      const properties = node(candidate.properties)
      if (Object.hasOwn(properties, token)) {
        next.push(...variants(node(properties[token])))
      } else if (candidate.type === 'array' && /^\d{1,10}$/u.test(token)) {
        // A tuple's index names its own `prefixItems` slot; later ones are `items`.
        const prefix = Array.isArray(candidate.prefixItems) ? candidate.prefixItems : []
        const index = Number(token)
        next.push(...variants(node(index < prefix.length ? prefix[index] : candidate.items)))
      }
    }
    path.push(next.length ? token.replace(/~/g, '~0').replace(/\//g, '~1') : '[field]')
    candidates = next
  }
  const result = path.length ? `/${path.join('/')}` : ''
  return result.length <= MAX_PATH_CHARACTERS ? result : '/[field]'
}

/** Values and fields a schema has but whoever sent the value cannot use, so no reason offers them. */
type Unavailable = ReadonlySet<unknown>

/** A sentence naming schema-owned choices, or the general one when they don't fit a reason. */
function naming(
  prefix: string,
  names: readonly unknown[],
  otherwise: string,
  unavailable: Unavailable,
): string {
  const shown = names
    .filter((name) => !unavailable.has(name))
    .map((name) => (typeof name === 'string' ? name : JSON.stringify(name)))
  const reason = `${prefix}${[...new Set(shown)].join(', ')}.`
  return shown.length && reason.length <= MAX_REASON_CHARACTERS ? reason : otherwise
}

/** Every value a schema allows, when it allows only fixed ones. */
function literals(schema: SchemaNode): unknown[] | undefined {
  if (Object.hasOwn(schema, 'const')) {
    return [schema.const]
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum
  }
  if (schema.type === 'null') {
    return [null]
  }
  const branches = list(schema.anyOf ?? schema.oneOf).map((branch) => literals(node(branch)))
  return branches.length && branches.every((branch) => branch !== undefined)
    ? branches.flat()
    : undefined
}

/** The JSON types a schema accepts, or none when it doesn't say. */
function types(schema: SchemaNode): string[] {
  if (schema.type !== undefined) {
    return list(schema.type).length ? list(schema.type).map(String) : [String(schema.type)]
  }
  const branches = list(schema.anyOf ?? schema.oneOf).map((branch) => types(node(branch)))
  return branches.every((branch) => branch.length) ? [...new Set(branches.flat())] : []
}

function acceptsType(schema: SchemaNode, value: unknown): boolean {
  const accepted = types(schema)
  if (!accepted.length) {
    return true
  }
  if (value === null) {
    return accepted.includes('null')
  }
  if (typeof value === 'number') {
    return accepted.includes('number') || accepted.includes('integer')
  }
  return accepted.includes(Array.isArray(value) ? 'array' : typeof value)
}

/** The field a set of object shapes is told apart by, such as `kind` or `schema_version`. */
function discriminator(branches: readonly SchemaNode[], used: ReadonlySet<string>) {
  return Object.keys(node(branches[0].properties)).find((field) => {
    if (used.has(field) || !branches.every((branch) => list(branch.required).includes(field))) {
      return false
    }
    const allowed = branches.map((branch) => literals(node(node(branch.properties)[field])))
    return (
      allowed.every((values) => values !== undefined) &&
      new Set(allowed.map((values) => JSON.stringify(values))).size > 1
    )
  })
}

/** The fields of a rule that asks only for at least one of them. */
function alternativeFields(branches: readonly SchemaNode[]): string[] {
  const bare = branches.every(
    (branch) =>
      list(branch.required).length === 1 &&
      types(branch).length === 0 &&
      Object.values(node(branch.properties)).every((property) => property === true),
  )
  return bare ? branches.map((branch) => String(list(branch.required)[0])) : []
}

/**
 * Which branches the value itself selects, by its type and then by each discriminator in turn. An
 * unavailable value selects none, so its sender is told the others rather than how to complete it.
 */
function settle(
  schema: unknown,
  branches: SchemaNode[],
  tokens: string[],
  value: unknown,
  unavailable: Unavailable,
): Settled {
  const path = safePath(schema, tokens)
  let open = branches.flatMap((branch, index) => (acceptsType(branch, value) ? [index] : []))
  const fixed = branches.map(literals)
  const reachable = open.length ? open.map((index) => fixed[index]) : fixed
  if (reachable.every((values) => values !== undefined)) {
    const allowed = fixed.flatMap((values) => values ?? [])
    return {
      issue: {
        path,
        rule: 'enum',
        reason: naming('Use one of: ', allowed, reasons.enum, unavailable),
      },
    }
  }
  if (!open.length) {
    const accepted = branches.flatMap(types)
    return {
      issue: {
        path,
        rule: 'type',
        reason: naming('Use a value of type: ', accepted, reasons.type, unavailable),
      },
    }
  }
  const fields = alternativeFields(branches)
  if (fields.length) {
    const reason = naming('Supply at least one of: ', fields, reasons.anyOf, unavailable)
    return { issue: { path, rule: 'anyOf', reason } }
  }
  const used = new Set<string>()
  while (open.length > 1) {
    const shapes = open.map((index) => branches[index])
    const field = discriminator(shapes, used)
    if (field === undefined) {
      break
    }
    used.add(field)
    const allowed = shapes.map((shape) => literals(node(node(shape.properties)[field])) ?? [])
    const given = child(value, field)
    const selected = unavailable.has(given)
      ? []
      : open.filter((_, position) => allowed[position].includes(given))
    if (!selected.length) {
      const missing = given === undefined
      const prefix = missing ? `${reasons.required} Use one of: ` : 'Use one of: '
      const rule = missing ? 'required' : 'enum'
      const reason = naming(prefix, allowed.flat(), reasons[rule], unavailable)
      return { issue: { path: safePath(schema, [...tokens, field]), rule, reason } }
    }
    open = selected
  }
  return { branches: open }
}

/**
 * Follows an error's schema path beside the value, noting each union it passes through. None for
 * an error of a branch the value did not select. `unions` keeps the unions already settled.
 */
function trace(
  schema: unknown,
  value: unknown,
  error: ErrorObject,
  unions: Map<string, Union>,
  unavailable: Unavailable,
): Traced | undefined {
  const steps = pointerTokens(error.schemaPath).map(decodeURIComponent)
  const instance = pointerTokens(error.instancePath)
  const choices: Traced['choices'] = []
  let owner = node(schema)
  let here = value
  let depth = 0

  const enter = (next: unknown) => {
    owner = node(next)
    here = child(here, instance[depth])
    depth += 1
  }

  const unionAt = (keyword: string, at: number): Union => {
    const tokens = instance.slice(0, depth)
    const id = `${steps.slice(0, at).join('/')} ${tokens.join('/')}`
    let union = unions.get(id)
    if (!union) {
      const branches = list(owner[keyword]).map(node)
      union = { tokens, settled: settle(schema, branches, tokens, here, unavailable) }
      unions.set(id, union)
    }
    return union
  }

  // The last step is the refused keyword itself.
  for (let at = 0; at < steps.length - 1; at += 1) {
    const keyword = steps[at]
    if (keyword === 'items' || keyword === 'additionalProperties') {
      enter(owner[keyword])
      continue
    }
    at += 1
    const next = child(owner[keyword], steps[at])
    if (keyword === 'anyOf' || keyword === 'oneOf') {
      const union = unionAt(keyword, at)
      const branch = Number(steps[at])
      choices.push({ union, branch })
      if ('issue' in union.settled) {
        return { error, owner, choices }
      }
      if (!union.settled.branches.includes(branch)) {
        return undefined
      }
      owner = node(next)
    } else if (keyword === 'allOf') {
      owner = node(next)
    } else {
      enter(next)
    }
  }
  if (error.keyword === 'anyOf' || error.keyword === 'oneOf') {
    choices.push({ union: unionAt(error.keyword, steps.length), branch: null })
  }
  return { error, owner, choices }
}

function describe(
  schema: unknown,
  { error, owner }: Traced,
  unavailable: Unavailable,
): ValidationIssue {
  const { keyword, params } = error
  const tokens = pointerTokens(error.instancePath)
  if (typeof params.missingProperty === 'string') {
    // `dependentRequired` too: the field is required beside one already given.
    return {
      path: safePath(schema, [...tokens, params.missingProperty]),
      rule: 'required',
      reason: reasons.required,
    }
  }
  const general = reasons[keyword] ?? 'This field does not match its schema.'
  let reason = general
  if (unavailable.has(tokens.at(-1))) {
    // No value would be accepted here, so a better one is not asked for.
    reason = 'Leave this field out.'
  } else if (keyword === 'additionalProperties') {
    const fields = Object.keys(node(owner.properties))
    reason = naming('Unsupported field. Use only: ', fields, general, unavailable)
  } else if (keyword === 'type') {
    reason = naming('Use a value of type: ', types(owner), general, unavailable)
  } else if (keyword === 'const') {
    reason = naming('Use the value: ', [owner.const], general, unavailable)
  } else if (keyword === 'minProperties') {
    const fields = Object.keys(node(owner.properties))
    reason = naming('Supply at least one of: ', fields, general, unavailable)
  }
  return {
    path: safePath(schema, tokens),
    rule: Object.hasOwn(reasons, keyword) ? keyword : 'schema',
    reason,
  }
}

/**
 * The issues of one level of unions, in the order ajv met them. Each union is answered for the
 * branch the value selects. Where its shapes have nothing to tell them apart, the one with the
 * fewest faults speaks alone, so no reply mixes the demands of two shapes.
 */
function resolve(
  schema: unknown,
  traced: readonly Traced[],
  depth: number,
  unavailable: Unavailable,
): ValidationIssue[] {
  const groups = new Map<Union | Traced, Traced[]>()
  for (const item of traced) {
    const key = item.choices[depth]?.union ?? item
    const group = groups.get(key)
    if (group) {
      group.push(item)
    } else {
      groups.set(key, [item])
    }
  }
  return [...groups.values()].flatMap((group) => {
    const union = group[0].choices[depth]?.union
    if (!union) {
      return [describe(schema, group[0], unavailable)]
    }
    const { settled, tokens } = union
    if ('issue' in settled) {
      return [settled.issue]
    }
    const answers = settled.branches
      .map((branch) =>
        resolve(
          schema,
          group.filter((item) => item.choices[depth].branch === branch),
          depth + 1,
          unavailable,
        ),
      )
      .filter((issues) => issues.length)
    if (!answers.length) {
      return [{ path: safePath(schema, tokens), rule: 'anyOf', reason: reasons.anyOf }]
    }
    return answers.reduce((best, issues) => (issues.length < best.length ? issues : best))
  })
}

/** One of each fault first, so a fault repeated along a list can't crowd out the others. */
function distinctFirst(issues: readonly ValidationIssue[]): ValidationIssue[] {
  const unique = new Map(issues.map((issue) => [`${issue.path} ${issue.rule}`, issue]))
  const seen = new Set<string>()
  const repeated: ValidationIssue[] = []
  const first = [...unique.values()].filter((issue) => {
    const fault = `${issue.path.replace(/\/\d+(?=\/|$)/g, '/*')} ${issue.rule}`
    if (seen.has(fault)) {
      repeated.push(issue)
      return false
    }
    seen.add(fault)
    return true
  })
  return [...first, ...repeated]
}

/**
 * The bounded issues of a refused value, from the errors its schema reported for it. They name
 * only what the schema owns: field names, allowed values and types, never the value's own content.
 * None offers a name in `unavailable`: a value or field of the schema its sender cannot use.
 */
export function copyValidationIssues(
  schema: unknown,
  errors: readonly ErrorObject[],
  value: unknown,
  unavailable: readonly string[] = [],
): ValidationIssue[] {
  const withheld = new Set<unknown>(unavailable)
  const unions = new Map<string, Union>()
  const traced = errors.flatMap((error) => trace(schema, value, error, unions, withheld) ?? [])
  const issues: ValidationIssue[] = []
  const encoder = new TextEncoder()
  for (const issue of distinctFirst(resolve(schema, traced, 0, withheld))) {
    if (
      issues.length === MAX_ISSUES ||
      encoder.encode(JSON.stringify([...issues, issue])).byteLength > MAX_ISSUE_BYTES
    ) {
      break
    }
    issues.push(issue)
  }
  return issues
}

/**
 * Reporting every fault checks a list past its limit, and compares each pair of its items where
 * they must differ, so only a value with at most this many nodes is listed that way.
 */
const MAX_LISTED_NODES = 1000

export function listableInFull(value: unknown) {
  const pending = [value]
  for (let nodes = 0; pending.length; nodes += 1) {
    if (nodes === MAX_LISTED_NODES) {
      return false
    }
    const next = pending.pop()
    if (next !== null && typeof next === 'object') {
      const children = Object.values(next)
      if (children.length > MAX_LISTED_NODES) {
        return false
      }
      pending.push(...children)
    }
  }
  return true
}
