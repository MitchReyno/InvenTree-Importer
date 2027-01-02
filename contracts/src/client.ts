import type {
  BatchCreate,
  CaptureEdit,
  CaptureObserve,
  ManualPrepareScope,
  ManualScope,
  Approval,
  ManualRunCommand,
  HandRecordCommand,
  ManualRecoveryCommand,
  ManualWorkspace,
  ManualPreparationResult,
  ManualRun,
  PreparationTree,
} from '../generated/api.d.ts'
import type { HeaderWorkQueryDto, InventoryCredentialReplaceDto } from './header.ts'
import type { SignInStartDto } from './access.ts'
import type { CaptureListQueryDto } from './capture.ts'
import type { FieldAnswerDto } from './processing.ts'
import type { CatalogueModelDto } from './catalogue.ts'
import type { BatchDefaultsUpdateDto } from './batch-defaults.ts'
import type { RecordExistingLookupRequestDto } from './records.ts'
import { validate } from './index.ts'
import { successfulData } from './client-policy.ts'
import { typedClient, commandHeaders } from './client-runtime.ts'

export { IntakeRequestError } from './client-policy.ts'

/** Compatibility facade; paths, request bodies and response types come from OpenAPI. */
export function captureClient(baseUrl: string, csrfToken: string, transport: typeof fetch = fetch) {
  const client = typedClient(baseUrl, transport, csrfToken)

  return {
    list: (query: CaptureListQueryDto = {}) =>
      successfulData(client.GET('/api/v1/batches', { params: { query } })),

    read: (id: string) =>
      successfulData(client.GET('/api/v1/batches/{id}', { params: { path: { id } } })),

    create: (input: BatchCreate, key: string) =>
      successfulData(client.POST('/api/v1/batches', { body: input, headers: commandHeaders(key) })),

    edit: (id: string, input: CaptureEdit, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/edits', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    /** Answers a quantity or stock-field question; refused as changed when its basis moved. */
    answerField: (id: string, input: FieldAnswerDto, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/field-answers', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    observe: (id: string, input: CaptureObserve, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/observations', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),
  }
}

/** Read-only bounded catalogue reads for reference pickers; results are not selections. */
export function catalogueClient(
  baseUrl: string,
  csrfToken: string,
  transport: typeof fetch = fetch,
) {
  const client = typedClient(baseUrl, transport, csrfToken)

  return {
    search: (id: string, model: CatalogueModelDto, q: string, signal?: AbortSignal) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/catalogue/{model}', {
          params: { path: { id, model }, query: { q } },
          signal,
        }),
      ),

    candidates: (id: string, model: CatalogueModelDto) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/catalogue/{model}/candidates', {
          params: { path: { id, model } },
        }),
      ),

    categoryMappings: (id: string, category_pk: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/categories/{category_pk}/mappings', {
          params: { path: { id, category_pk } },
        }),
      ),

    /** Settings pickers, outside any batch. */
    searchAll: (model: CatalogueModelDto, q: string, signal?: AbortSignal) =>
      successfulData(
        client.GET('/api/v1/catalogue/{model}', {
          params: { path: { model }, query: { q } },
          signal,
        }),
      ),

    candidatesAll: (model: CatalogueModelDto) =>
      successfulData(
        client.GET('/api/v1/catalogue/{model}/candidates', { params: { path: { model } } }),
      ),
  }
}

/** The app-level defaults each new batch copies at creation. */
export function batchDefaultsClient(
  baseUrl: string,
  csrfToken: string,
  transport: typeof fetch = fetch,
) {
  const client = typedClient(baseUrl, transport, csrfToken)
  return {
    read: () => successfulData(client.GET('/api/v1/batch-defaults')),
    save: (input: BatchDefaultsUpdateDto) =>
      successfulData(client.PUT('/api/v1/batch-defaults', { body: input })),
  }
}

export function manualClient(baseUrl: string, csrfToken: string, transport: typeof fetch = fetch) {
  const client = typedClient(baseUrl, transport, csrfToken)

  return {
    activity: () => successfulData(client.GET('/api/v1/activity')),

    issuePage: async (id: string) => {
      const page = await successfulData(
        client.GET('/api/v1/preparation-issue-pages/{id}', { params: { path: { id } } }),
      )
      validate('PreparationIssuePage', page)
      return page
    },

    tree: (id: string) =>
      preparationTreeResponse(
        client.GET('/api/v1/preparations/{id}/tree', { params: { path: { id } } }),
      ),

    workspace: (id: string) =>
      manualWorkspaceResponse(
        client.GET('/api/v1/batches/{id}/manual', { params: { path: { id } } }),
      ),

    review: (id: string, input: ManualScope, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/reviews', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    prepare: (id: string, input: ManualPrepareScope, key: string) =>
      manualPreparationResponse(
        client.POST('/api/v1/batches/{id}/preparations', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    approve: (input: Approval, key: string) =>
      successfulData(
        client.POST('/api/v1/preparations/{id}/approvals', {
          params: { path: { id: input.preparation_id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    run: (id: string) =>
      manualRunResponse(client.GET('/api/v1/runs/{id}', { params: { path: { id } } })),

    start: (id: string, input: ManualRunCommand, key: string) =>
      successfulData(
        client.POST('/api/v1/runs/{id}/start', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    cancel: (id: string, input: ManualRunCommand, key: string) =>
      successfulData(
        client.POST('/api/v1/runs/{id}/cancel', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    recover: (id: string, input: ManualRecoveryCommand, key: string) =>
      successfulData(
        client.POST('/api/v1/runs/{id}/recover', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    /** Says a step no round can send was done by hand or needs nothing done, or takes that back. */
    recordByHand: (id: string, input: HandRecordCommand, key: string) =>
      successfulData(
        client.POST('/api/v1/runs/{id}/hand-record', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    /** Sends every provenance file of a round that isn't attached. */
    attachRecordFiles: (id: string, input: ManualRunCommand, key: string) =>
      successfulData(
        client.POST('/api/v1/runs/{id}/attach-record-files', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    stopRecordFiles: (id: string, input: ManualRunCommand, key: string) =>
      successfulData(
        client.POST('/api/v1/runs/{id}/stop-record-files', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),
  }
}

export function intakeClient(baseUrl: string, transport: typeof fetch = fetch) {
  const client = typedClient(baseUrl, transport)

  return {
    health: () => successfulData(client.GET('/api/v1/health')),

    readiness: () => successfulData(client.GET('/api/v1/readiness')),

    bootstrap: () => successfulData(client.GET('/api/v1/bootstrap')),
  }
}

/** Signing in and out. Only starting a sign-in works without a session's CSRF token. */
export function sessionClient(
  baseUrl: string,
  csrfToken: string | null,
  transport: typeof fetch = fetch,
) {
  const client = typedClient(baseUrl, transport, csrfToken ?? undefined)

  return {
    start: (input: SignInStartDto) =>
      successfulData(client.POST('/api/v1/session/sign-in', { body: input })),

    /** Reports that the operator used the page, which keeps the session from expiring. */
    active: () => successfulData(client.POST('/api/v1/session/activity')),

    /** Asks InvenTree for the user's permissions again. Read bootstrap for the result. */
    checkAgain: () => successfulData(client.POST('/api/v1/session/check')),

    signOut: () => successfulData(client.POST('/api/v1/session/sign-out')),
  }
}

// The pinned OpenAPI Readable helper drops null-only keys; these named decoders retain the validated wire union.
async function manualWorkspaceResponse(
  operation: Promise<{ data?: unknown }>,
): Promise<ManualWorkspace> {
  const value = await successfulData(operation)
  validate('ManualWorkspace', value)
  return value as ManualWorkspace
}

async function manualPreparationResponse(
  operation: Promise<{ data?: unknown }>,
): Promise<ManualPreparationResult> {
  const value = await successfulData(operation)
  validate('ManualPreparationResult', value)
  return value as ManualPreparationResult
}

async function preparationTreeResponse(
  operation: Promise<{ data?: unknown }>,
): Promise<PreparationTree> {
  const value = await successfulData(operation)
  validate('PreparationTree', value)
  return value as PreparationTree
}

async function manualRunResponse(operation: Promise<{ data?: unknown }>): Promise<ManualRun> {
  const value = await successfulData(operation)
  validate('ManualRun', value)
  return value as ManualRun
}

/** Read-only inbox observations never establish command authority. */
export function inboxClient(baseUrl: string, csrfToken: string, transport: typeof fetch = fetch) {
  const client = typedClient(baseUrl, transport, csrfToken)
  return {
    list: (query: CaptureListQueryDto = {}) =>
      successfulData(client.GET('/api/v1/inbox', { params: { query } })),
    /** Ten-row inbox identities and titles without workflow enrichment, for progressive rendering. */
    listIdentities: (query: CaptureListQueryDto = {}) =>
      successfulData(client.GET('/api/v1/inbox/identities', { params: { query } })),
  }
}

/** The batch's tab counts and need-you items; a read, never command authority. */
export function attentionClient(
  baseUrl: string,
  csrfToken: string,
  transport: typeof fetch = fetch,
) {
  const client = typedClient(baseUrl, transport, csrfToken)
  return {
    read: (batchId: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/attention', { params: { path: { id: batchId } } }),
      ),
  }
}

export function recordsClient(baseUrl: string, csrfToken: string, transport: typeof fetch = fetch) {
  const client = typedClient(baseUrl, transport, csrfToken)
  return {
    read: (batchId: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/records', { params: { path: { id: batchId } } }),
      ),
    /** Mapped records' current values in the target, read on request. */
    existing: (batchId: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/records/existing', {
          params: { path: { id: batchId } },
        }),
      ),
    /** Targeted current values for requested mapped record keys at the displayed batch revision. */
    existingLookup: (batchId: string, body: RecordExistingLookupRequestDto) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/records/existing/lookup', {
          params: { path: { id: batchId } },
          body,
        }),
      ),
    /** Which supplier part a lot on the batch's order goes on it as, and those it could. */
    boughtAs: (batchId: string, lotId: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/lots/{lot_id}/bought-as', {
          params: { path: { id: batchId, lot_id: lotId } },
        }),
      ),
    /** What one existing Part of the batch holds in the target that a change could touch. */
    existingPart: (batchId: string, partPk: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/records/existing/parts/{part_pk}', {
          params: { path: { id: batchId, part_pk: partPk } },
        }),
      ),
  }
}

export function headerClient(baseUrl: string, csrfToken: string, transport: typeof fetch = fetch) {
  const client = typedClient(baseUrl, transport, csrfToken)
  return {
    connection: () => successfulData(client.GET('/api/v1/connection-status')),
    /** Probes now; a check in flight or one in the last 5 seconds returns the latest result. */
    checkConnection: () => successfulData(client.POST('/api/v1/connection-status/check')),

    /** Checks the token against InvenTree, then saves it for every later read. */
    replaceInventoryCredential: (input: InventoryCredentialReplaceDto) =>
      successfulData(client.PUT('/api/v1/inventory-credential', { body: input })),

    /** Deletes the saved token, so reads use the environment token again. */
    revertInventoryCredential: () => successfulData(client.DELETE('/api/v1/inventory-credential')),
    work: (query: HeaderWorkQueryDto = {}) =>
      successfulData(client.GET('/api/v1/header-work', { params: { query } })),
  }
}
