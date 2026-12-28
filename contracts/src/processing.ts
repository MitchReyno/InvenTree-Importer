import { Type, type Static, type TProperties, type TSchema } from '@sinclair/typebox'
import { ASKING_FIELDS, AskingFieldName } from './asking-fields.ts'
import { CursorSequence, Digest, Id, IsoTime, Quantity, Revision } from './scalars.ts'
import { CaptureDefaults, CaptureSnapshot } from './capture.ts'
import { CategoryCheck } from './category-check.ts'
import { captureTags } from './capture-primitives.ts'
import { AgentSelection } from './agent-selection.ts'
import { mappedReference } from './effects.ts'
import { Confidence, ValueSourceReference, valueEvidence } from './value-evidence.ts'
import { MediaLitViewRecipe, MediaViewGeometry, MediaViewMarks } from './media.ts'
import { StepInstructionsText } from './step-instructions.ts'
import { SessionContinuation } from './session-continuation.ts'
import { START_FRESH_REFUSALS } from './start-fresh-refusals.ts'

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

const text = Type.String({ minLength: 1, maxLength: 2048 })
const lotStages = ['research', 'images', 'inventory'] as const
/** The stages a start command may name: a lot's own. */
export const ProcessingStage = Type.Union(lotStages.map((stage) => Type.Literal(stage)))
/** Every stage a job has: the batch's Examine lead and a lot's stages. */
export const ProcessingStageV2 = Type.Union(
  (['examine', ...lotStages] as const).map((stage) => Type.Literal(stage)),
)
export const ProcessingState = Type.Union(
  (
    [
      // A `/7` lot job queued for a lot group: no attempt until a claim takes it.
      'unclaimed',
      'queued',
      'running',
      'waiting_for_user',
      'waiting_for_login',
      'waiting_for_capacity',
      'ready',
      'failed',
      'cancelled',
      'superseded',
      'interrupted',
    ] as const
  ).map((state) => Type.Literal(state)),
)
/** A session's lifecycle state; sessions.ts re-exports it with the session contracts. */
export const SessionState = Type.Union(
  (
    [
      'queued',
      'running',
      'waiting_input',
      'finished',
      'cancelling',
      'cancelled',
      'interrupted',
      'failed',
      'waiting_for_login',
      'waiting_for_capacity',
      'resume_unavailable',
    ] as const
  ).map((state) => Type.Literal(state)),
)
export const ProcessingStart = object({
  schema_version: Type.Literal('bench-intake-processing/1'),
  expected_capture_revision: Revision,
  subject_ids: Type.Array(Id, { minItems: 1, maxItems: 20, uniqueItems: true }),
  stages: Type.Array(ProcessingStage, { minItems: 1, maxItems: 3, uniqueItems: true }),
})
/** The lot or shared Part an input is about, and the Part a lot is linked to. */
const inputSubject = Type.Union([
  CaptureSnapshot.properties.lots.items,
  CaptureSnapshot.properties.parts.items,
])
const inputLinkedPart = Type.Union([CaptureSnapshot.properties.parts.items, Type.Null()])
/** The fields every session input shares; `/7` adds to them (`stage-input.ts`). */
export const inputV6Shared = {
  schema_version: Type.Literal('bench-intake-input/6'),
  batch_id: Id,
  source_id: Id,
  capture_revision: Revision,
  defaults: CaptureDefaults,
  notes: Type.Array(CaptureSnapshot.properties.notes.items, { maxItems: 1000 }),
  observations: CaptureSnapshot.properties.observations,
  instruction_sha256: Digest,
  media: object({ manifest: Type.String({ minLength: 1, maxLength: 245760 }), sha256: Digest }),
  /** Proposals a successor started from; later revisions arrive as inbox items. */
  pinned_proposal_ids: Type.Array(Id, { maxItems: 16, uniqueItems: true }),
  /** Web settings sealed at queue time; both off for a profile without web access. */
  web: object({
    public_pages: Type.Boolean(),
    prefer_datasheets: Type.Boolean(),
  }),
  /** The saved Part description style, sealed at queue time; absent when none was saved. */
  part_description_style: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
  /**
   * The operator's saved instructions for this input's step, sealed at queue time; absent when
   * none were saved, for a step that takes none, and on earlier attempts.
   */
  stage_instructions: Type.Optional(StepInstructionsText),
}
/** Every `/6` profile seals the same tool profile, which has no web tools. */
const sessionTools = Type.Literal('native-session-tools/1')
const inputV6Profiles = [
  {
    profile_id: Type.Literal('native-agent/2'),
    instruction_version: Type.Literal('native-agent/2'),
    tool_profile_version: sessionTools,
    agent: AgentSelection,
    settings_revision: Revision,
  },
  {
    profile_id: Type.Literal('shared-vm-agent/1'),
    instruction_version: Type.Literal('shared-vm-agent/1'),
    tool_profile_version: sessionTools,
    agent: AgentSelection,
    settings_revision: Revision,
  },
  {
    profile_id: Type.Literal('synthetic-session/1'),
    instruction_version: Type.Literal('synthetic-session/1'),
    tool_profile_version: sessionTools,
    agent: Type.Null(),
    settings_revision: Type.Null(),
  },
]
/** The lead's and a lot session's scope fields, as `/6` seals them. */
export const inputV6Scopes = [
  {
    stage: Type.Literal('examine'),
    subject_id: Type.Null(),
    subject: Type.Null(),
    linked_part: Type.Null(),
  },
  {
    stage: Type.Union(lotStages.map((stage) => Type.Literal(stage))),
    subject_id: Id,
    subject: inputSubject,
    linked_part: inputLinkedPart,
  },
]
/** A session's opening manifest: the batch-level Examine lead session, or one per-lot session. */
export const ProcessingInputV6 = Type.Union(
  inputV6Profiles.flatMap((profile) =>
    inputV6Scopes.map((scope) => object({ ...inputV6Shared, ...profile, ...scope })),
  ),
)
export const ProcessingCommandV5 = object({
  schema_version: Type.Literal('bench-intake-processing-command/5'),
  job_id: Id,
  attempt_id: Id,
  input_id: Id,
  input_sha256: Digest,
  profile_id: Type.Union([
    Type.Literal('native-agent/2'),
    Type.Literal('native-agent/3'),
    Type.Literal('shared-vm-agent/1'),
    Type.Literal('shared-vm-agent/4'),
    Type.Literal('synthetic-session/1'),
  ]),
  handler_version: Type.Literal('processing/5'),
  command_id: Id,
})
export const ProcessingCancellation = object({
  expected_revision: Revision,
  /** Absent only for an unclaimed lot job, which has no attempt yet. */
  attempt_id: Type.Optional(Id),
})
export const ProcessingMediaSource = object({
  kind: Type.Literal('media_version'),
  evidence_id: Id,
  version_id: Id,
  sha256: Digest,
})
export type ProcessingMediaSourceDto = Static<typeof ProcessingMediaSource>

export const ProcessingSource = Type.Union([
  object({ kind: Type.Literal('note'), note_id: Id, text_sha256: Digest }),
  ProcessingMediaSource,
])
export const ProcessingField = Type.Union(
  (['markings', 'identity', 'quantity', 'research', 'images'] as const).map((field) =>
    Type.Literal(field),
  ),
)
export const ProcessingFields = Type.Array(ProcessingField, {
  minItems: 1,
  maxItems: 5,
  uniqueItems: true,
})

/** A lot's values the operator may give in place of an agent's: its identity and its facts. */
export const LOT_VALUE_FIELDS = [
  'mpn',
  'manufacturer',
  'quantity',
  'packaging',
  'date_code',
  'condition',
] as const
export const LotValueField = Type.Union(LOT_VALUE_FIELDS.map((field) => Type.Literal(field)))
/** The values an output relies on by reference; MPN and manufacturer pin the identity instead. */
export const RELIED_VALUE_FIELDS = ['quantity', 'packaging', 'date_code', 'condition'] as const
export const ReliedValueField = Type.Union(RELIED_VALUE_FIELDS.map((field) => Type.Literal(field)))

/** Agent-chosen step and option IDs: short, stable and readable in the agent's own answers. */
export const QuestionStepId = Type.String({ pattern: '^[a-z0-9][a-z0-9_-]{0,39}$' })
export const QUESTION_MAX_STEPS = 4
export const QUESTION_TITLE_MAX_CHARACTERS = 120
/** One step asks one thing, so its prompt stays one question long. */
export const QUESTION_STEP_PROMPT_MAX_CHARACTERS = 500
export const QUESTION_OPTION_LABEL_MAX_CHARACTERS = 80
export const QUESTION_OPTION_DETAIL_MAX_CHARACTERS = 160

/**
 * Text the operator reads, so it must show something. Blank text is refused, and so is text of only
 * spaces, control or format characters (such as a zero-width space) and combining marks.
 */
function shownText(maxLength: number) {
  return Type.String({ minLength: 1, maxLength, pattern: '[^\\s\\p{C}\\p{Z}\\p{M}]' })
}

export const QuestionOption = object({
  id: QuestionStepId,
  label: shownText(QUESTION_OPTION_LABEL_MAX_CHARACTERS),
  detail: Type.Optional(
    Type.String({ minLength: 1, maxLength: QUESTION_OPTION_DETAIL_MAX_CHARACTERS }),
  ),
})
/** How a step is answered: one of 2–6 options, a lot's quantity, or text. */
export const QuestionStepAnswer = Type.Union([
  object({
    kind: Type.Literal('choice'),
    options: Type.Array(QuestionOption, { minItems: 2, maxItems: 6 }),
    /** Whether "Something else" may be answered in words. */
    other: Type.Boolean(),
  }),
  object({ kind: Type.Literal('number') }),
  object({ kind: Type.Literal('text') }),
])
export const QuestionStep = object({
  id: QuestionStepId,
  prompt: shownText(QUESTION_STEP_PROMPT_MAX_CHARACTERS),
  /** What the agent keeps working on until this step is answered. */
  assumption: shownText(2048),
  answer: QuestionStepAnswer,
})
export const QuestionSteps = Type.Array(QuestionStep, { minItems: 1, maxItems: QUESTION_MAX_STEPS })

export const QUESTION_MAX_FIGURES = 5
export const QUESTION_FIGURE_CAPTION_MAX_CHARACTERS = 80
export const QUESTION_FIGURE_WHY_MAX_CHARACTERS = 200
/** A page of an evidence version the batch holds: a photo, or a page of a PDF. */
export const QuestionFigureSource = object({
  kind: Type.Literal('evidence_page'),
  evidence_id: Id,
  version_id: Id,
  page: Type.Integer({ minimum: 1, maximum: 30 }),
})
/**
 * A picture the agent shows with its question: a view of a delivered page, its marks drawn over
 * it, a caption saying what to look at and why it is shown.
 */
export const QuestionFigure = object({
  source: QuestionFigureSource,
  view: MediaViewGeometry,
  marks: Type.Optional(MediaViewMarks),
  caption: shownText(QUESTION_FIGURE_CAPTION_MAX_CHARACTERS),
  why: shownText(QUESTION_FIGURE_WHY_MAX_CHARACTERS),
})
/** Up to five pictures, in the agent's order, most helpful first. */
export const QuestionFigures = Type.Array(QuestionFigure, {
  minItems: 1,
  maxItems: QUESTION_MAX_FIGURES,
})
export const QuestionTitle = shownText(QUESTION_TITLE_MAX_CHARACTERS)
/** Why the agent asks. */
export const QuestionReason = text
/**
 * One step's answer. A number step takes a quantity or, answered in words, text; every other step
 * takes the value of its own kind.
 */
/** "Something else", answered in the operator's words. */
export const QuestionOtherValue = object({ kind: Type.Literal('choice'), other: text })
export const QuestionNumberValue = object({
  kind: Type.Literal('number'),
  value: Quantity,
  basis: Type.Union([Type.Literal('counted'), Type.Literal('estimated')]),
})
export const QuestionTextValue = object({ kind: Type.Literal('text'), text })
export const QuestionStepValue = Type.Union([
  object({ kind: Type.Literal('choice'), option_id: QuestionStepId }),
  QuestionOtherValue,
  QuestionNumberValue,
  QuestionTextValue,
])
/** An answer to a session question: one value per step, sent together. */
export const ProcessingAnswerV2 = object({
  schema_version: Type.Literal('bench-intake-answer/2'),
  expected_question_revision: Revision,
  expected_capture_revision: Revision,
  attempt_id: Id,
  input_sha256: Digest,
  // An empty list still reaches the stored question, which names the missing step.
  steps: Type.Array(object({ step_id: QuestionStepId, value: QuestionStepValue }), {
    maxItems: QUESTION_MAX_STEPS,
  }),
})
/** The answer the answer route takes: the one version questions are asked in. */
export const ProcessingAnswer = ProcessingAnswerV2
/** One of a lot's values an output used, by the reference that changes only when the value does. */
export const ReliedValue = object({ lot_id: Id, field: ReliedValueField, ref: Digest })
/** What a session proposal relies on; it stays current while every source is current. */
export const ProcessingReliance = object({
  fields: ProcessingFields,
  sources: Type.Array(
    Type.Union([
      ...ProcessingSource.anyOf,
      object({
        kind: Type.Literal('evidence_observation'),
        evidence_observation_id: Id,
        revision: Revision,
      }),
      object({ kind: Type.Literal('observation_set'), lot_id: Id, version: Revision }),
      object({ kind: Type.Literal('inbox_item'), inbox_item_id: Id }),
      object({ kind: Type.Literal('proposal'), proposal_id: Id }),
    ]),
    { minItems: 1, maxItems: 200, uniqueItems: true },
  ),
  /** The lot values a `/7` Research output used, each by the reference its brief gave. */
  values: Type.Optional(
    Type.Array(ReliedValue, {
      minItems: 1,
      maxItems: RELIED_VALUE_FIELDS.length,
      uniqueItems: true,
    }),
  ),
})
const catalogueSources = Type.Array(ProcessingSource, {
  minItems: 1,
  maxItems: 32,
  uniqueItems: true,
})
const catalogueText = Type.String({ minLength: 1, maxLength: 256 })

type ValueSources = typeof catalogueSources | typeof researchValueSources

const catalogueChoice = <M extends 'category' | 'company', S extends ValueSources>(
  model: M,
  sources: S,
) =>
  Type.Union([
    object({
      choice: Type.Literal('existing'),
      reference: mappedReference(model),
      sources,
      ...valueEvidence,
      /** Why this one, and the other choice the step considered. */
      reason: Type.Optional(text),
      alternative: Type.Optional(object({ name: catalogueText, reason: Type.Optional(text) })),
    }),
    object({
      choice: Type.Literal('proposed_new'),
      name: catalogueText,
      reason: text,
      sources,
      ...valueEvidence,
    }),
  ])

/** Other values a value's sources gave, each with its own level and sources. */
const valueAlternatives = <T extends TSchema, S extends ValueSources>(value: T, sources: S) =>
  Type.Optional(
    Type.Array(object({ value, sources, ...valueEvidence }), { minItems: 1, maxItems: 4 }),
  )

const catalogueParameterOf = <S extends ValueSources>(sources: S) =>
  object({
    name: catalogueText,
    value: catalogueText,
    /** Null proposes a new template, or a template not yet mapped to the category. */
    template: Type.Union([mappedReference('parameter_template'), Type.Null()]),
    category_mapping: Type.Union([mappedReference('category_parameter'), Type.Null()]),
    sources,
    ...valueEvidence,
    /** Other values the sources gave for it, each with its own sources. */
    alternatives: valueAlternatives(catalogueText, sources),
    /** Why this value was used over its alternatives. */
    chosen_because: Type.Optional(text),
  })

const catalogueManufacturerOf = <S extends ValueSources>(sources: S) =>
  object({
    company: catalogueChoice('company', sources),
    mpn: catalogueText,
    sources,
    ...valueEvidence,
  })

/**
 * Catalogue values with their sources. Whether a value can enter a Part spec is assessed
 * against target observations; unsupported values stay here and are shown with a reason.
 */
export const CatalogueProposal = object({
  category: Type.Union([catalogueChoice('category', catalogueSources), Type.Null()]),
  parameters: Type.Array(catalogueParameterOf(catalogueSources), { maxItems: 32 }),
  /** The nearest existing Part the step chose not to reuse, and why. */
  not_reused: Type.Optional(
    object({ part: mappedReference('part'), label: catalogueText, reason: text }),
  ),
  /** Templates the category maps that the step found no value for, with why. */
  required_missing: Type.Optional(
    Type.Array(
      object({
        name: catalogueText,
        template: mappedReference('parameter_template'),
        category_mapping: mappedReference('category_parameter'),
        reason: text,
      }),
      { maxItems: 32 },
    ),
  ),
  manufacturer: Type.Union([catalogueManufacturerOf(catalogueSources), Type.Null()]),
  supplier: Type.Union([
    object({
      company: catalogueChoice('company', catalogueSources),
      sku: Type.Union([catalogueText, Type.Null()]),
      price: Type.Union([
        object({ amount: Quantity, currency: Type.String({ pattern: '^[A-Z]{3}$' }) }),
        Type.Null(),
      ]),
      sources: catalogueSources,
      ...valueEvidence,
    }),
    Type.Null(),
  ]),
  description: Type.Union([
    object({ text, sources: catalogueSources, ...valueEvidence }),
    Type.Null(),
  ]),
})
/**
 * A session proposal: a summary bound to its evidence, what it relies on and a structured
 * catalogue block. A quantity is only ever an estimate for a human to accept or correct.
 */
export const ProcessingProposalV5 = object({
  schema_version: Type.Literal('bench-intake-proposal/5'),
  subject_id: Id,
  summary: text,
  sources: Type.Array(ProcessingSource, { minItems: 1, maxItems: 100, uniqueItems: true }),
  quantity: Type.Optional(object({ value: Quantity, status: Type.Literal('estimated') })),
  tags: Type.Optional(captureTags),
  relies_on: ProcessingReliance,
  catalogue: Type.Optional(CatalogueProposal),
})

/** Agent-reported web pages hold no saved copy, so a URL longer than this is refused. */
export const WEB_PAGE_URL_MAX_CHARACTERS = 2048
/**
 * An absolute http(s) URL without whitespace, control characters or credentials: the authority
 * may not contain `@`. `webPageUrlAccepted` adds the parser's checks the pattern can't express.
 */
const WEB_PAGE_URL_PATTERN =
  '^[Hh][Tt][Tt][Pp][Ss]?://[^\\s\\u0000-\\u001f\\u007f/?#@\\\\]+([/?#][^\\s\\u0000-\\u001f\\u007f]*)?(?![\\s\\S])'
const webPageUrlPattern = new RegExp(WEB_PAGE_URL_PATTERN, 'u')

/** A page the agent says it read, such as a datasheet fetched with WebFetch. Never verified. */
export const WebPageSource = object({
  kind: Type.Literal('web_page'),
  url: Type.String({
    minLength: 1,
    maxLength: WEB_PAGE_URL_MAX_CHARACTERS,
    pattern: WEB_PAGE_URL_PATTERN,
  }),
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  /** When the agent says it read the page. */
  read_at: Type.Optional(IsoTime),
})
export type WebPageSourceDto = Static<typeof WebPageSource>

/** True when the URL also parses as an absolute http(s) URL with a host and no credentials. */
export function webPageUrlAccepted(value: string): boolean {
  // JSON Schema's maxLength counts code points, not UTF-16 code units.
  const characters = [...value].length
  if (characters > WEB_PAGE_URL_MAX_CHARACTERS || !webPageUrlPattern.test(value)) {
    return false
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  const webScheme = url.protocol === 'https:' || url.protocol === 'http:'
  const noCredentials = url.username === '' && url.password === ''
  return webScheme && noCredentials && url.hostname !== ''
}

/**
 * `/5` plus agent-reported web pages in its top-level sources only; `relies_on` and catalogue
 * sources still cite delivered evidence.
 */
export const ProcessingProposalV6 = object({
  ...ProcessingProposalV5.properties,
  schema_version: Type.Literal('bench-intake-proposal/6'),
  sources: Type.Array(Type.Union([...ProcessingSource.anyOf, WebPageSource]), {
    minItems: 1,
    maxItems: 100,
    uniqueItems: true,
  }),
})
/** The proposal versions a session may publish. */
export const SessionProposal = Type.Union([ProcessingProposalV5, ProcessingProposalV6])

/**
 * A Research value's sources: delivered evidence, or a web page its own proposal lists among its
 * top-level sources, which the publish check holds it to (CS-5).
 */
const researchValueSources = Type.Array(Type.Union([...ProcessingSource.anyOf, WebPageSource]), {
  minItems: 1,
  maxItems: 32,
  uniqueItems: true,
})

const stageText = Type.String({ minLength: 1, maxLength: 256 })
const stageNote = Type.String({ minLength: 1, maxLength: 512 })
/** A stage output's top-level citations; Research may add agent-reported web pages. */
const stageSources = Type.Array(ProcessingSource, { minItems: 1, maxItems: 100, uniqueItems: true })
const researchSources = Type.Array(Type.Union([...ProcessingSource.anyOf, WebPageSource]), {
  minItems: 1,
  maxItems: 100,
  uniqueItems: true,
})
/** Every typed stage output names its lot, says what it found, cites and relies as `/5` does. */
const stageBase = {
  subject_id: Id,
  summary: text,
  relies_on: ProcessingReliance,
}

/** An identifier a stage read or sourced, which Match may search with. */
export const IdentifierKind = Type.Union(
  (
    [
      'mpn',
      'manufacturer',
      'nsn',
      'ipn',
      'sku',
      'batch_code',
      'house_number',
      'packaging_code',
      'distributor_code',
      'cross_reference',
      'alternate_marking',
    ] as const
  ).map((kind) => Type.Literal(kind)),
)

/**
 * An agent's judgement about existing records, kept apart from Match's search: an alias, a
 * relation to a record, or why something is not the same Part. A key adds to the search.
 */
export const MatchNote = object({
  kind: Type.Union([Type.Literal('alias'), Type.Literal('relation'), Type.Literal('negative')]),
  text: stageNote,
  key: Type.Optional(object({ kind: IdentifierKind, value: stageText })),
  sources: Type.Optional(catalogueSources),
})
const matchNotes = Type.Optional(Type.Array(MatchNote, { minItems: 1, maxItems: 16 }))

const examineMarkings = Type.Array(
  object({
    observation_id: Id,
    text: Type.Array(stageNote, { minItems: 1, maxItems: 32 }),
  }),
  { minItems: 1, maxItems: 100 },
)
const candidateNames = {
  mpn: Type.Optional(stageText),
  manufacturer: Type.Optional(stageText),
  type: Type.Optional(stageText),
  description: Type.Optional(stageText),
}
const makerFound = {
  name: stageText,
  /** The logo set's identifier, when a logo was matched. */
  logo_id: Type.Optional(stageText),
  method: Type.Union(
    (['text', 'logo', 'logo_match', 'inferred'] as const).map((method) => Type.Literal(method)),
  ),
}
const packagingFound = object({
  kind: stageText,
  seal: Type.Union([Type.Literal('sealed'), Type.Literal('opened'), Type.Literal('unknown')]),
})
const nosSignals = Type.Array(stageText, { minItems: 1, maxItems: 8 })
const nsnText = Type.String({ pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{3}-[0-9]{4}$' })

/** A value's own sources: entries of its proposal's `relies_on.sources`, named by reference. */
const valueSources = Type.Array(ValueSourceReference, {
  minItems: 1,
  maxItems: 32,
  uniqueItems: true,
})

/**
 * What the app asks the operator about a doubtful field: the prompt, pictures showing what is in
 * doubt, and whether a typed answer makes sense. The values to choose from are the field's own.
 */
export const FieldQuestionMaterial = object({
  prompt: shownText(QUESTION_STEP_PROMPT_MAX_CHARACTERS),
  figures: Type.Optional(QuestionFigures),
  free_text: Type.Boolean(),
})

/** What Match searches with: Examine's identity of one lot, each value with its level and sources. */
export const ExamineIdentityV2 = object({
  schema_version: Type.Literal('examine-identity/2'),
  ...stageBase,
  sources: stageSources,
  markings: examineMarkings,
  /** Most likely first. */
  candidates: Type.Array(
    object({
      ...candidateNames,
      confidence: Confidence,
      reason: Type.Optional(stageNote),
      sources: valueSources,
    }),
    { maxItems: 8 },
  ),
  // TODO(#1338): no reason, though the Examine pack asks for one when the maker is inferred.
  maker: Type.Optional(object({ ...makerFound, confidence: Confidence, sources: valueSources })),
  nsn: Type.Optional(object({ value: nsnText, confidence: Confidence, sources: valueSources })),
  /** The MPN or manufacturer Examine looked for and could not read, with why. */
  undetermined: Type.Optional(
    Type.Object(
      {
        mpn: Type.Optional(object({ why: stageNote })),
        manufacturer: Type.Optional(object({ why: stageNote })),
      },
      { additionalProperties: false, minProperties: 1 },
    ),
  ),
  /** What to ask the operator about a doubtful MPN or manufacturer. */
  questions: Type.Optional(
    Type.Object(
      {
        mpn: Type.Optional(FieldQuestionMaterial),
        manufacturer: Type.Optional(FieldQuestionMaterial),
      },
      { additionalProperties: false, minProperties: 1 },
    ),
  ),
  match_notes: matchNotes,
})

/** A field Examine looked for and could not read, with why. */
const undetermined = object({
  determined: Type.Literal(false),
  why: stageNote,
  question: Type.Optional(FieldQuestionMaterial),
})

/** Other values the field's sources gave, each with its level and the sources that gave it. */
const factAlternatives = <T extends TSchema>(value: T) =>
  Type.Optional(
    Type.Array(object({ value, confidence: Confidence, sources: valueSources }), {
      minItems: 1,
      maxItems: 4,
    }),
  )

/** One of a lot's facts: a value with its level and, optionally, its sources; or not determined. */
const fact = <T extends TSchema>(value: T) =>
  Type.Union([
    object({
      value,
      confidence: Confidence,
      sources: Type.Optional(valueSources),
      alternatives: factAlternatives(value),
      why: Type.Optional(stageNote),
      question: Type.Optional(FieldQuestionMaterial),
    }),
    undetermined,
  ])

const FACT_FIELDS = ['quantity', 'packaging', 'date_code', 'condition', 'nos_signals'] as const

/**
 * The rest of a lot's fields, apart from its identity. A field left out is not recorded yet, so
 * each record repeats every field recorded before. A quantity is an estimate with its basis.
 */
export const ExamineFactsV1 = Type.Object(
  {
    schema_version: Type.Literal('examine-facts/1'),
    ...stageBase,
    sources: stageSources,
    quantity: Type.Optional(
      Type.Union([
        object({
          value: Quantity,
          basis: stageNote,
          confidence: Confidence,
          sources: valueSources,
          alternatives: factAlternatives(Quantity),
          why: Type.Optional(stageNote),
          question: Type.Optional(FieldQuestionMaterial),
        }),
        undetermined,
      ]),
    ),
    packaging: Type.Optional(fact(packagingFound)),
    date_code: Type.Optional(fact(stageText)),
    condition: Type.Optional(fact(stageText)),
    nos_signals: Type.Optional(fact(nosSignals)),
  },
  {
    additionalProperties: false,
    // A record with no field would replace the lot's facts with nothing.
    anyOf: FACT_FIELDS.map((field) => ({ required: [field], properties: { [field]: true } })),
  },
)

/**
 * Research's identity amendment: the canonical MPN, the manufacturer and every alias it sourced,
 * in identify mode or any later one. An unresolved amendment says what it tried.
 */
/** An identity value's level and sources, beside the value Match reads as text. */
const identityEvidence = object({ confidence: Confidence, sources: researchValueSources })

const researchIdentityProperties = {
  schema_version: Type.Literal('research-identity/1'),
  ...stageBase,
  sources: researchSources,
  resolution: Type.Union([Type.Literal('resolved'), Type.Literal('unresolved')]),
  mpn: Type.Optional(stageText),
  /** The MPN's level and sources; present exactly when the MPN is. */
  mpn_evidence: Type.Optional(identityEvidence),
  manufacturer: Type.Optional(stageText),
  /** The manufacturer's level and sources; present exactly when the manufacturer is. */
  manufacturer_evidence: Type.Optional(identityEvidence),
  aliases: Type.Optional(
    Type.Array(
      object({
        value: stageText,
        kind: IdentifierKind,
        sources: researchValueSources,
        confidence: Confidence,
      }),
      { minItems: 1, maxItems: 32 },
    ),
  ),
  cross_references: Type.Optional(
    Type.Array(
      object({
        mpn: stageText,
        manufacturer: Type.Optional(stageText),
        relation: Type.Union([
          Type.Literal('equivalent'),
          Type.Literal('replacement'),
          Type.Literal('similar'),
        ]),
        sources: researchValueSources,
        confidence: Confidence,
      }),
      { minItems: 1, maxItems: 16 },
    ),
  ),
  tried: Type.Optional(Type.Array(stageNote, { minItems: 1, maxItems: 16 })),
  match_notes: matchNotes,
}
/** Research's identity amendment, with each value's evidence required beside it. */
export const ResearchIdentityV1 = Type.Object(researchIdentityProperties, {
  additionalProperties: false,
  dependentRequired: {
    mpn: ['mpn_evidence'],
    mpn_evidence: ['mpn'],
    manufacturer: ['manufacturer_evidence'],
    manufacturer_evidence: ['manufacturer'],
  },
})

const sourcedText = object({
  text: stageText,
  sources: researchValueSources,
  ...valueEvidence,
  alternatives: valueAlternatives(stageText, researchValueSources),
})
const catalogueParameter = catalogueParameterOf(researchValueSources)

/**
 * Research's Part values, each with its level and sources: what a new Part needs in full mode, or
 * only the fields gaps mode names. A value may cite a web page the proposal lists.
 */
export const ResearchV1 = object({
  schema_version: Type.Literal('research/1'),
  ...stageBase,
  sources: researchSources,
  category: Type.Optional(catalogueChoice('category', researchValueSources)),
  name: Type.Optional(sourcedText),
  type: Type.Optional(sourcedText),
  manufacturer: Type.Optional(
    object({
      ...catalogueManufacturerOf(researchValueSources).properties,
      /** Other part numbers its sources gave. */
      alternatives: valueAlternatives(catalogueText, researchValueSources),
    }),
  ),
  description: Type.Optional(
    object({
      text,
      sources: researchValueSources,
      ...valueEvidence,
      alternatives: valueAlternatives(text, researchValueSources),
    }),
  ),
  parameters: Type.Optional(
    Type.Array(
      object({
        ...catalogueParameter.properties,
        /** Datasheet pages the value was read on. */
        pages: Type.Optional(
          Type.Array(Type.Integer({ minimum: 1, maximum: 10000 }), { minItems: 1, maxItems: 16 }),
        ),
      }),
      { minItems: 1, maxItems: 32 },
    ),
  ),
  datasheet: Type.Optional(
    object({
      url: Type.Optional(WebPageSource.properties.url),
      /** A retained PDF of the batch, when the datasheet is one. */
      version: Type.Optional(ProcessingMediaSource),
      pages: Type.Optional(
        Type.Array(Type.Integer({ minimum: 1, maximum: 10000 }), { minItems: 1, maxItems: 32 }),
      ),
      sources: researchValueSources,
    }),
  ),
  notes: Type.Optional(
    Type.Array(
      object({
        record: Type.Union([Type.Literal('part'), Type.Literal('stock'), Type.Literal('lot')]),
        text,
      }),
      { minItems: 1, maxItems: 16 },
    ),
  ),
  conflicts: Type.Optional(
    Type.Array(
      object({
        field: stageText,
        values: Type.Array(stageText, { minItems: 2, maxItems: 4 }),
        note: Type.Optional(stageNote),
        sources: researchValueSources,
      }),
      { minItems: 1, maxItems: 16 },
    ),
  ),
  /** What the target's configuration lacks for this Part, such as a missing category. */
  config_gaps: Type.Optional(
    Type.Array(
      object({
        kind: Type.Union([
          Type.Literal('category'),
          Type.Literal('parameter_template'),
          Type.Literal('company'),
        ]),
        name: stageText,
        reason: stageNote,
      }),
      { minItems: 1, maxItems: 16 },
    ),
  ),
  match_notes: matchNotes,
})

/** Images' crop recipes: the Part image, stock images and extras, each over one original. */
export const ImagesV1 = object({
  schema_version: Type.Literal('images/1'),
  ...stageBase,
  sources: stageSources,
  images: Type.Array(
    object({
      role: Type.Union([
        Type.Literal('part_image'),
        Type.Literal('stock_image'),
        Type.Literal('extra'),
      ]),
      /** Recipe `/2` has no marks field, so no Images output can carry marks. */
      recipe: MediaLitViewRecipe,
      flags: Type.Optional(Type.Array(stageText, { minItems: 1, maxItems: 8 })),
    }),
    { minItems: 1, maxItems: 10 },
  ),
})

/** The typed outputs of `/7` stage sessions. */
export const StageProposal = Type.Union([
  ExamineIdentityV2,
  ExamineFactsV1,
  ResearchIdentityV1,
  ResearchV1,
  ImagesV1,
])
/** What `propose` publishes in a `/7` session; Images publishes with its own tool. */
export const StagePublishedProposal = Type.Union([
  ExamineIdentityV2,
  ExamineFactsV1,
  ResearchIdentityV1,
  ResearchV1,
])
/** Every proposal a session has published and its readers decode, whatever its input. */
export const RetainedSessionProposal = Type.Union([
  ...SessionProposal.anyOf,
  ...StageProposal.anyOf,
])
/** Every retained proposal version, as Processing shows it; each producer's envelope narrows it. */
export const ProcessingProposal = Type.Union([
  ProcessingProposalV5,
  ProcessingProposalV6,
  ...StageProposal.anyOf,
])

export const ProcessingBlocker = Type.Union([
  Type.Literal('media_not_ready'),
  Type.Literal('media_input_capacity'),
  Type.Literal('worker_version_conflict'),
  // Only for an unclaimed lot: no session takes its inputs until the operator changes them.
  Type.Literal('unsupported_processing_input'),
  Type.Literal('retained_evidence_required'),
])

/** What an answer changed in capture: a lot's quantity, a note, or both. */
export const AnswerEffect = Type.Union([
  object({
    kind: Type.Literal('quantity'),
    lot_id: Id,
    value: Quantity,
    basis: Type.Union([Type.Literal('counted'), Type.Literal('estimated')]),
  }),
  object({ kind: Type.Literal('note'), subject_id: Type.Union([Id, Type.Null()]) }),
])
/** An answer summary's prompt and value text keep at most this many code points each. */
export const ANSWER_SUMMARY_TEXT_MAX_CHARACTERS = 200
/** One question's full answer summary, as canonical UTF-8 JSON, escapes included. */
export const MAX_ANSWER_SUMMARY_BYTES = 1024
/**
 * Whether the asking session has acknowledged the answer's inbox item. `read_at` is null while it
 * waits, and for an answer acknowledged before read times were kept.
 */
export const AnswerDelivery = object({
  state: Type.Union([Type.Literal('waiting'), Type.Literal('read')]),
  read_at: Type.Union([IsoTime, Type.Null()]),
})
const summaryText = Type.String({ maxLength: ANSWER_SUMMARY_TEXT_MAX_CHARACTERS })
/**
 * An answered question's answer: in full, or, when the snapshot has no room for its values, only
 * its time and delivery. `delivery` is absent when the answer has no inbox item.
 */
export const ProcessingAnswerSummary = Type.Union([
  object({
    answer_id: Id,
    answered_at: IsoTime,
    values: Type.Array(
      object({
        step_id: QuestionStepId,
        prompt: summaryText,
        text: summaryText,
        /** The value's text was cut; the full answer stays in the session history. */
        truncated: Type.Boolean(),
      }),
      { minItems: 1, maxItems: QUESTION_MAX_STEPS },
    ),
    effects: Type.Array(AnswerEffect, { maxItems: 2 }),
    delivery: Type.Optional(AnswerDelivery),
  }),
  object({
    answered_at: IsoTime,
    values_omitted: Type.Literal(true),
    delivery: Type.Optional(AnswerDelivery),
  }),
])

const questionBase = {
  id: Id,
  job_id: Id,
  attempt_id: Id,
  input_sha256: Digest,
  revision: Revision,
  state: Type.Union([Type.Literal('open'), Type.Literal('answered'), Type.Literal('superseded')]),
  /** A lead-session question about the whole batch has a null subject. */
  subject_id: Type.Union([Id, Type.Null()]),
  /** When the question was asked; absent for questions retained before the time was kept. */
  asked_at: Type.Optional(IsoTime),
  /** An answered question's answer, while the snapshot has room for it. */
  answer: Type.Optional(ProcessingAnswerSummary),
  /** Whether the job's session history read would serve it now, whatever profile asked this. */
  session_history: Type.Optional(Type.Boolean()),
  /** The later question of the same job that named this one as the question it replaces. */
  replaced_by: Type.Optional(Id),
  /** The lot can't be approved while this question is open. */
  blocks_approval: Type.Optional(Type.Literal(true)),
}
/**
 * A question's picture as the read shows it. `ready` pictures are served by the figure route;
 * `preparing` is still being rendered, `failed` couldn't be made and `removed` names a photo
 * removed from Capture. The page size lets the larger view outline the region on the whole page.
 */
export const ProcessingQuestionFigure = object({
  ...QuestionFigure.properties,
  state: Type.Union(
    (['ready', 'preparing', 'failed', 'removed'] as const).map((state) => Type.Literal(state)),
  ),
  evidence_label: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  /** Whether the source is a document (a PDF), whose pictures carry a page badge. */
  document: Type.Boolean(),
  page_width: Type.Integer({ minimum: 1 }),
  page_height: Type.Integer({ minimum: 1 }),
})
/** A session question: its steps carry their own prompts, answer kinds and assumptions. */
export const ProcessingQuestionV2 = object({
  ...questionBase,
  schema_version: Type.Literal('bench-intake-question/2'),
  fields: ProcessingFields,
  title: Type.Optional(QuestionTitle),
  reason: QuestionReason,
  steps: QuestionSteps,
  figures: Type.Optional(
    Type.Array(ProcessingQuestionFigure, { minItems: 1, maxItems: QUESTION_MAX_FIGURES }),
  ),
})
/** A question as the Processing read sends it: the one version questions are asked in. */
export const ProcessingQuestion = ProcessingQuestionV2

/** Orders questions oldest first; a question retained before its time was kept comes last. */
export function oldestQuestionFirst(a: { asked_at?: string }, b: { asked_at?: string }): number {
  if (a.asked_at === b.asked_at) {
    return 0
  }
  if (!a.asked_at) {
    return 1
  }
  if (!b.asked_at) {
    return -1
  }
  return Date.parse(a.asked_at) - Date.parse(b.asked_at)
}

export const STATUS_LINE_MAX_CHARACTERS = 120
/** One status line: no line breaks, at most 120 characters. */
export const statusLine = Type.String({
  minLength: 1,
  maxLength: STATUS_LINE_MAX_CHARACTERS,
  pattern: '^[^\\r\\n\\u2028\\u2029]*$',
})
/** Why a session proposal is no longer current. */
export const ProposalStaleReason = Type.Union(
  (
    [
      'source_superseded',
      'evidence_removed',
      'answer_received',
      'operator_correction',
      'lot_regrouped',
      'subject_retired',
    ] as const
  ).map((reason) => Type.Literal(reason)),
)
/** Every refusal Start fresh makes before its first write, in the order it checks them. */
/**
 * Whether Start fresh would be accepted now, from a read-only run of the command's checks. The
 * command stays authoritative and checks again; agent settings are not on a batch's event stream.
 */
/**
 * The agent-settings revision a decision used, or null when it was made without reading settings.
 * Absent from older servers.
 */
const settingsRevision = {
  settings_revision: Type.Optional(Type.Union([CursorSequence, Type.Null()])),
}
export const StartFreshEligibility = Type.Union([
  object({ allowed: Type.Literal(true), ...settingsRevision }),
  object({
    allowed: Type.Literal(false),
    reason: Type.Union(START_FRESH_REFUSALS.map((code) => Type.Literal(code))),
    ...settingsRevision,
  }),
])
export type StartFreshEligibilityDto = Static<typeof StartFreshEligibility>
export const ProcessingJob = object({
  id: Id,
  /** Null only for the batch-level Examine lead job. */
  subject_id: Type.Union([Id, Type.Null()]),
  stage: ProcessingStageV2,
  revision: Revision,
  state: ProcessingState,
  /** The attempt fields are absent only while a lot waits for a session (`unclaimed`). */
  // TODO(#449): a claimed job missing one of these still passes; split the two shapes.
  attempt_id: Type.Optional(Id),
  input_sha256: Type.Optional(Digest),
  attempt_number: Type.Optional(Revision),
  qualification: Type.Optional(
    Type.Union([Type.Literal('fixture_only'), Type.Literal('native_unverified')]),
  ),
  can_cancel: Type.Optional(Type.Boolean()),
  blocked_code: Type.Optional(ProcessingBlocker),
  /**
   * The job waits for the operator but its attempt doesn't: a lot group member left waiting when
   * its group's turn ended, for Match or for its automatic continuation. It is queued, not asking.
   */
  parked: Type.Optional(Type.Literal(true)),
  /** Present for session profiles: the state of the job's latest session. */
  session_state: Type.Optional(SessionState),
  /** Session profiles only: how the job's session continues. */
  continuation: Type.Optional(SessionContinuation),
  /** The latest session's newest status line, when it has posted one. */
  latest_status: Type.Optional(
    object({
      text: statusLine,
      at: Type.String({ maxLength: 40 }),
      /** The line's outbox sequence, comparable only within its attempt. */
      seq: Type.Optional(CursorSequence),
    }),
  ),
  /** Session profiles only: whether Start fresh would be accepted for this job now. */
  start_fresh: Type.Optional(StartFreshEligibility),
  /**
   * Session profiles only: how many sessions before its current attempt the job took part in, as
   * its session page lists them. A lot group numbers its attempts on its anchor lot, so
   * `attempt_number` can't say this for its other lots.
   */
  earlier_sessions: Type.Optional(Type.Integer({ minimum: 0 })),
  /** Session profiles only: whether the job's current attempt takes a chat message now. */
  chat_eligible: Type.Optional(Type.Boolean()),
  proposals: Type.Array(
    object({
      id: Id,
      message_id: Id,
      value: ProcessingProposal,
      /** Research's new category only; absent on one published before this was recorded. */
      category_check: Type.Optional(CategoryCheck),
      /**
       * Session proposals only. Stale when a source it relies on changed; provisional while a
       * question about one of its fields is open.
       */
      currentness: Type.Optional(
        Type.Union([
          object({ state: Type.Literal('current') }),
          object({ state: Type.Literal('provisional') }),
          object({
            state: Type.Literal('stale'),
            reason: ProposalStaleReason,
          }),
        ]),
      ),
    }),
    { maxItems: 100 },
  ),
  questions: Type.Array(ProcessingQuestion, { maxItems: 100 }),
})
export { ASKING_FIELDS, AskingFieldName, type AskingField } from './asking-fields.ts'

/** A typed stock-field answer; the stock field's own limit is checked when it is applied. */
export const FIELD_ANSWER_TEXT_MAX_CHARACTERS = 200

/** At most the agent's value and seven alternatives are named as what the agent read. */
export const FIELD_QUESTION_READ_AS_MAX_ENTRIES = 8
export const FIELD_QUESTION_READ_AS_MAX_CHARACTERS = 80

/**
 * A field question's picture, with the Examine record and the place in its material that the figure
 * route serves it by: a removed photo's figure is left out, so its place in the list isn't enough.
 */
export const FieldQuestionFigure = object({
  ...ProcessingQuestionFigure.properties,
  proposal_id: Id,
  index: Type.Integer({ minimum: 1, maximum: QUESTION_MAX_FIGURES }),
})

/**
 * A question the app works out from a doubtful field each time it is read; nothing stores it.
 * `basis` is opaque: the client echoes it with the answer, and the server refuses an answer whose
 * basis no longer matches the field.
 */
export const FieldQuestion = object({
  lot_id: Id,
  field: AskingFieldName,
  prompt: Type.String({ minLength: 1, maxLength: QUESTION_STEP_PROMPT_MAX_CHARACTERS }),
  /** Values the agent read that the field's edit can't take, so they are named, not offered. */
  read_as: Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: FIELD_QUESTION_READ_AS_MAX_CHARACTERS }), {
      minItems: 1,
      maxItems: FIELD_QUESTION_READ_AS_MAX_ENTRIES,
    }),
  ),
  step: QuestionStep,
  figures: Type.Optional(
    Type.Array(FieldQuestionFigure, { minItems: 1, maxItems: QUESTION_MAX_FIGURES }),
  ),
  /**
   * On an MPN or manufacturer question, the values Review's identity edit is prefilled with: each
   * step option's in full, since a label is shortened and may read "Keep …", an MPN's with the
   * manufacturer read beside it, if any; and the agent's current MPN and manufacturer, whether or
   * not each is asked.
   */
  identity: Type.Optional(
    object({
      options: Type.Array(object({ value: stageText, manufacturer: Type.Optional(stageText) }), {
        maxItems: 6,
      }),
      mpn: Type.Optional(stageText),
      manufacturer: Type.Optional(stageText),
    }),
  ),
  basis: Digest,
})

/** The fields answered by the field-answer route; MPN and manufacturer are answered in Review. */
export const ANSWERED_FIELDS = ['quantity', 'packaging', 'date_code', 'condition'] as const

/**
 * The operator's answer to a quantity or stock-field question: the option they chose, which stands
 * for the value at its index in the field's model, or the value they typed. `basis` is echoed from
 * the question as shown, and the answer is refused as changed when the question is no longer it.
 */
export const FieldAnswer = object({
  lot_id: Id,
  field: Type.Union(ANSWERED_FIELDS.map((field) => Type.Literal(field))),
  basis: Digest,
  expected_capture_revision: Revision,
  answer: Type.Union([
    object({ kind: Type.Literal('choice'), option_id: QuestionStepId }),
    object({ kind: Type.Literal('number'), value: Quantity }),
    object({ kind: Type.Literal('text'), text: shownText(FIELD_ANSWER_TEXT_MAX_CHARACTERS) }),
  ]),
})
export type FieldAnswerDto = Static<typeof FieldAnswer>

/** What a `field_question_changed` refusal carries: the lot's questions as they are now. */
export const FieldQuestionChanged = object({
  questions: Type.Array(FieldQuestion, { maxItems: ASKING_FIELDS.length }),
})

export const ProcessingSnapshot = object({
  runner_status: Type.Union([
    Type.Literal('unconfigured'),
    Type.Literal('fixture_only'),
    Type.Literal('native_unverified'),
  ]),
  batch_id: Id,
  capture_revision: Revision,
  jobs: Type.Array(ProcessingJob, { maxItems: 100 }),
  cursor: object({ stream_id: Id, sequence: CursorSequence }),
  /** The batch's agents are paused: its sessions start no new work until resumed. */
  paused: Type.Optional(Type.Literal(true)),
  /** Whether the batch is archived, from the same read as its jobs. */
  archived: Type.Optional(Type.Boolean()),
  /** Present when the batch follows `/7`'s pipeline, whose Match step replaces Inventory. */
  pipeline: Type.Optional(Type.Literal('match')),
})

/** A batch's asked fields, at most one question for each asking field of its hundred lots. */
const MAX_FIELD_QUESTIONS = 100 * ASKING_FIELDS.length

/**
 * A batch's field questions, in a read of their own: they are worked out each time, so they take no
 * room from the agents' retained results or the polled Processing snapshot.
 */
export const FieldQuestions = object({
  batch_id: Id,
  capture_revision: Revision,
  questions: Type.Array(FieldQuestion, { maxItems: MAX_FIELD_QUESTIONS }),
})
export type FieldQuestionsDto = Static<typeof FieldQuestions>
export const ProcessingReceipt = object({
  batch_id: Id,
  job_ids: Type.Array(Id, { minItems: 1, maxItems: 100 }),
  attempt_ids: Type.Array(Id, { minItems: 1, maxItems: 100 }),
})
/**
 * A Start or cancel receipt that may name no attempt: `/7` lot jobs wait unclaimed until a
 * claim groups them, so the jobs it accepted are listed and the attempts that exist, maybe none.
 */
export const ProcessingReceiptV2 = object({
  schema_version: Type.Literal('bench-intake-processing-receipt/2'),
  batch_id: Id,
  job_ids: Type.Array(Id, { minItems: 1, maxItems: 100 }),
  attempt_ids: Type.Array(Id, { maxItems: 100 }),
})
/** What Start, cancel and Start fresh answer: the earlier receipt, or `/2` naming maybe no attempt. */
export const ProcessingCommandReceipt = Type.Union([ProcessingReceipt, ProcessingReceiptV2])
export const ProcessingAnswerReceipt = object({
  answer_id: Id,
  question_id: Id,
  attempt_id: Id,
  capture_revision: Revision,
  command_id: Id,
})
export const ProcessingActivity = object({
  jobs: Type.Array(
    object({
      batch_id: Id,
      job_id: Id,
      attempt_id: Id,
      state: ProcessingState,
      input_current: Type.Boolean(),
      blocked_code: Type.Optional(ProcessingBlocker),
      /**
       * The job waits for the operator but its attempt doesn't: a lot group member left waiting when
       * its group's turn ended, for Match or for its automatic continuation. It is queued, not asking.
       */
      parked: Type.Optional(Type.Literal(true)),
    }),
    { maxItems: 100 },
  ),
  truncated: Type.Boolean(),
})
export const processingSchemas = {
  ProcessingStageV2,
  ProcessingInputV6,
  ProcessingCommandV5,
  ProcessingField,
  ProcessingReliance,
  CatalogueProposal,
  ProcessingProposalV5,
  ProcessingProposalV6,
  SessionProposal,
  ExamineIdentityV2,
  ExamineFactsV1,
  ResearchIdentityV1,
  ResearchV1,
  ImagesV1,
  StageProposal,
  StagePublishedProposal,
  RetainedSessionProposal,
  MatchNote,
  WebPageSource,
  ProcessingSource,
  ProcessingBlocker,
  ProcessingActivity,
  ProcessingStage,
  ProcessingState,
  ProcessingStart,
  ProcessingCancellation,
  ProcessingAnswer,
  ProcessingAnswerV2,
  QuestionStepValue,
  QuestionStep,
  ProcessingProposal,
  ProcessingQuestion,
  ProcessingQuestionV2,
  ProcessingAnswerSummary,
  AnswerDelivery,
  ProcessingJob,
  ProcessingSnapshot,
  ProcessingReceipt,
  ProcessingReceiptV2,
  ProcessingCommandReceipt,
  ProcessingAnswerReceipt,
  FieldQuestion,
  FieldQuestions,
  FieldAnswer,
  FieldQuestionChanged,
}
export type ProcessingStartDto = Static<typeof ProcessingStart>
export type ProcessingCancellationDto = Static<typeof ProcessingCancellation>
export type ProcessingAnswerDto = Static<typeof ProcessingAnswer>
export type ProcessingAnswerV2Dto = Static<typeof ProcessingAnswerV2>
export type QuestionStepDto = Static<typeof QuestionStep>
export type QuestionStepAnswerDto = Static<typeof QuestionStepAnswer>
export type QuestionStepValueDto = Static<typeof QuestionStepValue>
export type ProcessingSnapshotDto = Static<typeof ProcessingSnapshot>
export type ProcessingReceiptDto = Static<typeof ProcessingReceipt>
export type ProcessingCommandReceiptDto = Static<typeof ProcessingCommandReceipt>
export type ProcessingAnswerReceiptDto = Static<typeof ProcessingAnswerReceipt>

export type ProcessingActivityDto = Static<typeof ProcessingActivity>

export type ProcessingProposalDto = Static<typeof ProcessingProposal>

export type ProcessingStateDto = Static<typeof ProcessingState>
export type ProcessingJobDto = Static<typeof ProcessingJob>
export type ProcessingQuestionDto = Static<typeof ProcessingQuestion>
export type ProcessingQuestionV2Dto = Static<typeof ProcessingQuestionV2>
export type QuestionFigureDto = Static<typeof QuestionFigure>
export type ProcessingQuestionFigureDto = Static<typeof ProcessingQuestionFigure>
export type FieldQuestionFigureDto = Static<typeof FieldQuestionFigure>
export type ProcessingAnswerSummaryDto = Static<typeof ProcessingAnswerSummary>
export type AnswerDeliveryDto = Static<typeof AnswerDelivery>
export type AnswerEffectDto = Static<typeof AnswerEffect>

export type ProcessingSourceDto = Static<typeof ProcessingSource>
export type ProcessingBlockerDto = Static<typeof ProcessingBlocker>

export type ProcessingStageV2Dto = Static<typeof ProcessingStageV2>
export type ProcessingInputV6Dto = Static<typeof ProcessingInputV6>
export type ProcessingCommandV5Dto = Static<typeof ProcessingCommandV5>
export type ProcessingFieldDto = Static<typeof ProcessingField>
export type ProcessingRelianceDto = Static<typeof ProcessingReliance>
export type CatalogueProposalDto = Static<typeof CatalogueProposal>
export type ProcessingProposalV5Dto = Static<typeof ProcessingProposalV5>
export type ExamineIdentityV2Dto = Static<typeof ExamineIdentityV2>
export type ExamineFactsV1Dto = Static<typeof ExamineFactsV1>
export type FieldQuestionMaterialDto = Static<typeof FieldQuestionMaterial>
export type ResearchIdentityV1Dto = Static<typeof ResearchIdentityV1>
export type ResearchV1Dto = Static<typeof ResearchV1>
export type StageProposalDto = Static<typeof StageProposal>
export type RetainedSessionProposalDto = Static<typeof RetainedSessionProposal>
export type MatchNoteDto = Static<typeof MatchNote>
export type IdentifierKindDto = Static<typeof IdentifierKind>
export type SessionProposalDto = Static<typeof SessionProposal>

export type FieldQuestionDto = Static<typeof FieldQuestion>
export type FieldQuestionChangedDto = Static<typeof FieldQuestionChanged>
