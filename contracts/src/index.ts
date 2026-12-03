import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { copyValidationIssues } from './validation-issues.ts'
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
import { effectsSchemas } from './effects.ts'
export * from './effects.ts'
import { headerSchemas } from './header.ts'
export * from './header.ts'
import { attentionSchemas } from './attention.ts'
export * from './attention.ts'
import { captureSchemas } from './capture.ts'
import { recordSchemas } from './records.ts'
import { catalogueSchemas } from './catalogue.ts'
import { manualSchemas } from './manual.ts'
import { preparationTreeSchemas } from './preparation-tree.ts'
export * from './preparation-tree.ts'
import { mediaSchemas } from './media.ts'
import { processingSchemas, QuestionStepId } from './processing.ts'
import { operatorReviewSchemas } from './operator-review.ts'
import { researchSchemas } from './research.ts'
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
import { imagesReviewSchemas } from './images-review.ts'
export * from './images-review.ts'
export * from './evidence-observations.ts'
export * from './sessions.ts'
export * from './live.ts'
export * from './scalars.ts'
export * from './capture.ts'
export * from './records.ts'
export * from './records-projection.ts'
export * from './catalogue-assessment.ts'
export * from './capture-intent.ts'
export * from './catalogue.ts'
export * from './manual.ts'
export * from './processing.ts'
export * from './questions.ts'
export * from './value-evidence.ts'
export * from './research.ts'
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
  /** `invalid_answer` only: the question step the refusal is about. */
  step_id: Type.Optional(QuestionStepId),
})
export const Bootstrap = object({
  mode: Type.Literal('development-key'),
  banner: Type.Literal('Single-operator development mode — not a verified human session'),
  status: Type.Union([Type.Literal('configured'), Type.Literal('setup_required')]),
  actor_id: Id,
  target_id: Id,
  target_context_id: Id,
  mutation_enabled: Type.Literal(false),
  media_enabled: Type.Optional(Type.Boolean()),
  permission_gate: Type.Literal('deferred_T11'),
  csrf_token: Type.Union([Digest, Type.Null()]),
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
  Bootstrap,
  Health,
  ...captureSchemas,
  ...recordSchemas,
  ...catalogueSchemas,
  ...headerSchemas,
  ...attentionSchemas,
  ...effectsSchemas,
  ...manualSchemas,
  ...preparationTreeSchemas,
  ...processingSchemas,
  ...operatorReviewSchemas,
  ...researchSchemas,
  ...mediaSchemas,
  ...liveSchemas,
  ...agentSchemas,
  ...modelCatalogSchemas,
  ...batchDefaultsSchemas,
  ...sessionSchemas,
  ...sessionFailureSchemas,
  ...evidenceObservationSchemas,
  ...briefSchemas,
  ...stageInputSchemas,
  ...matchOutcomeSchemas,
  ...matchSchemas,
  ...imagesReviewSchemas,
}
export type BootstrapDto = Static<typeof Bootstrap>
export type ApprovalDto = Static<typeof Approval>

// Public failures deliberately expose no diagnostic list; stop on the first error.
function contractAjv() {
  const instance = new Ajv2020({
    strict: true,
    allErrors: false,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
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
 * The shared schemas go into a fresh instance that is kept only once all are registered, so a
 * failure leaves the next call to start again.
 */
let sharedCompiler: { ajv: Ajv2020; schemas: Record<string, unknown> } | undefined
const validators = new Map<ContractName, ValidateFunction>()

function compiler() {
  if (!sharedCompiler) {
    const rewritten = sharedValidationSchemas(schemas)
    const instance = contractAjv()
    for (const shared of rewritten.shared) {
      instance.addSchema(shared)
    }
    sharedCompiler = { ajv: instance, schemas: rewritten.schemas }
  }
  return sharedCompiler
}

function validatorFor(name: ContractName) {
  let validator = validators.get(name)
  if (!validator) {
    const { ajv, schemas: rewritten } = compiler()
    // A contract the rewrite left out compiles apart, so its own ids meet no generated ones.
    validator = Object.hasOwn(rewritten, name)
      ? ajv.compile(rewritten[name] as object)
      : originalValidatorFor(name)
    validators.set(name, validator)
  }
  return validator
}

/**
 * Validators compiled from the original inlined schemas. Issue lists come from these, because a
 * shared schema reports fewer errors inside `anyOf`; only rejected values reach them, compiling
 * on each contract's first rejection. Contracts the rewrite leaves out use them throughout.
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

export function validate(name: keyof typeof schemas, value: unknown): void {
  if (!validatorFor(name)(value)) {
    throw new Error('invalid_contract')
  }
}

/** Copies bounded schema issues immediately; existing validate callers keep their error contract. */
export function validationIssues(name: keyof typeof schemas, value: unknown) {
  if (validatorFor(name)(value)) {
    return []
  }
  const diagnostic = originalValidatorFor(name)
  diagnostic(value)
  return copyValidationIssues(schemas[name], diagnostic.errors ?? [])
}
