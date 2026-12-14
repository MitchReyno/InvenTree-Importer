// Retained identity reads other modules make, on their own connection.
import * as repository from './identities.repository.ts'

export function selectSourcePartIdentity(
  ...args: Parameters<typeof repository.selectSourcePartIdentity>
) {
  return repository.selectSourcePartIdentity(...args)
}

export function selectSourceRecordIdentity(
  ...args: Parameters<typeof repository.selectSourceRecordIdentity>
) {
  return repository.selectSourceRecordIdentity(...args)
}
