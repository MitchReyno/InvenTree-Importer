import { IntakeError } from '#/errors/intake-error.ts'
import type { FastifyInstance } from 'fastify'
import {
  MAX_INVENTORY_TOKEN_LENGTH,
  schemas,
  type InventoryCredentialDto,
  type InventoryCredentialReplaceDto,
} from '@invimport/contracts'
import { readModelError } from '#/api/errors.ts'
import { fail } from '#/capture/model.ts'
import { readBoundedBody } from '#/capture/bounded-body.ts'
import type { EventLog } from '#/events/log.ts'
import { registerSecret } from '#/redaction/secrets.ts'
import { deleteCredential, saveCredential, SecretStoreError } from './credential-store.ts'
import type { ReadTarget } from './read-target.ts'
import { log } from '#/events/log.ts'

/**
 * The longest token with every character JSON-escaped (`"` and `\` take two bytes), plus the
 * object around it, in bytes.
 */
const CREDENTIAL_BODY_LIMIT_BYTES = MAX_INVENTORY_TOKEN_LENGTH * 2 + 64

export interface InventoryCredentialRoutes {
  secretsDir: string | undefined
  /** Absent when no read target is configured, so there is no token to replace. */
  target: Pick<ReadTarget, 'binding' | 'holder' | 'probeWith'> | undefined
  /** Refuses when the retained target context is no longer this server's. */
  fence: () => Promise<void>
  /** Runs after the token in use changes, so no observation of the old one survives. */
  changed: () => void
  log: EventLog
}

/** Turns a store failure into its response; anything else stays an internal error. */
async function storing<T>(_log: EventLog, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof SecretStoreError) {
      // The refusal carries only the code, so the store's own cause is logged here.
      log.warn({ event: 'credential_store_failed', refusal_code: error.code, error })
      fail(error.code, 503)
    }
    throw error
  }
}

/** Probes before saving: only a token InvenTree accepts is written. */
/** Longest part list answer read while checking a token, in bytes. */
const MAX_CHECK_BODY_BYTES = 64 * 1024
/** How long the check's answer may take to arrive in full, in ms. */
const CHECK_BODY_DEADLINE_MS = 3000

/**
 * Checks before saving, with one request: a 401 or 403 is a refusal, and the token is accepted
 * only when InvenTree answers the part list in full, a 200 JSON body read within its byte limit
 * and deadline that is a paginated `{results: [...]}` or a plain list. Anything else, including
 * a body that fails part-way or echoes the token, proves nothing.
 */
async function requireAccepted(probeWith: ReadTarget['probeWith'], token: string, _log: EventLog) {
  let response
  try {
    response = await probeWith(token)
  } catch (error) {
    // The refusal carries none of this, so the cause is logged here.
    log.warn({ event: 'credential_probe_failed', refusal_code: 'target_unavailable', error })
    fail('target_unavailable', 503)
  }
  if (response.status === 401 || response.status === 403) {
    // The refusal is decided; a failed cancel cannot change it.
    await response.body?.cancel().catch(() => undefined)
    fail('token_refused', 422)
  }
  if (!(await answersPartList(response, _log))) {
    fail('target_unavailable', 503)
  }
}

/** An entry of InvenTree's part list: an object with a positive integer `pk`. */
function isPart(entry: unknown) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    return false
  }
  const pk = (entry as { pk?: unknown }).pk
  return typeof pk === 'number' && Number.isSafeInteger(pk) && pk > 0
}

/** The check's answer proves nothing; the context says why, never what the body held. */
class ProbeAnswerUnusable extends IntakeError {
  readonly code = 'probe_answer_unusable'
}

/** Whether the answer is the part list in full; when it isn't, the reason is logged. */
async function answersPartList(response: Response, _log: EventLog) {
  try {
    await requirePartList(response)
    return true
  } catch (error) {
    // The refusal carries none of this, so the cause is logged here.
    log.warn({ event: 'credential_probe_failed', refusal_code: 'target_unavailable', error })
    return false
  }
}

async function requirePartList(response: Response) {
  const json = /^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')
  // Exactly 200: a 206 or other 2xx is not a whole answer.
  if (response.status !== 200 || !json || !response.body) {
    // The answer is already unusable; a failed cancel cannot change that.
    await response.body?.cancel().catch(() => undefined)
    throw new ProbeAnswerUnusable('probe_answer_unusable', {
      context: { status: response.status, json, body: response.body !== null },
    })
  }
  const bytes = await readBoundedBody(response.body, MAX_CHECK_BODY_BYTES, CHECK_BODY_DEADLINE_MS)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch (error) {
    // The decoder's message does not quote the body, so it is kept.
    throw new ProbeAnswerUnusable('probe_answer_not_json', {
      cause: error,
      context: { status: 200 },
    })
  }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    // The parser's message quotes the start of the body, so it is not kept as the cause.
    throw new ProbeAnswerUnusable('probe_answer_not_json', { context: { status: 200 } })
  }
  const results = Array.isArray(body) ? body : (body as { results?: unknown } | null)?.results
  if (!Array.isArray(results) || !results.every(isPart)) {
    throw new ProbeAnswerUnusable('probe_answer_not_part_list', {
      context: { status: 200, list: Array.isArray(results) },
    })
  }
}

/** An unexpected failure replacing or removing the read token; the original error is its cause. */
class CredentialChangeFailed extends IntakeError {
  readonly code = 'credential_change_failed'
}

/** Write-only replacement of the InvenTree read token. No response or error carries a token. */
export function registerInventoryCredential(
  app: FastifyInstance,
  routes: InventoryCredentialRoutes,
) {
  const log = routes.log
  // One change at a time; another arriving meanwhile is refused rather than queued past its
  // caller's deadline.
  let changing = false

  async function exclusive<T>(run: () => Promise<T>): Promise<T> {
    if (changing) {
      fail('credential_change_in_progress', 409)
    }
    changing = true
    try {
      return await run()
    } finally {
      changing = false
    }
  }

  function requireTarget() {
    if (!routes.target) {
      fail('setup_required', 503)
    }
    return routes.target
  }

  async function replace(token: string): Promise<InventoryCredentialDto> {
    const { holder, binding, probeWith } = requireTarget()
    if (!routes.secretsDir) {
      fail('secret_store_unavailable', 503)
    }
    await routes.fence()
    await requireAccepted(probeWith, token, log)
    // The context may have rotated while InvenTree answered.
    await routes.fence()
    const saved = await storing(log, () => saveCredential(routes.secretsDir, token, binding))
    holder.replace(saved)
    routes.changed()
    return holder.state()
  }

  async function revert(): Promise<InventoryCredentialDto> {
    const { holder } = requireTarget()
    await routes.fence()
    await storing(log, () => deleteCredential(routes.secretsDir))
    holder.revert()
    routes.changed()
    return holder.state()
  }

  app.register(async (scope) => {
    scope.setErrorHandler(
      readModelError(
        'The read token could not be changed.',
        (cause) => new CredentialChangeFailed('credential_change_failed', { cause }),
      ),
    )
    scope.put<{ Body: InventoryCredentialReplaceDto }>(
      '/api/v1/inventory-credential',
      {
        bodyLimit: CREDENTIAL_BODY_LIMIT_BYTES,
        schema: {
          body: schemas.InventoryCredentialReplace,
          response: { 200: schemas.InventoryCredential },
        },
      },
      // Registered before anything can fail with it, so no record can quote it.
      (request) => exclusive(() => replace(registerSecret(request.body.token, 'inventory token'))),
    )
    scope.delete(
      '/api/v1/inventory-credential',
      { schema: { response: { 200: schemas.InventoryCredential } } },
      () => exclusive(revert),
    )
  })
}
