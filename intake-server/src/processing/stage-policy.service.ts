import type { PoolClient } from 'pg'
import type { BriefStageDto } from '@invimport/contracts'
import { unseal } from './model.ts'
import { isSessionProfile, type SessionProfileId } from './sessions/session-policy.ts'
import { selectBatchInput, selectLeadInput } from './attempts/attempts.repository.ts'

/**
 * Each stage pack's digest by profile, as migrations `0039`, `0044`, `0086`, `0090`, `0096`,
 * `0103`, `0109`, `0110`, `0112`, `0116`, `0118`, `0124` and `0126` store them. An input seals its
 * stage's, and the claim checks the stored pack against it.
 */
export const stagePacks: Record<SessionProfileId, Record<BriefStageDto, string>> = {
  'synthetic-session/1': {
    examine: '5daef10b9d90164451003879c982e8a736206b01b1440465a493cb2128726a19',
    research: 'b1c4f826f3cbc86ccd900365f6a72a570db98ded905ef2ec53a971b60547bec9',
    images: 'e4cfa08e54a09b24d895529b36493784e55bff9865fe9b4ec3cfc5caad2b4580',
  },
  'shared-vm-agent/4': {
    examine: 'd5eb73860d4f151506fcc7b54cfedb46a5ee35e30afb780a5ae376cb76485b22',
    research: 'cf3b218b7cb5609f9d81a99c8bedbac41419363c36308758cf116a5c1f48d80a',
    images: '6b7e7ead43570e88cd6536971253c5a57114807b438207b631e3f9938fe488d7',
  },
  'native-agent/3': {
    examine: 'ee633c15fbf97e22eacad1b042547d400908ce7e744f9f4e67d1c55808963458',
    research: '0c7caae90a00f646b7443afb565c4698bc5ccde08258c6d154c0c42f84639cca',
    images: '6b7e7ead43570e88cd6536971253c5a57114807b438207b631e3f9938fe488d7',
  },
}

/**
 * Each stage guide's digest by profile: the SHA-256 of the canonical ordered list of its sections'
 * names, titles and text digests. The guide table (migrations `0044`, `0079`, `0086`, `0109`, `0116` and `0118`) holds only each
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
    research: '3f7655584fc15388b587d92034557b006db5883f140e338f08668a46716792df',
    images: 'b41231f10a0f1b358d27f26746a46ce6aab0ee37a466c0ce8e82ced8446d6031',
  },
  'native-agent/3': {
    examine: 'eb4cfb51c5954111e9fb865f789e00b4d375f834ce85785bedf385ee584cc957',
    research: 'f7295a63298e954182bb2ff0c1d5395ec02b6cdb76836eb063fa5b5ebc914d6c',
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
