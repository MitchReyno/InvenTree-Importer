import type { PoolClient } from 'pg'
import type { BriefStageDto } from '@invimport/contracts'
import { unseal } from './model.ts'
import { isSessionProfile, type SessionProfileId } from './sessions/session-policy.ts'
import { selectBatchInput, selectLeadInput } from './attempts/attempts.repository.ts'

/**
 * Each stage pack's digest by profile, as migrations `0039`, `0044`, `0086`, `0090` and `0096`
 * store them. An input seals its stage's, and the claim checks the stored pack against it.
 */
export const stagePacks: Record<SessionProfileId, Record<BriefStageDto, string>> = {
  'synthetic-session/1': {
    examine: '5daef10b9d90164451003879c982e8a736206b01b1440465a493cb2128726a19',
    research: 'b1c4f826f3cbc86ccd900365f6a72a570db98ded905ef2ec53a971b60547bec9',
    images: 'e4cfa08e54a09b24d895529b36493784e55bff9865fe9b4ec3cfc5caad2b4580',
  },
  'shared-vm-agent/4': {
    examine: '88bda93f586f4480771a2878cfced50202c4004790d4037252e49d7dc0fbac80',
    research: 'f8318be1482e35bc10cd2f59232ca8bb52e9cbae437aad24d7df0938106fe3c1',
    images: '1cbd11ca783a72bcf739244a4ac7ed6f7f67be961bfe773db6b7f74e945ea893',
  },
  'native-agent/3': {
    examine: 'a2cde5a2f29019d240990deb75dc19e5a39da7a82e825deb9a49ec031d0e35d6',
    research: '3a5f9f6a1def11e7ef1db5d3abd0e28a14b58702b70e89a4a580828652591566',
    images: '1cbd11ca783a72bcf739244a4ac7ed6f7f67be961bfe773db6b7f74e945ea893',
  },
}

/**
 * Each stage guide's digest by profile: the SHA-256 of the canonical ordered list of its sections'
 * names, titles and text digests. The guide table (migrations `0044`, `0079` and `0086`) holds only each
 * section's own digest; this is what pins the whole guide. `read_guide` serves a
 * guide only while its stored sections still give this digest, so a section added, removed or
 * reordered after the profile was sealed is refused, not served.
 */
export const stageGuides: Record<SessionProfileId, Record<BriefStageDto, string>> = {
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

interface SealedInput {
  manifest_bytes: Buffer
  manifest_digest: Buffer
}

/** The profile an input was sealed for, or null with no input or an unknown one. */
function sealedProfile(input: SealedInput | undefined): SessionProfileId | null {
  if (!input) {
    return null
  }
  const sealed = unseal(input.manifest_bytes, input.manifest_digest) as { profile_id?: unknown }
  const profile = sealed.profile_id
  return typeof profile === 'string' && isSessionProfile(profile) ? profile : null
}

/** The profile the batch's lead input was sealed for, or null with no lead or an unknown one. */
export async function leadInputProfile(client: PoolClient, batchId: string) {
  return sealedProfile((await selectLeadInput(client, batchId)).rows[0])
}

/**
 * The profile the batch's sessions were sealed for: its lead's, or a lot's when it has no lead.
 * Null for a batch no session has worked on, or an unknown profile.
 */
export async function batchInputProfile(client: PoolClient, batchId: string) {
  return sealedProfile((await selectBatchInput(client, batchId)).rows[0])
}
