import type { PoolClient } from 'pg'
import { STAGE_TOOL_PROFILE, type BriefStageDto } from '@invimport/contracts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { unseal } from './model.ts'
import { sessionProfiles, type SessionProfileId } from './sessions/session-policy.ts'
import { selectLeadInput } from './attempts/attempts.repository.ts'

export { STAGE_TOOL_PROFILE }

/** The session input versions a batch's pipeline can follow. */
export type SessionInputVersion = 'bench-intake-input/6' | 'bench-intake-input/7'

/**
 * Each stage pack's digest by profile, as migrations `0039`, `0044`, `0079`, `0084` and `0086` store them. A `/7` input
 * seals its stage's, and the claim checks the stored pack against it. Earlier profiles have none.
 */
export const stagePacks: Partial<Record<SessionProfileId, Record<BriefStageDto, string>>> = {
  'synthetic-session/1': {
    examine: '5daef10b9d90164451003879c982e8a736206b01b1440465a493cb2128726a19',
    research: 'b1c4f826f3cbc86ccd900365f6a72a570db98ded905ef2ec53a971b60547bec9',
    images: 'e4cfa08e54a09b24d895529b36493784e55bff9865fe9b4ec3cfc5caad2b4580',
  },
  'shared-vm-agent/4': {
    examine: '69d9bf2b3405a63cb7e6a77d90bfc70c9acb408fe07b7e7cce68e31a35290720',
    research: 'f05d5da535cc98c5634c0bdd7fcd97d71e0c628a9d47171fe4102ccec30355a9',
    images: '1266b1d819acb73ceddb251f18acd7886d94b61773f5ed54d6206e67e94b397b',
  },
  'native-agent/3': {
    examine: '5c07a7ed295378031027dc82b666dc892ff49f068a3c437d55f6b6bb95bb00a4',
    research: '02b04080668024285d7245a82c4e99c600483adc30587e0117bfbb9e41cf7ad4',
    images: '1266b1d819acb73ceddb251f18acd7886d94b61773f5ed54d6206e67e94b397b',
  },
}

/**
 * Each stage guide's digest by profile: the SHA-256 of the canonical ordered list of its sections'
 * names, titles and text digests. The guide table (migrations `0044`, `0079` and `0086`) holds only each
 * section's own digest; this is what pins the whole guide. `read_guide` serves a
 * guide only while its stored sections still give this digest, so a section added, removed or
 * reordered after the profile was sealed is refused, not served.
 */
export const stageGuides: Partial<Record<SessionProfileId, Record<BriefStageDto, string>>> = {
  'synthetic-session/1': {
    examine: 'cfdeafe362dee7b4ee6cedaaf8388fa05e370a90a67fa241433ff9439561b5dd',
    research: '3ed23a67403d9b721b0e35d172f0ff1dd32aca65043c9837c03edd42cff34862',
    images: '20d21ee40894dadd277cfad8b5abdb350bc00c03edbc6d78bc3e3f578774fe1d',
  },
  'shared-vm-agent/4': {
    examine: 'eb4cfb51c5954111e9fb865f789e00b4d375f834ce85785bedf385ee584cc957',
    research: 'adbb4d52d2a9396381cf8cdb3aa458cdd68c7bcba552d2b2ecb22984049654c7',
    images: 'b41231f10a0f1b358d27f26746a46ce6aab0ee37a466c0ce8e82ced8446d6031',
  },
  'native-agent/3': {
    examine: 'eb4cfb51c5954111e9fb865f789e00b4d375f834ce85785bedf385ee584cc957',
    research: '7a9742f7aa713f05923ca2d284ec283e259aa70457dbe3ca8fb998012a1d9f6b',
    images: 'b41231f10a0f1b358d27f26746a46ce6aab0ee37a466c0ce8e82ced8446d6031',
  },
}

/** Profiles that run only the `/7` pipeline; they never seal a `/6` input. */
export function stageOnlyProfile(profileId: string) {
  return profileId === 'shared-vm-agent/4' || profileId === 'native-agent/3'
}

/**
 * The tool profile a session input may seal: the profile's own for `/6`, and the stage tool
 * profile for `/7`. The claim checks the sealed one against this, not one fixed per profile.
 */
export function expectedToolProfile(profileId: SessionProfileId, version: SessionInputVersion) {
  return version === 'bench-intake-input/7'
    ? STAGE_TOOL_PROFILE
    : sessionProfiles[profileId].toolProfileVersion
}

/** A new batch uses the stage pipeline on a stage-only profile and on the local synthetic route. */
export function configuredInputVersion(
  config: Pick<ProcessingConfig, 'profileId' | 'syntheticRoute'>,
): SessionInputVersion {
  return stageOnlyProfile(config.profileId) ||
    (config.profileId === 'synthetic-session/1' && config.syntheticRoute !== 'bridge')
    ? 'bench-intake-input/7'
    : 'bench-intake-input/6'
}

/** The sealed input version of the batch's Examine lead, or null when it has none. */
export async function leadInputVersion(
  client: PoolClient,
  batchId: string,
): Promise<SessionInputVersion | null> {
  const rows = await selectLeadInput(client, batchId)
  const lead = rows.rows[0]
  if (!lead) {
    return null
  }
  const sealed = unseal(lead.manifest_bytes, lead.manifest_digest) as { schema_version?: unknown }
  return sealed.schema_version === 'bench-intake-input/7'
    ? 'bench-intake-input/7'
    : 'bench-intake-input/6'
}

/**
 * The version every queueing entry point seals for this batch: its lead's, so a retained `/6`
 * lead never gets `/7` successors, or the configuration's when the batch has no lead yet.
 */
/** The profile the batch's lead input was sealed for, or null with no lead or an unknown one. */
export async function leadInputProfile(
  client: PoolClient,
  batchId: string,
): Promise<SessionProfileId | null> {
  const lead = (await selectLeadInput(client, batchId)).rows[0]
  if (!lead) {
    return null
  }
  const sealed = unseal(lead.manifest_bytes, lead.manifest_digest) as { profile_id?: unknown }
  const profile = sealed.profile_id
  return typeof profile === 'string' && Object.hasOwn(sessionProfiles, profile)
    ? (profile as SessionProfileId)
    : null
}

export async function batchInputVersion(
  client: PoolClient,
  config: Pick<ProcessingConfig, 'profileId' | 'syntheticRoute'>,
  batchId: string,
): Promise<SessionInputVersion> {
  return (await leadInputVersion(client, batchId)) ?? configuredInputVersion(config)
}
