import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { Digest, Id, Revision } from './scalars.ts'
import { AgentSelection } from './agent-selection.ts'
import { CaptureDefaults, CaptureSnapshot } from './capture.ts'
import { StepInstructionsText } from './step-instructions.ts'
import { SealedBrief } from './brief.ts'
import { SealedMatch } from './match-outcome.ts'

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

/** The tool profile every input seals: the session tools plus its stage's tools. */
export const STAGE_TOOL_PROFILE = 'native-session-stage-tools/1'

/** The fields every session input has, whatever its profile and scope. */
const inputShared = {
  schema_version: Type.Literal('bench-intake-input/7'),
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
   * none were saved.
   */
  stage_instructions: Type.Optional(StepInstructionsText),
}
/** The batch's Examine lead: about the whole batch, so it names no subject. */
const leadScope = {
  stage: Type.Literal('examine'),
  subject_id: Type.Null(),
  subject: Type.Null(),
  linked_part: Type.Null(),
}
const lotScope = {
  stage: Type.Union([Type.Literal('research'), Type.Literal('images')]),
  subject_id: Id,
  /** The lot or shared Part the input is about, and the Part a lot is linked to. */
  subject: Type.Union([
    CaptureSnapshot.properties.lots.items,
    CaptureSnapshot.properties.parts.items,
  ]),
  linked_part: Type.Union([CaptureSnapshot.properties.parts.items, Type.Null()]),
  /** The Match outcome the lot was queued under, or none, and the stage's mode. */
  match: SealedMatch,
  /**
   * The lot group this input was sealed for at claim: every lot of it, in claim order, and the
   * stage's lots-per-session cap. Absent for a lot input sealed before groups.
   */
  group: Type.Optional(
    object({
      lot_ids: Type.Array(Id, { minItems: 1, maxItems: 20, uniqueItems: true }),
      lots_per_session: Type.Integer({ minimum: 1, maximum: 20 }),
    }),
  ),
}
/** The route and provider selection sealed by each stage profile. */
const syntheticProfile = {
  session_route: Type.Literal('local'),
  profile_id: Type.Literal('synthetic-session/1'),
  instruction_version: Type.Literal('synthetic-session/1'),
  agent: Type.Null(),
  settings_revision: Type.Null(),
}
const stageProfile = {
  session_route: Type.Literal('bridge'),
  profile_id: Type.Literal('shared-vm-agent/4'),
  instruction_version: Type.Literal('shared-vm-agent/4'),
  agent: AgentSelection,
  settings_revision: Revision,
}

/** Provider sessions on the host: the local route, with a selection as the VM profile has. */
const hostProfile = {
  session_route: Type.Literal('local'),
  profile_id: Type.Literal('native-agent/3'),
  instruction_version: Type.Literal('native-agent/3'),
  agent: AgentSelection,
  settings_revision: Revision,
}

/** One profile's manifest for one scope, written out so each keeps its own type. */
const inputV7 = <P extends TProperties, S extends TProperties>(profile: P, scope: S) =>
  object({
    ...inputShared,
    ...profile,
    tool_profile_version: Type.Literal(STAGE_TOOL_PROFILE),
    /** The digest of the stage's instruction pack, which follows the profile's instructions. */
    stage_instructions_sha256: Digest,
    brief: SealedBrief,
    ...scope,
  })

/**
 * A session's opening manifest: what it works on, its profile, its stage pack's digest and the
 * brief it starts from. It is the batch's Examine lead's, or a lot's.
 */
export const ProcessingInputV7 = Type.Union([
  inputV7(syntheticProfile, leadScope),
  inputV7(syntheticProfile, lotScope),
  inputV7(stageProfile, leadScope),
  inputV7(stageProfile, lotScope),
  inputV7(hostProfile, leadScope),
  inputV7(hostProfile, lotScope),
])

export const stageInputSchemas = { ProcessingInputV7 }

export type ProcessingInputV7Dto = Static<typeof ProcessingInputV7>
/** The profiles a session can run under. */
export type StageProfileId = ProcessingInputV7Dto['profile_id']
