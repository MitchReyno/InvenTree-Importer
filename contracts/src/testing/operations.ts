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
