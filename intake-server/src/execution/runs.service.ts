// Run reads other modules make, on their own connection.
import * as repository from './runs.repository.ts'

export function selectReadableRuns(...args: Parameters<typeof repository.selectReadableRuns>) {
  return repository.selectReadableRuns(...args)
}
