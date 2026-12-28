import type { PoolClient } from 'pg'
import { STAGE_TOOL_PROFILE, type BriefStageDto } from '@invimport/contracts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { unseal } from './model.ts'
import {
  isSessionProfile,
  sessionProfiles,
  type SessionProfileId,
} from './sessions/session-policy.ts'
import { selectBatchInput, selectLeadInput } from './attempts/attempts.repository.ts'

export { STAGE_TOOL_PROFILE }

/** The session input versions a batch's pipeline can follow. */
export type SessionInputVersion = 'bench-intake-input/6' | 'bench-intake-input/7'

/**
 * Each stage pack's digest by profile, as migrations `0039`, `0044`, `0086`, `0090`, `0096`,
 * `0103`, `0109` and `0110` store them. A `/7` input seals its stage's, and the claim checks the stored
 * pack against it. Earlier profiles have none.
 */
export const stagePacks: Partial<Record<SessionProfileId, Record<BriefStageDto, string>>> = {
  'synthetic-session/1': {
    examine: '5daef10b9d90164451003879c982e8a736206b01b1440465a493cb2128726a19',
    research: 'b1c4f826f3cbc86ccd900365f6a72a570db98ded905ef2ec53a971b60547bec9',
    images: 'e4cfa08e54a09b24d895529b36493784e55bff9865fe9b4ec3cfc5caad2b4580',
  },
  'shared-vm-agent/4': {
    examine: 'd5eb73860d4f151506fcc7b54cfedb46a5ee35e30afb780a5ae376cb76485b22',
    research: 'e96598a9059232ff91c43af57b23bcfb81d9c4feded9139f1ffb7da17db85b2d',
    images: '1cbd11ca783a72bcf739244a4ac7ed6f7f67be961bfe773db6b7f74e945ea893',
  },
  'native-agent/3': {
    examine: 'ee633c15fbf97e22eacad1b042547d400908ce7e744f9f4e67d1c55808963458',
    research: 'deb50d063f0e49e244f7e43f3bd72ae7e726082b936407f3398c7c013f2f6b86',
    images: '1cbd11ca783a72bcf739244a4ac7ed6f7f67be961bfe773db6b7f74e945ea893',
  },
}

/**
 * Each stage guide's digest by profile: the SHA-256 of the canonical ordered list of its sections'
 * names, titles and text digests. The guide table (migrations `0044`, `0079`, `0086` and `0109`) holds only each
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
    research: '691cb467fe6ac552737841a9727e615c053dc05ad2251394b3427ccb2e161626',
    images: 'b41231f10a0f1b358d27f26746a46ce6aab0ee37a466c0ce8e82ced8446d6031',
  },
  'native-agent/3': {
    examine: 'eb4cfb51c5954111e9fb865f789e00b4d375f834ce85785bedf385ee584cc957',
    research: 'b9cf753bbfb405bbbef58c063822b4da16d9a09ed9949eeea535811bfb0ed94b',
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
 * The profile a `/7` batch's sessions were sealed for: its lead's, or a lot's when it has no lead.
 * Null for an earlier batch, one no session has worked on, or an unknown profile.
 */
export async function batchInputProfile(
  client: PoolClient,
  batchId: string,
): Promise<SessionProfileId | null> {
  const row = (await selectBatchInput(client, batchId)).rows[0]
  if (!row) {
    return null
  }
  const sealed = unseal(row.manifest_bytes, row.manifest_digest) as {
    schema_version?: unknown
    profile_id?: unknown
  }
  const profile = sealed.profile_id
  return sealed.schema_version === 'bench-intake-input/7' &&
    typeof profile === 'string' &&
    isSessionProfile(profile)
    ? profile
    : null
}

/**
 * The version every queueing entry point seals for this batch: its lead's, so a retained `/6`
 * lead never gets `/7` successors, or the configuration's when the batch has no lead yet.
 */
export async function batchInputVersion(
  client: PoolClient,
  config: Pick<ProcessingConfig, 'profileId' | 'syntheticRoute'>,
  batchId: string,
): Promise<SessionInputVersion> {
  return (await leadInputVersion(client, batchId)) ?? configuredInputVersion(config)
}
