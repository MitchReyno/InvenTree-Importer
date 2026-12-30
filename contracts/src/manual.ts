import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { Id, Digest, Revision, PositivePk, Quantity, CursorSequence, IsoTime } from './scalars.ts'
import {
  LOT_STOCK_FIELDS,
  STOCK_ITEM_NOTES_MAX_CHARACTERS,
  STOCK_PACKAGING_MAX_CHARACTERS,
  StockAmount,
  StockBatch,
  StockCondition,
  StockCurrency,
  StockTags,
} from './capture-stock.ts'
import { CatalogueDraftKindSchema, MAX_CATALOGUE_DRAFTS } from './capture-catalogue.ts'
import {
  MAX_MATCHING_STOCK,
  MAX_PART_FILES,
  MAX_SUPPORTED_EFFECTS,
  PartOutput,
  SupportedEffectPreview,
  SupportedEffectResult,
} from './effects.ts'
import { ManualOrderPlan, OrderRef } from './purchase-order.ts'
import { RoundOrder } from './round-order.ts'

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

const text = Type.String({ maxLength: 256 })
const ArchiveBytes = Type.String({ pattern: '^[1-9][0-9]{0,8}$' })
/** Ten stock lines with up to eight stock attachments each, under `bench-effects-plan/3`. */
const MAX_STOCK_ATTACHMENTS = 80
const MAX_SELECTED_LOTS = 10
const selected = Type.Array(Id, { minItems: 1, maxItems: MAX_SELECTED_LOTS, uniqueItems: true })
const cursor = object({ stream_id: Id, sequence: CursorSequence })
export const ManualScope = object({ expected_batch_revision: Revision, selected_lot_ids: selected })
export const ManualPrepareScope = object({
  ...ManualScope.properties,
  /** This finishes the order, as ticked. Left out, the server decides as the page first shows it. */
  finishes_order: Type.Optional(Type.Boolean()),
  /** The order gets a zip of the batch's photos and documents. Left out, it does. */
  attaches_archive: Type.Optional(Type.Boolean()),
})
const catalogueRecord = object({ pk: PositivePk, label: text })
export const ManualIssue = object({
  code: Type.String({ pattern: '^[a-z_]{1,64}$' }),
  message: text,
  lot_id: Type.Union([Id, Type.Null()]),
  run_id: Type.Union([Id, Type.Null()]),
  /** The catalogue draft in the way, and the InvenTree record to use instead when there is one. */
  catalogue: Type.Optional(
    object({
      draft_id: Id,
      kind: CatalogueDraftKindSchema,
      existing: Type.Union([Type.Null(), catalogueRecord]),
    }),
  ),
  /** The InvenTree order the issue is about. */
  existing_order: Type.Optional(OrderRef),
})
/**
 * What a `/5` stock item is added with besides Part, quantity and location. A detail the lot
 * doesn't have is absent; `not_set` names those the operator left undecided.
 */
export const ManualStockDetails = object({
  batch: Type.Optional(StockBatch),
  packaging: Type.Optional(
    Type.String({ minLength: 1, maxLength: STOCK_PACKAGING_MAX_CHARACTERS }),
  ),
  condition: Type.Optional(StockCondition),
  /** As written, with the line an approximate quantity adds. */
  notes: Type.Optional(Type.String({ minLength: 1, maxLength: STOCK_ITEM_NOTES_MAX_CHARACTERS })),
  price: Type.Optional(object({ amount: StockAmount, currency: StockCurrency })),
  tags: Type.Optional(StockTags),
  not_set: Type.Optional(
    Type.Array(Type.Union(LOT_STOCK_FIELDS.map((field) => Type.Literal(field))), {
      minItems: 1,
      maxItems: LOT_STOCK_FIELDS.length,
      uniqueItems: true,
    }),
  ),
})
const stockEffect = {
  lot_id: Id,
  lot_label: text,
  part_label: text,
  quantity: Quantity,
  location_id: Type.Union([PositivePk, Type.Null()]),
  location_label: text,
  /** A new location created earlier in the same run; `location_id` is then null. */
  location_operation_key: Type.Optional(Id),
  contribution_key: Id,
  barcode: text,
  stock_details: Type.Optional(ManualStockDetails),
}
export const ManualEffect = Type.Union([
  object({ ...stockEffect, part_id: PositivePk }),
  object({ ...stockEffect, part_id: Type.Null(), part_operation_key: Id }),
])
export const ManualMediaEvidence = object({
  version_id: Id,
  evidence_id: Id,
  blob_sha256: Digest,
  byte_size: Type.String({ pattern: '^[1-9][0-9]{0,7}$' }),
  media_type: Type.Union([
    Type.Literal('image/jpeg'),
    Type.Literal('image/png'),
    Type.Literal('application/pdf'),
  ]),
  kind: Type.Union([Type.Literal('original'), Type.Literal('derived')]),
  original_version_id: Id,
  original_sha256: Digest,
  recipe_sha256: Type.Union([Digest, Type.Null()]),
})
export const ManualAttachment = object({
  ...ManualMediaEvidence.properties,
  artifact_key: Id,
  lot_id: Id,
  lot_label: text,
  evidence_label: text,
  destination: Type.Literal('stock_attachment'),
})
const partAttachmentFields = {
  ...ManualMediaEvidence.properties,
  artifact_key: Id,
  part_subject_id: Id,
  part_label: text,
  destination: Type.Literal('part_attachment'),
  prior_run_id: Type.Union([Id, Type.Null()]),
  prior_remote_pk: Type.Union([PositivePk, Type.Null()]),
}
export const ManualPartAttachment = Type.Union([
  object({ ...partAttachmentFields, part_id: PositivePk }),
  object({ ...partAttachmentFields, part_id: Type.Null(), part_operation_key: Id }),
])
const capability = Type.Union([
  Type.Literal('owned-fake-stock/1'),
  Type.Literal('owned-fake-media/1'),
  Type.Literal('owned-fake-effects/1'),
  Type.Literal('owned-fake-effects/2'),
  Type.Literal('owned-fake-effects/3'),
  Type.Literal('owned-fake-effects/4'),
  Type.Literal('owned-fake-effects/5'),
  Type.Literal('inventree-effects/1'),
  Type.Literal('inventree-effects/2'),
])
const recordFileModel = Type.Union([
  Type.Literal('part'),
  Type.Literal('manufacturerpart'),
  Type.Literal('supplierpart'),
  Type.Literal('stockitem'),
  Type.Literal('company'),
  Type.Literal('purchaseorder'),
])
/** Which of the runner's checks on InvenTree and its writer doesn't pass for now. */
const writerWait = Type.Union(
  (
    [
      'server_version_unsupported',
      'server_version_unreadable',
      'writer_identity_changed',
      'writer_identity_unreadable',
    ] as const
  ).map((value) => Type.Literal(value)),
)
const fileReason = (
  ['not_sent', 'refused', 'not_allowed', 'not_known', 'changed', 'record_deleted'] as const
).map((value) => Type.Literal(value))
/** A batch never holds more photos and documents than this, removed ones included. */
const MAX_ARCHIVED_FILES = 200
const archivedCounts = {
  /** How many files it holds, as text: a preparation is kept as a canonical document. */
  file_count: Type.String({ pattern: '^(0|[1-9][0-9]{0,2})$' }),
  /** The largest files, left out to fit InvenTree's upload limit, by their names in the zip. */
  left_out: Type.Array(
    object({ name: Type.String({ minLength: 1, maxLength: 256 }), byte_size: ArchiveBytes }),
    { maxItems: MAX_ARCHIVED_FILES },
  ),
}
/** The zip of the batch's photos and documents that a preparation's order can get. */
export const ManualEvidenceArchive = object({
  /** The round attaches it, as chosen. */
  chosen: Type.Boolean(),
  /** The order's last confirmed archive holds the same files, so none is sent. */
  held_already: Type.Boolean(),
  byte_size: ArchiveBytes,
  ...archivedCounts,
})
/** A round's provenance files: one for each record it wrote to, apart from its effects. */
const recordFiles = object({
  /**
   * `waiting` for the round to settle, `queued` or `sending` while the runner has them to send,
   * `stopping` once the operator asked, or `ended`.
   */
  state: Type.Union(
    (['waiting', 'queued', 'sending', 'stopping', 'ended'] as const).map((value) =>
      Type.Literal(value),
    ),
  ),
  /** Why the last sending ended, for a state of `ended`. */
  ended: Type.Union([
    Type.Union(
      (
        [
          'done',
          'failed',
          'stopped',
          'cancelled',
          'not_settled',
          'unavailable',
          'interrupted',
        ] as const
      ).map((value) => Type.Literal(value)),
    ),
    Type.Null(),
  ]),
  /** Why `queued` files aren't being sent, while the runner's check doesn't pass. */
  waiting_on: Type.Optional(writerWait),
  total: Type.Integer({ minimum: 0 }),
  attached: Type.Integer({ minimum: 0 }),
  unattached: Type.Array(
    object({
      model: recordFileModel,
      pk: PositivePk,
      reason: Type.Union(fileReason),
    }),
    // Each file's record has a step of its own.
    { maxItems: MAX_SUPPORTED_EFFECTS },
  ),
  /** The order's archive, which the counts above leave out; absent while none is due. */
  round_archive: Type.Optional(
    object({
      ...archivedCounts,
      /** `held_already` when an earlier round's archive on the order has the same files. */
      result: Type.Union([Type.Literal('attached'), Type.Literal('held_already'), ...fileReason]),
    }),
  ),
  can_attach: Type.Boolean(),
  can_stop: Type.Boolean(),
})
/** The files a round puts on its lots' Parts, as its preview and its run both list them. */
const partAttachments = Type.Array(ManualPartAttachment, {
  maxItems: MAX_SELECTED_LOTS * MAX_PART_FILES,
})
export const ManualPreview = object({
  id: Id,
  batch_id: Id,
  selected_lot_ids: selected,
  remaining_lot_ids: Type.Array(Id),
  plan_sha256: Digest,
  review_fingerprint: Digest,
  target_revision: Revision,
  capability,
  attachments: Type.Optional(Type.Array(ManualAttachment, { maxItems: MAX_STOCK_ATTACHMENTS })),
  part_attachments: Type.Optional(partAttachments),
  evidence: Type.Optional(Type.Array(ManualMediaEvidence, { maxItems: 64 })),
  media_inputs_sha256: Type.Optional(Digest),
  supported_effects: Type.Optional(
    Type.Array(SupportedEffectPreview, { maxItems: MAX_SUPPORTED_EFFECTS }),
  ),
  /** Records whose name differs from a planned one's only in case, which InvenTree allows. */
  catalogue_notes: Type.Optional(
    Type.Array(object({ operation_key: Id, existing: catalogueRecord }), {
      minItems: 1,
      maxItems: MAX_CATALOGUE_DRAFTS,
    }),
  ),
  /** How many records of each kind can get a provenance file; absent from plans without them. */
  record_file_counts: Type.Optional(
    Type.Array(
      object({ model: recordFileModel, count: Type.String({ pattern: '^[1-9][0-9]{0,2}$' }) }),
      { minItems: 1, maxItems: recordFileModel.anyOf.length },
    ),
  ),
  order_plan: Type.Optional(ManualOrderPlan),
  /** Absent when the plan writes to no order, or the batch has no photos or documents. */
  evidence_archive: Type.Optional(ManualEvidenceArchive),
  effects: Type.Array(ManualEffect, { minItems: 1, maxItems: 10 }),
})
const issueGroup = object({
  lot_id: Type.Union([Id, Type.Null()]),
  code: ManualIssue.properties.code,
  count: Type.Integer({ minimum: 1 }),
  details: Id,
})
export const PreparationIssuePage = Type.Union([
  object({
    kind: Type.Literal('groups'),
    groups: Type.Array(issueGroup, { minItems: 1, maxItems: 40 }),
    next: Type.Union([Id, Type.Null()]),
  }),
  object({
    kind: Type.Literal('details'),
    issues: Type.Array(ManualIssue, { minItems: 1, maxItems: 40 }),
    next: Type.Union([Id, Type.Null()]),
  }),
])
export type PreparationIssuePageDto = Static<typeof PreparationIssuePage>

export const ManualPreparationResult = Type.Union([
  object({ status: Type.Literal('prepared'), preparation: ManualPreview }),
  object({
    status: Type.Literal('blocked'),
    issues: Type.Array(ManualIssue, { minItems: 1, maxItems: 100 }),
    issue_groups: Type.Optional(Id),
  }),
])
export const ManualReviewResult = object({ reviewed_subject_ids: Type.Array(Id), cursor })
export const ManualAccepted = object({ run_id: Id, approval_id: Id, preparation_id: Id })
export const ManualRunCommand = object({ expected_run_revision: Revision })
/** The operator's answer for one unknown effect. None sends a write. */
export const EffectAnswer = Type.Union([
  /** Check this record, and take it as the effect's if it equals what was sent. */
  object({ kind: Type.Literal('name_record'), remote_pk: PositivePk }),
  /** Nothing was made; `not_these` are the matching stock items shown, none of them the one. */
  object({
    kind: Type.Literal('settle_not_made'),
    not_these: Type.Array(PositivePk, { maxItems: MAX_MATCHING_STOCK, uniqueItems: true }),
  }),
  /** Keep the record the latest check read, though it differs from what was sent. */
  object({ kind: Type.Literal('keep_as_found'), remote_pk: PositivePk }),
])
export const ManualRecoveryCommand = Type.Union([
  object({ expected_run_revision: Revision, operation_keys: selected }),
  object({ expected_run_revision: Revision, attachment_keys: selected }),
  object({ expected_run_revision: Revision, effect_keys: selected }),
  object({ expected_run_revision: Revision, assessment_keys: selected }),
  object({ expected_run_revision: Revision, effect_key: Id, answer: EffectAnswer }),
])
export const ManualRun = object({
  run_id: Id,
  approval_id: Id,
  preparation_id: Id,
  batch_id: Id,
  revision: Revision,
  round_number: Revision,
  /** When the round was approved; absent from runs read before it was carried. */
  approved_at: Type.Optional(IsoTime),
  /** The approved plan's capability; absent from runs read before it was carried. */
  capability: Type.Optional(capability),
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
  part_attachments: Type.Optional(partAttachments),
  part_outputs: Type.Optional(Type.Array(PartOutput, { maxItems: 10 })),
  record_files: Type.Optional(recordFiles),
  round_order: Type.Optional(RoundOrder),
  supported_effects: Type.Optional(
    Type.Array(SupportedEffectResult, { maxItems: MAX_SUPPORTED_EFFECTS }),
  ),
  confirmed_stock_ids: Type.Array(PositivePk),
  attributed_stock_ids: Type.Array(PositivePk),
  cancellation_requested: Type.Boolean(),
  dispatch_state: Type.Union(
    (['not_requested', 'queued', 'running', 'finished', 'interrupted'] as const).map((value) =>
      Type.Literal(value),
    ),
  ),
  /** Why a queued dispatch has not started yet, while the runner refuses to start it. */
  dispatch_waiting: Type.Optional(writerWait),
  attachments: Type.Optional(
    Type.Array(
      object({
        artifact_key: Id,
        lot_id: Id,
        lot_label: text,
        version_id: Id,
        blob_sha256: Digest,
        byte_size: Type.String({ pattern: '^[1-9][0-9]{0,7}$' }),
        kind: Type.Union([Type.Literal('original'), Type.Literal('derived')]),
        certainty: Type.Union([
          Type.Literal('none'),
          Type.Literal('unknown'),
          Type.Literal('confirmed'),
        ]),
        remote_pk: Type.Union([PositivePk, Type.Null()]),
        verification: Type.Union([
          Type.Literal('matches'),
          Type.Literal('missing_or_changed'),
          Type.Literal('unavailable'),
          Type.Null(),
        ]),
        recovery_action: Type.Union([
          Type.Literal('repair_attachment'),
          Type.Literal('verify_attachment'),
          Type.Null(),
        ]),
      }),
      { maxItems: MAX_STOCK_ATTACHMENTS },
    ),
  ),
  operations: Type.Array(
    object({
      operation_key: Id,
      lot_id: Id,
      lot_label: text,
      quantity: Quantity,
      certainty: Type.Union(
        (['none', 'confirmed', 'unknown'] as const).map((value) => Type.Literal(value)),
      ),
      remote_pk: Type.Union([PositivePk, Type.Null()]),
      recovery_allowed: Type.Boolean(),
      /** Where the approved line puts its stock, so a lost create can say where to look. */
      part_label: Type.Optional(text),
      location_label: Type.Optional(text),
      /**
       * Only when the approved line gives no location, so InvenTree puts its item in the Part's
       * default one, if the Part has one. `location_pk` is where a confirmed item was read to be.
       */
      unplaced: Type.Optional(object({ location_pk: Type.Union([PositivePk, Type.Null()]) })),
    }),
  ),
  cursor,
})
export const ManualWorkspace = object({
  batch_id: Id,
  revision: Revision,
  supported: Type.Boolean(),
  capability: Type.Union([capability, Type.Null()]),
  lots: Type.Array(
    object({ lot_id: Id, reviewed: Type.Boolean(), issues: Type.Array(ManualIssue) }),
  ),
  runs: Type.Array(ManualRun),
  preparations: Type.Array(ManualPreview),
  preparations_truncated: Type.Boolean(),
  cursor,
})
export const ManualActivity = object({
  runs: Type.Array(object({ batch_id: Id, run_id: Id, state: ManualRun.properties.state })),
  truncated: Type.Boolean(),
})
export const manualSchemas = {
  ManualScope,
  ManualPrepareScope,
  ManualIssue,
  ManualEffect,
  ManualStockDetails,
  ManualEvidenceArchive,
  ManualPreview,
  ManualAttachment,
  ManualPartAttachment,
  ManualMediaEvidence,
  ManualPreparationResult,
  PreparationIssuePage,
  ManualReviewResult,
  ManualAccepted,
  ManualRunCommand,
  EffectAnswer,
  ManualRecoveryCommand,
  ManualRun,
  ManualWorkspace,
  ManualActivity,
}
export type ManualScopeDto = Static<typeof ManualScope>
export type ManualPrepareScopeDto = Static<typeof ManualPrepareScope>
export type ManualRunCommandDto = Static<typeof ManualRunCommand>
export type ManualRecoveryCommandDto = Static<typeof ManualRecoveryCommand>
export type EffectAnswerDto = Static<typeof EffectAnswer>
export type ManualIssueDto = Static<typeof ManualIssue>
export type ManualStockDetailsDto = Static<typeof ManualStockDetails>
export type ManualEffectDto = Static<typeof ManualEffect>
export type ManualEvidenceArchiveDto = Static<typeof ManualEvidenceArchive>
export type ManualPreviewDto = Static<typeof ManualPreview>
export type ManualPreparationResultDto = Static<typeof ManualPreparationResult>
export type ManualRunDto = Static<typeof ManualRun>
export type ManualWorkspaceDto = Static<typeof ManualWorkspace>

export type ManualAttachmentDto = Static<typeof ManualAttachment>
export type ManualMediaEvidenceDto = Static<typeof ManualMediaEvidence>
export type ManualAcceptedDto = Static<typeof ManualAccepted>
export type ManualReviewResultDto = Static<typeof ManualReviewResult>
export type ManualActivityDto = Static<typeof ManualActivity>

export type ManualPartAttachmentDto = Static<typeof ManualPartAttachment>
