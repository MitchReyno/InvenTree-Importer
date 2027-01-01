import { clientOperations } from '../../generated/operations.ts'
import type { ClientOperation } from '../client-policy.ts'

/**
 * The contracts the client checks for `METHOD /api/v1/path/{param}`, as the generated client
 * table lists them; undefined for a route the client never calls.
 */
export function clientOperation(method: string, template: string): ClientOperation | undefined {
  return clientOperations.get(`${method.toUpperCase()} ${template}`)
}

/** Every route template the client calls, with its method. */
export function clientRoutes(): { method: string; template: string }[] {
  return [...clientOperations.keys()].map((key) => {
    const [method, template] = key.split(' ')
    return { method, template }
  })
}

/** Routes whose success status is not 200, as `generated/openapi.json` declares them. */
const SUCCESS_STATUSES: Readonly<Record<string, number>> = {
  'POST /api/v1/batches': 201,
  'POST /api/v1/batches/{id}/observations': 201,
  'POST /api/v1/agents/models/refresh': 202,
  'POST /api/v1/batches/{id}/processing': 202,
  'POST /api/v1/batches/{id}/processing/{jobId}/replacement': 202,
  'POST /api/v1/batches/{id}/match/checks': 202,
}

/** The status a route answers a successful request with. */
export function successStatus(method: string, template: string): number {
  return SUCCESS_STATUSES[`${method.toUpperCase()} ${template}`] ?? 200
}
