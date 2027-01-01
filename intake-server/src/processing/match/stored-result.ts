import { validate } from '@invimport/contracts'
import { DecodeError, strictJson } from '@invimport/contracts/json'
import { decodeStored, sha256 } from '#/digest.ts'
import type { MatchResult } from './outcome.ts'

/** A settled search's stored findings, verified against their digest, their candidates checked. */
export function decodeMatchResult(bytes: Buffer, digest: Buffer): MatchResult {
  return decodeStored(() => {
    if (!sha256(bytes).equals(digest)) {
      throw new DecodeError('match_result_corrupt')
    }
    const value = strictJson(bytes.toString('utf8')) as MatchResult | null
    if (!value || !Array.isArray(value.candidates) || !Array.isArray(value.part_identities ?? [])) {
      throw new DecodeError('match_result_corrupt')
    }
    for (const candidate of value.candidates) {
      validate('MatchCandidate', candidate)
    }
    return value
  })
}
