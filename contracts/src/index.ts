import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { DecodeError } from './json.ts'
import { copyValidationIssues, listableInFull } from './validation-issues.ts'
import { sharedValidationSchemas } from './validation-schemas.ts'
export type { ValidationIssue } from './validation-issues.ts'
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'
import {
  Id,
  Revision,
  CursorSequence,
  Digest,
  PositivePk,
  Quantity,
  validInt64,
} from './scalars.ts'
import { accessSchemas } from './access.ts'
export * from './access.ts'
import { effectsSchemas } from './effects.ts'
export * from './effects.ts'
export * from './round-ref.ts'
export * from './round-steps.ts'
export * from './round-order.ts'
import { headerSchemas } from './header.ts'
export * from './header.ts'
import { attentionSchemas } from './attention.ts'
export * from './attention.ts'
import { captureSchemas } from './capture.ts'
import { recordSchemas } from './records.ts'
import { catalogueSchemas } from './catalogue.ts'
import { manualSchemas } from './manual.ts'
import { purchaseOrderSchemas } from './purchase-order.ts'
export * from './purchase-order.ts'
import { boughtAsSchemas } from './bought-as.ts'
export * from './bought-as.ts'
import { preparationTreeSchemas } from './preparation-tree.ts'
export * from './preparation-tree.ts'
import { mediaSchemas } from './media.ts'
import { FieldQuestionChanged, processingSchemas, QuestionStepId } from './processing.ts'
import { operatorReviewSchemas } from './operator-review.ts'
import { PAGE_PROBLEM_CODES } from './agent-settings-page.ts'
export * from './agent-settings-page.ts'
import { agentSchemas } from './agents.ts'
export * from './agents.ts'
import { modelCatalogSchemas } from './agent-model-catalog.ts'
export * from './agent-model-catalog.ts'
import { batchDefaultsSchemas } from './batch-defaults.ts'
export * from './batch-defaults.ts'
import { liveSchemas } from './live.ts'
import { sessionFailureSchemas } from './session-failures.ts'
export * from './session-failures.ts'
export * from './session-failure-text.ts'
export * from './start-fresh-refusals.ts'
export * from './session-continuation.ts'
export * from './raw-output.ts'
import { rawOutputSchemas } from './raw-output.ts'
import { sessionSchemas } from './sessions.ts'
import { evidenceObservationSchemas } from './evidence-observations.ts'
import { briefSchemas } from './brief.ts'
export * from './brief.ts'
export * from './step-instructions.ts'
import { stageInputSchemas } from './stage-input.ts'
export * from './stage-input.ts'
import { matchOutcomeSchemas } from './match-outcome.ts'
export * from './match-outcome.ts'
import { matchSchemas } from './match.ts'
export * from './match.ts'
export * from './match-target.ts'
import { imagesReviewSchemas } from './images-review.ts'
export * from './images-review.ts'
export * from './evidence-observations.ts'
export * from './sessions.ts'
export * from './live.ts'
export * from './client-level.ts'
export * from './scalars.ts'
export * from './capture.ts'
export * from './capture-manufacturers.ts'
export * from './category-check.ts'
export * from './records.ts'
export * from './records-projection.ts'
export * from './records-offered.ts'
export * from './datasheet-advice.ts'
export { stockFactConfirm, type StockFact } from './records-stock.ts'
export {
  citedEntry,
  mediaKindsOf,
  recordSources,
  referencedEntries,
  type MediaKinds,
  type OtherValue,
} from './records-sources.ts'
export * from './catalogue-assessment.ts'
export * from './capture-intent.ts'
export * from './batch-settings.ts'
export * from './replaced-value.ts'
export * from './catalogue.ts'
export * from './manual.ts'
export * from './run-outcome.ts'
export * from './provenance-file-facts.ts'
export * from './round-promises.ts'
export * from './output-patch.ts'
export * from './processing.ts'
export * from './proposal-action.ts'
export * from './questions.ts'
export * from './value-evidence.ts'
export * from './sources-summary.ts'
export * from './sha256.ts'
export * from './examine-identity.ts'
export * from './examine-material.ts'
export * from './field-question.ts'
export * from './field-questions.ts'
export * from './lot-fields.ts'
export * from './value-outcome.ts'
export {
  agentIssues,
  agentStock,
  lotAgentUse,
  partAgentValues,
  stockSources,
  type AgentStock,
  type AgentValueSource,
  type AgentValueUse,
  type LotAgentUse,
} from './records-outcomes.ts'
export {
  examinePickEntry,
  PART_TAGS_MAX,
  proposalsBySubject,
  type FillConfirmation,
} from './records-proposed.ts'
export type { ChangeConfirmation, CompanyPartConfirmation } from './records-part-changes.ts'
export type { LotPartRounds, PartRound } from './records-rounds.ts'
export { templateOf, type MadeRecord } from './records-made.ts'
export * from './field-basis.ts'
export * from './value-in-force.ts'
export * from './value-notice-words.ts'
export * from './identifiers.ts'
export * from './stored-text.ts'
export * from './inventree-versions.ts'
export * from './media.ts'
export * from './operator-review.ts'

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

const Label = Type.String({ minLength: 1, maxLength: 256 })
const Selection = Type.Union([
  object({ mode: Type.Literal('inherit') }),
  object({ mode: Type.Literal('clear') }),
  object({ mode: Type.Literal('set'), value: Quantity }),
])

const reference = (model: 'part' | 'location') =>
  object({ target_context_id: Id, model: Type.Literal(model), pk: PositivePk, observation_id: Id })

export const BatchCreate = object({ title: Label, note: Type.String({ maxLength: 8192 }) })
export const LotCreate = object({
  expected_batch_revision: Revision,
  label: Label,
  note: Type.String({ maxLength: 8192 }),
  part_subject_id: Type.Union([Id, Type.Null()]),
})
export const PartSelection = object({ expected_revision: Revision, choice: reference('part') })
export const LotSelection = object({
  expected_revision: Revision,
  quantity: Type.Optional(Selection),
  location: Type.Optional(
    Type.Union([
      object({ mode: Type.Literal('inherit') }),
      object({ mode: Type.Literal('clear') }),
      object({ mode: Type.Literal('set'), value: reference('location') }),
    ]),
  ),
})
const selected = Type.Array(Id, { minItems: 1, maxItems: 100, uniqueItems: true })
export const Preparation = object({ expected_batch_revision: Revision, selected_lot_ids: selected })
export const Approval = object({
  preparation_id: Id,
  expected_plan_sha256: Digest,
  expected_review_fingerprint: Digest,
  selected_lot_ids: selected,
  expected_target_revision: Revision,
})
export const Cancellation = object({ expected_run_revision: Revision })
export const RunSnapshot = object({
  run_id: Id,
  revision: Revision,
  state: Type.Union(
    (
      [
        'queued',
        'running',
        'stopping',
        'settled_complete',
        'settled_incomplete',
        'recovery_required',
      ] as const
    ).map((value) => Type.Literal(value)),
  ),
  effect_certainty: Type.Union(
    (['none', 'confirmed', 'unknown', 'mixed'] as const).map((value) => Type.Literal(value)),
  ),
  confirmed_stock_ids: Type.Array(PositivePk),
  cursor: object({ stream_id: Id, sequence: CursorSequence }),
})
const workerBinding = {
  schema_version: Type.Literal('bench-intake-worker/1'),
  command_id: Id,
  attempt_id: Id,
  input_sha256: Digest,
  handler_version: Label,
  sequence: Revision,
}
export const WorkerEnvelope = Type.Union(
  [
    object({
      ...workerBinding,
      kind: Type.Literal('progress'),
      payload: object({ state: Type.Literal('running') }),
    }),
    object({
      ...workerBinding,
      kind: Type.Literal('terminal'),
      payload: object({
        state: Type.Union([Type.Literal('interrupted'), Type.Literal('completed')]),
      }),
    }),
  ],
  { $schema: 'https://json-schema.org/draft/2020-12/schema' },
)
export const ErrorDto = object({
  code: Type.String({ pattern: '^[a-z_]{1,64}$' }),
  message: Type.String({ maxLength: 256 }),
  recovery: Type.Union(
    (['refresh', 'wait', 'review', 'none'] as const).map((value) => Type.Literal(value)),
  ),
  correlation_id: Type.String({ maxLength: 64 }),
  problems: Type.Optional(
    Type.Array(
      object({
        field: Type.String({ minLength: 1, maxLength: 96 }),
        code: Type.Union(PAGE_PROBLEM_CODES.map((code) => Type.Literal(code))),
      }),
      { minItems: 1, maxItems: 32 },
    ),
  ),
  /** `invalid_answer` only: the question step the refusal is about. */
  step_id: Type.Optional(QuestionStepId),
  /** `field_question_changed` only: the lot's field questions as they are now. */
  questions: Type.Optional(FieldQuestionChanged.properties.questions),
  /** `company_ambiguous` only: the companies the name could be. */
  companies: Type.Optional(
    Type.Array(object({ pk: PositivePk, name: Type.String({ minLength: 1, maxLength: 256 }) }), {
      minItems: 2,
      maxItems: 100,
    }),
  ),
  /** `stock_field_changed` only: the stock fields saved since the edit's base was read. */
  fields: Type.Optional(
    Type.Array(Type.String({ pattern: '^[a-z_]{1,32}$' }), { minItems: 1, maxItems: 7 }),
  ),
})
export const Health = object({
  status: Type.Literal('ok'),
  api_version: Type.Literal('bench-intake-app/1'),
})
export const schemas = {
  BatchCreate,
  LotCreate,
  PartSelection,
  LotSelection,
  Preparation,
  Approval,
  Cancellation,
  RunSnapshot,
  WorkerEnvelope,
  ErrorDto,
  Health,
  ...accessSchemas,
  ...captureSchemas,
  ...recordSchemas,
  ...boughtAsSchemas,
  ...catalogueSchemas,
  ...headerSchemas,
  ...attentionSchemas,
  ...effectsSchemas,
  ...manualSchemas,
  ...purchaseOrderSchemas,
  ...preparationTreeSchemas,
  ...processingSchemas,
  ...operatorReviewSchemas,
  ...mediaSchemas,
  ...liveSchemas,
  ...agentSchemas,
  ...modelCatalogSchemas,
  ...batchDefaultsSchemas,
  ...sessionSchemas,
  ...sessionFailureSchemas,
  ...rawOutputSchemas,
  ...evidenceObservationSchemas,
  ...briefSchemas,
  ...stageInputSchemas,
  ...matchOutcomeSchemas,
  ...matchSchemas,
  ...imagesReviewSchemas,
}
export type ApprovalDto = Static<typeof Approval>

// Public failures deliberately expose no diagnostic list; stop on the first error. Exported so the
// test builders check parts of a contract with the same rules.
export function contractAjv({ allErrors = false } = {}) {
  const instance = new Ajv2020({
    strict: true,
    allErrors,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
    // Shortening the generated code takes over half of a compile, and the code runs no faster for it.
    code: { optimize: false },
  })
  instance.addFormat('int64', validInt64)
  return instance
}

type ContractName = keyof typeof schemas

/**
 * Validators are compiled on a contract's first use and kept, so importing the contracts doesn't
 * spend seconds compiling schemas a process never validates (a server must answer its health
 * check within seconds of starting).
 *
 * Accept-or-reject checks compile from the registry with repeated sub-schemas shared, rewritten
 * once per process, so a first compile no longer takes seconds inside a caller's transaction.
 * The shared form is only an optimisation of the original schemas: each contract registers just
 * the shared schemas it reaches, and a contract whose shared form cannot be registered or
 * compiled uses its original schema instead, failing exactly as it always did if that is faulty.
 */
type SharedCompiler = {
  ajv: Ajv2020
  schemas: Record<string, unknown>
  shared: Map<string, Record<string, unknown>>
  registered: Set<string>
}
let sharedCompiler: SharedCompiler | undefined
const validators = new Map<ContractName, ValidateFunction>()

function compiler(): SharedCompiler {
  if (!sharedCompiler) {
    let rewritten: ReturnType<typeof sharedValidationSchemas>
    try {
      rewritten = sharedValidationSchemas(schemas)
    } catch {
      // The shared form is an optimisation; without it every contract uses its original schema.
      rewritten = { schemas: {}, shared: [] }
    }
    sharedCompiler = {
      ajv: contractAjv(),
      schemas: rewritten.schemas,
      shared: new Map(rewritten.shared.map((schema) => [String(schema.$id), schema])),
      registered: new Set(),
    }
  }
  return sharedCompiler
}

/** The shared schema ids a schema references, directly or through other shared schemas. */
function reachableIds(schema: unknown, shared: SharedCompiler['shared']): string[] {
  const found = new Set<string>()
  const pending = [schema]
  while (pending.length) {
    const node = pending.pop()
    // One at a time: spreading a large annotation, such as a long `examples` array, would pass
    // every element as an argument.
    if (Array.isArray(node)) {
      for (const item of node) {
        pending.push(item)
      }
    } else if (node && typeof node === 'object') {
      const reference = (node as { $ref?: unknown }).$ref
      if (typeof reference === 'string' && shared.has(reference) && !found.has(reference)) {
        found.add(reference)
        pending.push(shared.get(reference))
      }
      for (const child of Object.values(node)) {
        pending.push(child)
      }
    }
  }
  return [...found]
}

function sharedValidatorFor(
  target: SharedCompiler,
  name: ContractName,
  ids: string[],
): ValidateFunction {
  for (const id of ids) {
    if (!target.registered.has(id)) {
      // A schema ajv rejected stays unregistered here, and adding it again throws, so every
      // contract that reaches it falls back to its original schema.
      target.ajv.addSchema(target.shared.get(id) as object)
      target.registered.add(id)
    }
  }
  return target.ajv.compile(target.schemas[name] as object)
}

/**
 * The shared form's validator, or the original's when the contract was left out, reaches no
 * shared schema, or its shared form fails to register or compile. The shared form is an
 * optimisation: the original schema decides, and reports its own error if it is faulty.
 */
function sharedOrOriginalValidator(target: SharedCompiler, name: ContractName) {
  let ids: string[] = []
  try {
    if (Object.hasOwn(target.schemas, name)) {
      ids = reachableIds(target.schemas[name], target.shared)
    }
    // A contract the rewrite left out compiles apart, so its own ids meet no generated ones, and
    // one that reaches no shared schema gains nothing, so its one validator also serves issues.
    if (ids.length) {
      return sharedValidatorFor(target, name, ids)
    }
  } catch {
    // Fall through to the original schema.
  }
  return originalValidatorFor(name)
}

function validatorFor(name: ContractName) {
  let validator = validators.get(name)
  if (!validator) {
    validator = sharedOrOriginalValidator(compiler(), name)
    validators.set(name, validator)
  }
  return validator
}

/**
 * Validators compiled from the original inlined schemas, for contracts the rewrite leaves out and
 * for listing the issues of a value too large to list in full.
 */
const originalAjv = contractAjv()
const originalValidators = new Map<ContractName, ValidateFunction>()

function originalValidatorFor(name: ContractName) {
  let validator = originalValidators.get(name)
  if (!validator) {
    validator = originalAjv.compile(schemas[name])
    originalValidators.set(name, validator)
  }
  return validator
}

/**
 * Validators that report every fault rather than the first, compiled from the original schemas on
 * a contract's first rejection. Issue lists come from these, so one reply can name all there is to
 * correct; a shared schema would report fewer errors inside `anyOf`.
 */
const listingAjv = contractAjv({ allErrors: true })
const listingValidators = new Map<ContractName, ValidateFunction>()

function listingValidatorFor(name: ContractName) {
  let validator = listingValidators.get(name)
  if (!validator) {
    validator = listingAjv.compile(schemas[name])
    listingValidators.set(name, validator)
  }
  return validator
}

export function validate(name: keyof typeof schemas, value: unknown): void {
  if (!conforms(name, value)) {
    throw new DecodeError('invalid_contract')
  }
}

/**
 * Whether a value matches a contract. Unlike `validationIssues`, a rejection compiles nothing
 * more, so it suits a check made inside a database transaction.
 */
export function conforms(name: keyof typeof schemas, value: unknown): boolean {
  return validatorFor(name)(value)
}

function reportedErrors(name: ContractName, value: unknown) {
  if (listableInFull(value)) {
    const listing = listingValidatorFor(name)
    try {
      listing(value)
      return listing.errors ?? []
    } catch {
      // Listing goes on to compare a list's malformed items, which throws on one whose own
      // `valueOf` or `toString` isn't a function. The first fault is found before that.
    }
  }
  const original = originalValidatorFor(name)
  original(value)
  return original.errors ?? []
}

/**
 * What to correct in a refused value, bounded, for the shape the value itself selects wherever a
 * contract offers several. Empty when the value matches. No reason offers a name in `unavailable`,
 * a value or field of the contract its sender cannot use.
 */
export function validationIssues(
  name: keyof typeof schemas,
  value: unknown,
  unavailable: readonly string[] = [],
) {
  if (conforms(name, value)) {
    return []
  }
  return copyValidationIssues(schemas[name], reportedErrors(name, value), value, unavailable)
}
