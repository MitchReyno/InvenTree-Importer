import { Type, type Static } from '@sinclair/typebox'

/** The most operations one patch makes. */
export const OUTPUT_PATCH_MAX_OPERATIONS = 64
/** The deepest an operation's path goes, a member or an index a segment. */
export const OUTPUT_PATCH_MAX_SEGMENTS = 8

const OutputPatchSegment = Type.Union([
  Type.String({ pattern: '^[a-z][a-z0-9_]{0,63}$' }),
  // An output's longest list, its `sources`, holds 100.
  Type.Integer({ minimum: 0, maximum: 99 }),
])
const path = Type.Array(OutputPatchSegment, {
  minItems: 1,
  maxItems: OUTPUT_PATCH_MAX_SEGMENTS,
})
const OutputPatchOperation = Type.Union([
  /** Sets an object's member, or replaces a list's entry; the index after its last adds one. */
  Type.Object(
    { op: Type.Literal('set'), path, value: Type.Unknown() },
    { additionalProperties: false },
  ),
  /** Removes an object's member or a list's entry; later entries move up. */
  Type.Object({ op: Type.Literal('remove'), path }, { additionalProperties: false }),
])
/** What changes in an earlier output to make the kept one, in order; none keeps it whole. */
export const OutputPatch = Type.Array(OutputPatchOperation, {
  maxItems: OUTPUT_PATCH_MAX_OPERATIONS,
})
export type OutputPatchDto = Static<typeof OutputPatch>

/** The members a patch can't touch: the output's kind, its lot, and what `relies_on` replaces. */
const PROTECTED = new Set<string | number>(['schema_version', 'subject_id', 'relies_on'])

export type OutputPatchRefusal = 'patch_path_missing' | 'patch_path_protected'
export type OutputPatchResult =
  { ok: true; value: unknown } | { ok: false; operation: number; refusal: OutputPatchRefusal }

type Operation = OutputPatchDto[number]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The entry a segment names: a list takes only an index, an object only a member of its own. */
function entry(parent: unknown, segment: string | number): unknown {
  if (Array.isArray(parent)) {
    return typeof segment === 'number' ? parent[segment] : undefined
  }
  if (!isRecord(parent) || typeof segment !== 'string' || !Object.hasOwn(parent, segment)) {
    return undefined
  }
  return parent[segment]
}

function applyToList(list: unknown[], index: string | number, operation: Operation) {
  const end = operation.op === 'set' ? list.length : list.length - 1
  if (typeof index !== 'number' || index > end) {
    return false
  }
  if (operation.op === 'set') {
    list[index] = structuredClone(operation.value)
  } else {
    list.splice(index, 1)
  }
  return true
}

function applyToObject(
  target: Record<string, unknown>,
  member: string | number,
  operation: Operation,
) {
  if (typeof member !== 'string') {
    return false
  }
  if (operation.op === 'set') {
    target[member] = structuredClone(operation.value)
    return true
  }
  if (!Object.hasOwn(target, member)) {
    return false
  }
  delete target[member]
  return true
}

/**
 * Applies a patch to a copy of an output, or names the first operation that can't be made. The
 * result isn't checked against the output's schema: the caller does that, as for any publish.
 */
export function applyOutputPatch(output: unknown, patch: OutputPatchDto): OutputPatchResult {
  const value: unknown = structuredClone(output)
  for (const [index, operation] of patch.entries()) {
    if (PROTECTED.has(operation.path[0])) {
      return { ok: false, operation: index, refusal: 'patch_path_protected' }
    }
    const parent = operation.path.slice(0, -1).reduce(entry, value)
    const last = operation.path[operation.path.length - 1]
    const applied = Array.isArray(parent)
      ? applyToList(parent, last, operation)
      : isRecord(parent) && applyToObject(parent, last, operation)
    if (!applied) {
      return { ok: false, operation: index, refusal: 'patch_path_missing' }
    }
  }
  return { ok: true, value }
}
