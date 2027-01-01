import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { Id, Revision } from './scalars.ts'
import { MatchWork } from './match.ts'

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

const choice = <const T extends readonly string[]>(values: T) =>
  Type.Union(values.map((value) => Type.Literal(value)))

const count = Type.Integer({ minimum: 0, maximum: 100000 })

/**
 * A step's open work, and its jobs by state: `waiting` jobs wait for the operator, `queued` ones
 * for a slot. `ready_lots` counts live lots with a ready job at the step.
 */
const stepWork = object({
  questions: count,
  failed: count,
  jobs: count,
  ready: count,
  running: count,
  waiting: count,
  queued: count,
  ready_lots: count,
})

/** Bounds the panel; counts stay exact when items are truncated. */
export const MAX_ATTENTION_ITEMS = 200

export const AttentionGroup = choice([
  'question',
  'problem',
  'failed_job',
  'changed_lot',
  'decision',
  'result',
])

export const AttentionTab = choice(['processing', 'review', 'changes'])

/** One open thing in the batch, linked to the screen that owns it. */
export const AttentionItem = object({
  key: Type.String({ minLength: 1, maxLength: 128 }),
  group: AttentionGroup,
  tab: AttentionTab,
  title: Type.String({ minLength: 1, maxLength: 2048 }),
  detail: Type.Union([Type.String({ minLength: 1, maxLength: 2048 }), Type.Null()]),
  /** Question items only: each step's answer kind and the agent's assumption. */
  question: Type.Optional(
    object({
      steps: Type.Array(
        object({
          kind: Type.Union([Type.Literal('choice'), Type.Literal('number'), Type.Literal('text')]),
          /** Choice steps: how many options the agent offered. */
          options: Type.Optional(Type.Integer({ minimum: 2, maximum: 6 })),
          assumption: Type.String({ minLength: 1, maxLength: 2048 }),
        }),
        { minItems: 1, maxItems: 4 },
      ),
    }),
  ),
  /**
   * An in-app hash route under the batch, without the leading `#`. `settle` names what the operator
   * settles on the lot, which Review opens it at.
   */
  route: Type.String({
    maxLength: 512,
    pattern:
      '^[0-9a-f-]{36}/(processing|review|changes)(/([A-Za-z0-9_-]|%[0-9A-F]{2})+)*(\\?settle=problem)?$',
  }),
})

/** Tab counts and need-you items projected together, so badges and the panel agree. */
export const BatchAttention = object({
  batch_id: Id,
  revision: Revision,
  processing: object({
    questions: count,
    failed: count,
    running: count,
    /** The batch's live lots, which a lot step's `ready_lots` is counted against. */
    lots: count,
    /** The batch's agents are paused. */
    paused: Type.Boolean(),
    /** The batch is archived: its agents can't resume until it is restored. */
    batch_archived: Type.Optional(Type.Literal(true)),
    /** A batch's Match step: its open questions and lots being searched. */
    match: Type.Optional(object({ questions: count, searching: count })),
    /** The same batch's Match work as the header read counts it, for the activity popover. */
    match_work: Type.Optional(MatchWork),
    /** Exact per step, since the item list can be truncated. */
    steps: object({
      examine: stepWork,
      research: stepWork,
      images: stepWork,
    }),
  }),
  /**
   * `records` is every record Review › Records lists, for its sub-tab's total. `needs_answer` is the
   * lots Review's Needs answer filter shows: not excluded, with an open question on the lot or its Part.
   */
  review: object({
    to_check: count,
    changed_after_review: count,
    needs_answer: count,
    to_decide: count,
    records: count,
  }),
  /**
   * `runs` is every import run Changes › Added lists. `failed`, `uncertain` and `to_queue` count
   * those that need the operator, each run once.
   */
  changes: object({
    ready: count,
    failed: count,
    uncertain: count,
    /** Approved, but never queued. */
    to_queue: Type.Optional(count),
    runs: count,
  }),
  items: Type.Array(AttentionItem, { maxItems: MAX_ATTENTION_ITEMS }),
  items_truncated: Type.Boolean(),
})

export const attentionSchemas = { AttentionItem, BatchAttention }

export type AttentionItemDto = Static<typeof AttentionItem>
export type BatchAttentionDto = Static<typeof BatchAttention>
