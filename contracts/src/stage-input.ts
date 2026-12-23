import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { Digest, Id, Revision } from './scalars.ts'
import { AgentSelection } from './agent-selection.ts'
import { inputV6Scopes, inputV6Shared, type ProcessingInputV6Dto } from './processing.ts'
import { SealedBrief } from './brief.ts'
import { SealedMatch } from './match-outcome.ts'

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

/** The tool profile a `/7` input seals: the session tools plus its stage's tools. */
export const STAGE_TOOL_PROFILE = 'native-session-stage-tools/1'

const leadScope = inputV6Scopes[0]
const lotScope = {
  // A `/7` lot is served by Research or Images; no Inventory session is queued for it.
  stage: Type.Union([Type.Literal('research'), Type.Literal('images')]),
  subject_id: Id,
  subject: inputV6Scopes[1].subject,
  linked_part: inputV6Scopes[1].linked_part,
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
    ...inputV6Shared,
    schema_version: Type.Literal('bench-intake-input/7'),
    ...profile,
    tool_profile_version: Type.Literal(STAGE_TOOL_PROFILE),
    /** The digest of the stage's instruction pack, which follows the profile's instructions. */
    stage_instructions_sha256: Digest,
    brief: SealedBrief,
    ...scope,
  })

/**
 * A stage session's opening manifest: the `/6` fields, its stage pack's digest and the brief it
 * starts from: the batch's Examine lead's, or a lot's.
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
/** The profiles that seal a `/7` input. */
export type StageProfileId = ProcessingInputV7Dto['profile_id']
/** Every session input a session handler decodes; validated by the version it names. */
export type SessionInputDto = ProcessingInputV6Dto | ProcessingInputV7Dto
