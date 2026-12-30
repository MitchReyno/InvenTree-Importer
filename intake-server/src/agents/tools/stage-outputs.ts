import {
  repeatedTag,
  type BriefStageDto,
  type ProcessingInputV7Dto,
  type SealedMatchDto,
  type StageModeDto,
  type StageProposalDto,
  type ValidationIssue,
} from '@invimport/contracts'
import { automationRequested } from '#/capture/context-input.ts'
import { ToolRefusal } from './refusal.ts'

type StageKind = StageProposalDto['schema_version']

/** The kinds each stage publishes; Images publishes its recipes with its own tool. */
const STAGE_KINDS: Record<BriefStageDto, readonly StageKind[]> = {
  examine: ['examine-identity/2', 'examine-facts/1'],
  research: ['research-identity/1', 'research/1'],
  images: ['images/1'],
}

/** Every kind's value fields: what a stage proposes, as opposed to what each output carries. */
const VALUE_FIELDS: Record<StageKind, readonly string[]> = {
  'examine-identity/2': ['markings', 'candidates', 'maker', 'nsn', 'match_notes'],
  'examine-facts/1': ['quantity', 'packaging', 'date_code', 'condition', 'nos_signals'],
  'research-identity/1': [
    'resolution',
    'mpn',
    'manufacturer',
    'aliases',
    'cross_references',
    'tried',
    'match_notes',
  ],
  'research/1': [
    'category',
    'name',
    'type',
    'manufacturer',
    'description',
    'parameters',
    'datasheet',
    'notes',
    'conflicts',
    'tags',
    'config_gaps',
    'match_notes',
  ],
  'images/1': ['images'],
}

/** What every typed output carries besides its value fields. */
const ENVELOPE_FIELDS = ['schema_version', 'subject_id', 'summary', 'sources', 'relies_on']

/**
 * Another kind's value fields on a stage output, named before the schema refuses them, since the
 * schema reports an unsupported field at its parent. Null when there is none, or the kind is unknown.
 */
export function foreignFieldRefusal(proposal: unknown): ToolRefusal | null {
  if (proposal === null || typeof proposal !== 'object' || Array.isArray(proposal)) {
    return null
  }
  const kind = (proposal as { schema_version?: unknown }).schema_version
  if (typeof kind !== 'string' || !Object.hasOwn(VALUE_FIELDS, kind)) {
    return null
  }
  const own = new Set([...ENVELOPE_FIELDS, ...VALUE_FIELDS[kind as StageKind]])
  const others = new Set(Object.values(VALUE_FIELDS).flat())
  const foreign = Object.keys(proposal).filter((field) => !own.has(field) && others.has(field))
  if (!foreign.length) {
    return null
  }
  return new ToolRefusal(
    'validation_failed',
    `${kind} does not carry ${foreign.join(', ')}; remove ${foreign.length > 1 ? 'them' : 'it'} or publish the kind that does.`,
    fieldIssues(foreign, `${kind} does not carry this field.`),
  )
}

/**
 * Refuses suggested tags when the batch has Auto tags off, or did when the session's input was
 * sealed, and one tag given in two spellings.
 */
export function suggestedTagsRefusal(
  manifest: ProcessingInputV7Dto,
  proposal: StageProposalDto,
  autoTags: boolean,
): ToolRefusal | null {
  if (proposal.schema_version !== 'research/1' || !proposal.tags) {
    return null
  }
  if (!autoTags || !automationRequested(manifest)) {
    return new ToolRefusal(
      'validation_failed',
      'This batch isn’t set to have tags suggested. Publish the same output without tags; when keeping one, remove them with a patch.',
      fieldIssues(['tags'], 'Leave tags out.'),
    )
  }
  const names = proposal.tags.map(({ name }) => name)
  const repeated = repeatedTag(names)
  return repeated === undefined
    ? null
    : new ToolRefusal(
        'validation_failed',
        `InvenTree takes “${names[repeated]}” and an earlier tag as one; give it once.`,
        fieldIssues([`tags/${repeated}/name`], 'An earlier tag has this name.'),
      )
}

/** `research/1`'s Part values, which gaps mode limits to the fields Match named. */
const PART_VALUE_FIELDS = [
  'category',
  'name',
  'type',
  'manufacturer',
  'description',
  'parameters',
  'datasheet',
  'tags',
] as const

const STAGE_NAMES: Record<BriefStageDto, string> = {
  examine: 'Examine',
  research: 'Research',
  images: 'Images',
}

/** At most this many issues reach the agent, as for schema validation. */
const MAX_ISSUES = 8

function presentFields(proposal: StageProposalDto, fields: readonly string[]) {
  return fields.filter((field) => Object.hasOwn(proposal, field))
}

function fieldIssues(fields: readonly string[], reason: string): ValidationIssue[] {
  return fields.slice(0, MAX_ISSUES).map((field) => ({
    path: `/proposal/${field}`,
    rule: 'not_allowed',
    reason,
  }))
}

/** A proposal of a kind its stage doesn't publish, naming every value field it carries. */
function wrongKind(stage: BriefStageDto, proposal: StageProposalDto) {
  const name = STAGE_NAMES[stage]
  const fields = presentFields(proposal, VALUE_FIELDS[proposal.schema_version])
  const allowed = STAGE_KINDS[stage].join(' or ')
  const kindIssue = {
    path: '/proposal/schema_version',
    rule: 'not_allowed',
    reason: `${name} publishes ${allowed}.`,
  }
  return new ToolRefusal(
    'validation_failed',
    `${name} may not publish ${proposal.schema_version} or propose ${fields.join(', ')}. Publish ${allowed} instead.`,
    [kindIssue, ...fieldIssues(fields, `${name} may not propose this field.`)].slice(0, MAX_ISSUES),
  )
}

/** Research's mode limits what `research/1` may carry: nothing in identify mode, gaps only. */
function researchModeRefusal(mode: StageModeDto, proposal: StageProposalDto) {
  if (proposal.schema_version !== 'research/1') {
    return null
  }
  if (mode.mode === 'identify') {
    return new ToolRefusal(
      'validation_failed',
      'In identify mode Research publishes research-identity/1 only; research/1 waits for Match.',
      [
        {
          path: '/proposal/schema_version',
          rule: 'not_allowed',
          reason: 'Publish research-identity/1 in identify mode.',
        },
      ],
    )
  }
  if (mode.mode !== 'gaps') {
    return null
  }
  const gaps: readonly string[] = mode.fields
  const outside = presentFields(proposal, PART_VALUE_FIELDS).filter(
    (field) => !gaps.includes(field),
  )
  if (!outside.length) {
    return null
  }
  return new ToolRefusal(
    'validation_failed',
    `In gaps mode Research fills only ${mode.fields.join(' and ')}; remove ${outside.join(', ')}.`,
    fieldIssues(outside, `Gaps mode fills only ${mode.fields.join(' and ')}.`),
  )
}

/**
 * Refuses a proposal of a kind its stage doesn't publish, or with fields its stage or mode
 * may not propose, as a correctable result naming them. Null when the proposal may be published.
 */
export function stageOutputRefusal(
  manifest: ProcessingInputV7Dto,
  proposal: StageProposalDto,
  /** The mode the session works in now, when a `match` item it acknowledged changed it. */
  current?: SealedMatchDto,
): ToolRefusal | null {
  const stage = manifest.stage
  if (!STAGE_KINDS[stage].includes(proposal.schema_version)) {
    return wrongKind(stage, proposal)
  }
  // The Examine lead works in no Match mode.
  if (!('match' in manifest)) {
    return null
  }
  const match = current ?? manifest.match
  // A mode sealed for another stage grants this one nothing.
  if (match.mode.stage !== stage) {
    return new ToolRefusal('tool_not_allowed', 'This session’s sealed mode is for another stage.')
  }
  if (stage === 'research') {
    return researchModeRefusal(match.mode, proposal)
  }
  return null
}
