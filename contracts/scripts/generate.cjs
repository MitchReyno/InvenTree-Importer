const { mkdir, readFile, writeFile } = require('node:fs/promises')
const { resolve } = require('node:path')
const generateOpenApiTypes = require('@invimport/openapi-generator')
const { COMPONENT_PREFIX, componentSchemas } = require('./schema-references.cjs')
// Pinned Node natively erases the runtime schema module's types; no tsx/tool loader.
const {
  schemas,
  Id,
  PositivePk,
  Revision,
  CursorSequence,
  MEDIA_SOURCE_MAX_BYTES,
  CREDENTIAL_COMMAND_BUDGET_MS,
  CREDENTIAL_SOCKET_MARGIN_MS,
  CREDENTIAL_CLIENT_MARGIN_MS,
  DATASHEET_FETCH_BUDGET_MS,
  DATASHEET_SOCKET_MARGIN_MS,
  DATASHEET_CLIENT_MARGIN_MS,
} = require('../src/index.ts')
const { AskingFieldName } = require('../src/asking-fields.ts')

const SETUP_TIMEOUT_MS = 5000
const CAPTURE_TIMEOUT_MS = 10000
const MANUAL_TIMEOUT_MS = 45000
// Outside the server's fetch and its connection's extra time, so the server's reason arrives first.
const DATASHEET_FETCH_TIMEOUT_MS =
  DATASHEET_FETCH_BUDGET_MS + DATASHEET_SOCKET_MARGIN_MS + DATASHEET_CLIENT_MARGIN_MS
// Exceeds the server's 15-second bounded candidate snapshot plus its context fences.
const CATALOGUE_SNAPSHOT_TIMEOUT_MS = 20000
// Outside the server's wait and its connection's extra time, so the server's refusal arrives first.
const credentialTimeout = (provider) =>
  CREDENTIAL_COMMAND_BUDGET_MS[provider] + CREDENTIAL_SOCKET_MARGIN_MS + CREDENTIAL_CLIENT_MARGIN_MS

function schemaName(reference) {
  if (typeof reference !== 'string' || !reference.startsWith(COMPONENT_PREFIX)) {
    throw new Error('client_schema_reference_required')
  }
  const name = reference.slice(COMPONENT_PREFIX.length)
  if (!Object.hasOwn(schemas, name)) {
    throw new Error('unregistered_client_schema')
  }

  return name
}

// What each path parameter takes, by its name. A route whose parameter differs declares it itself.
const PATH_PARAMETER_SCHEMAS = {
  ...Object.fromEntries(
    [
      'id',
      'attemptId',
      'batchId',
      'failureId',
      'flagId',
      'jobId',
      'lotId',
      'proposalId',
      'questionId',
      'resourceId',
    ].map((name) => [name, Id]),
  ),
  category_pk: PositivePk,
  field: AskingFieldName,
  index: { type: 'integer', minimum: 1, maximum: 5 },
  lot_id: Id,
  model: schemas.CatalogueModel,
  part_pk: PositivePk,
  provider: schemas.ProviderCheckResult.properties.provider,
  seq: Revision,
  size: { type: 'string', enum: ['view', 'thumb'] },
  // Any int64, 0 included: a turn outside `1..turn_count` is not found, not invalid.
  turn: CursorSequence,
}

const pathParameter = (name, schema) => ({ name, in: 'path', required: true, schema })

/** A path's parameters in its own order: the one the route declares, or the one its name means. */
function pathParameters(path, declared = []) {
  const names = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1])
  const unused = declared.find((parameter) => !names.includes(parameter.name))
  if (unused) {
    throw new Error(`path_parameter_not_in_path:${path}:${unused.name}`)
  }
  return names.map((name) => {
    const own = declared.find((parameter) => parameter.name === name)
    if (!own && !Object.hasOwn(PATH_PARAMETER_SCHEMAS, name)) {
      throw new Error(`unmapped_path_parameter:${path}:${name}`)
    }
    return own ?? pathParameter(name, PATH_PARAMETER_SCHEMAS[name])
  })
}

function clientPolicies(paths) {
  const policies = []
  for (const [path, item] of Object.entries(paths)) {
    for (const method of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']) {
      const operation = item[method]
      if (!operation) {
        continue
      }
      const successes = Object.entries(operation.responses).filter(([status]) =>
        /^2\d\d$/.test(status),
      )
      if (successes.length !== 1) {
        throw new Error('client_operation_requires_one_success_schema')
      }
      const [successStatus, success] = successes[0]
      const representations = Object.entries(success.content ?? {})
      if (operation['x-intake-browser-resource'] === true) {
        const [mediaType, representation] = representations[0] ?? []
        if (
          method !== 'get' ||
          operation.requestBody ||
          successStatus !== '200' ||
          representations.length < 1 ||
          !representations.every(
            ([type, value]) =>
              ['application/octet-stream', 'image/png', 'image/webp'].includes(type) &&
              value?.schema?.type === 'string' &&
              value.schema.format === 'binary',
          ) ||
          !mediaType ||
          !representation
        ) {
          throw new Error('invalid_browser_resource_representation')
        }
        continue
      }
      if (representations.length !== 1 || representations[0][0] !== 'application/json') {
        throw new Error('client_json_response_required')
      }
      const policy = operation['x-intake-client']
      if (
        !policy ||
        !Number.isSafeInteger(policy.timeoutMs) ||
        policy.timeoutMs <= 0 ||
        !['typed', 'setup'].includes(policy.errorMode)
      ) {
        throw new Error('client_operation_policy_required')
      }
      const responseSchema = schemaName(success.content['application/json'].schema.$ref)
      const requestContent = operation.requestBody?.content
      const requestReference = requestContent?.['application/json']?.schema.$ref
      const rawBody = requestContent?.['application/octet-stream']?.schema
      if (
        requestContent &&
        (Object.keys(requestContent).length !== 1 ||
          (!requestReference && !(rawBody?.type === 'string' && rawBody.format === 'binary')))
      ) {
        throw new Error('unsupported_client_request_representation')
      }
      policies.push([
        `${method.toUpperCase()} ${path}`,
        {
          ...operation['x-intake-client'],
          responseSchema,
          ...(requestReference ? { requestSchema: schemaName(requestReference) } : {}),
          ...(rawBody ? { requestMediaType: 'application/octet-stream' } : {}),
        },
      ])
    }
  }
  return policies
}

/** A branch that only requires fields its object already declares: a rule no type can state. */
function requirementOnly(branch) {
  return (
    Object.keys(branch).every((key) => key === 'required' || key === 'properties') &&
    Object.values(branch.properties ?? {}).every((value) => value === true)
  )
}

/**
 * The document the declarations are generated from: an object's `anyOf` that only requires one of
 * its own fields would otherwise become a union replacing the object. `openapi.json` keeps it.
 */
function typeDocument(node) {
  if (Array.isArray(node)) {
    return node.map(typeDocument)
  }
  if (node === null || typeof node !== 'object') {
    return node
  }
  const dropped = node.properties && Array.isArray(node.anyOf) && node.anyOf.every(requirementOnly)
  return Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => !(dropped && key === 'anyOf'))
      .map(([key, value]) => [key, typeDocument(value)]),
  )
}

async function writeArtifacts(files) {
  await mkdir(resolve(__dirname, '../generated'), { recursive: true })
  for (const [name, value] of Object.entries(files)) {
    const path = resolve(__dirname, '../generated', name)
    if (process.argv.includes('--check')) {
      if ((await readFile(path, 'utf8')) !== value) {
        throw new Error(`generated_contract_drift:${name}`)
      }
    } else {
      await writeFile(path, value)
    }
  }
}

async function main() {
  const response = (name) => ({
    description: name,
    content: { 'application/json': { schema: { $ref: `${COMPONENT_PREFIX}${name}` } } },
  })
  const get = (output, timeoutMs = MANUAL_TIMEOUT_MS, errorMode = 'typed') => ({
    'x-intake-client': { timeoutMs, errorMode },
    responses: { 200: response(output), default: response('ErrorDto') },
  })
  const commandResponses = (output, status = '200') => ({
    [status]: response(output),
    400: response('ErrorDto'),
    403: response('ErrorDto'),
    409: response('ErrorDto'),
    412: response('ErrorDto'),
    422: response('ErrorDto'),
    default: response('ErrorDto'),
  })
  const post = (input, output, status = '200', timeoutMs = MANUAL_TIMEOUT_MS) => ({
    'x-intake-client': { timeoutMs, errorMode: 'typed' },
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: `${COMPONENT_PREFIX}${input}` } } },
    },
    responses: commandResponses(output, status),
  })
  const bodiless = (output) => ({
    'x-intake-client': { timeoutMs: CAPTURE_TIMEOUT_MS, errorMode: 'typed' },
    responses: commandResponses(output),
  })
  const browserResource = (mediaTypes, description, extra = {}) => ({
    'x-intake-browser-resource': true,
    description,
    ...(extra.parameters ? { parameters: extra.parameters } : {}),
    responses: {
      200: {
        description,
        ...(extra.revalidated ? { headers: { ETag: { schema: { type: 'string' } } } } : {}),
        content: Object.fromEntries(
          [mediaTypes]
            .flat()
            .map((mediaType) => [mediaType, { schema: { type: 'string', format: 'binary' } }]),
        ),
      },
      ...(extra.revalidated
        ? { 304: { description: 'Unchanged since the If-None-Match validator.' } }
        : {}),
      default: response('ErrorDto'),
    },
  })
  const renditionSize = {
    name: 'size',
    in: 'query',
    required: false,
    description: 'Display rendition; a size not yet rendered is served by the full page.',
    schema: { type: 'string', enum: ['thumb', 'card', 'view', 'full'] },
  }
  const document = {
    openapi: '3.1.0',
    info: { title: 'Bench Intake foundation', version: 'bench-intake-app/1' },
    paths: {
      '/api/v1/health': { get: get('Health', 10000, 'setup') },
      '/api/v1/readiness': { get: get('Readiness', SETUP_TIMEOUT_MS, 'setup') },
      '/api/v1/bootstrap': {
        get: get('Bootstrap', SETUP_TIMEOUT_MS, 'setup'),
      },
      '/api/v1/session/sign-in': {
        post: post('SignInStart', 'SignInStarted', '200', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/session/activity': {
        post: bodiless('SignInActivity'),
      },
      '/api/v1/session/check': {
        post: bodiless('SignInChecked'),
      },
      '/api/v1/session/sign-out': {
        post: bodiless('SignedOut'),
      },
      '/api/v1/inbox': {
        get: {
          ...get('InboxList'),
          parameters: [
            { name: 'q', in: 'query', schema: schemas.CaptureListQuery.properties.q },
            { name: 'archived', in: 'query', schema: schemas.CaptureListQuery.properties.archived },
            { name: 'offset', in: 'query', schema: schemas.CaptureListQuery.properties.offset },
          ],
        },
      },
      '/api/v1/inbox/identities': {
        get: {
          ...get('CaptureList', CAPTURE_TIMEOUT_MS),
          parameters: [
            { name: 'q', in: 'query', schema: schemas.CaptureListQuery.properties.q },
            { name: 'archived', in: 'query', schema: schemas.CaptureListQuery.properties.archived },
            { name: 'offset', in: 'query', schema: schemas.CaptureListQuery.properties.offset },
          ],
        },
      },
      '/api/v1/batches': {
        get: {
          ...get('CaptureList', CAPTURE_TIMEOUT_MS),
          parameters: [
            { name: 'q', in: 'query', schema: schemas.CaptureListQuery.properties.q },
            { name: 'archived', in: 'query', schema: schemas.CaptureListQuery.properties.archived },
            { name: 'offset', in: 'query', schema: schemas.CaptureListQuery.properties.offset },
          ],
        },
        post: post('BatchCreate', 'CaptureSnapshot', '201', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}': {
        get: get('CaptureSnapshot', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/edits': {
        post: post('CaptureEdit', 'CaptureSnapshot', '200', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/field-answers': {
        post: post('FieldAnswer', 'CaptureSnapshot', '200', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/observations': {
        post: post('CaptureObserve', 'CaptureObservation', '201', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/catalogue/{model}': {
        get: {
          ...get('CatalogueSearch', CAPTURE_TIMEOUT_MS),
          parameters: [
            { name: 'q', in: 'query', required: true, schema: schemas.CatalogueQuery.properties.q },
          ],
        },
      },
      '/api/v1/batches/{id}/catalogue/{model}/candidates': {
        get: get('CatalogueCandidates', CATALOGUE_SNAPSHOT_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/categories/{category_pk}/mappings': {
        get: get('CategoryMappings', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/catalogue/{model}': {
        get: {
          ...get('CatalogueSearch', CAPTURE_TIMEOUT_MS),
          parameters: [
            { name: 'q', in: 'query', required: true, schema: schemas.CatalogueQuery.properties.q },
          ],
        },
      },
      '/api/v1/catalogue/{model}/candidates': {
        get: get('CatalogueCandidates', CATALOGUE_SNAPSHOT_TIMEOUT_MS),
      },
      '/api/v1/batch-defaults': {
        get: get('BatchDefaults', CAPTURE_TIMEOUT_MS),
        put: post('BatchDefaultsUpdate', 'BatchDefaults', '200', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/connection-status': { get: get('ConnectionStatus', CAPTURE_TIMEOUT_MS) },
      '/api/v1/connection-status/check': {
        post: {
          'x-intake-client': { timeoutMs: 20000, errorMode: 'typed' },
          responses: commandResponses('ConnectionStatus'),
        },
      },
      '/api/v1/inventory-credential': {
        put: post('InventoryCredentialReplace', 'InventoryCredential', '200', CAPTURE_TIMEOUT_MS),
        delete: {
          'x-intake-client': { timeoutMs: CAPTURE_TIMEOUT_MS, errorMode: 'typed' },
          responses: commandResponses('InventoryCredential'),
        },
      },
      '/api/v1/header-work': {
        get: {
          ...get('HeaderWork', CAPTURE_TIMEOUT_MS),
          parameters: [{ name: 'batch_id', in: 'query', schema: Id }],
        },
      },
      '/api/v1/agent-settings': {
        get: get('AgentSettings', CAPTURE_TIMEOUT_MS),
        put: post('AgentSettingsUpdate', 'AgentSettingsSaveResult', '200', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/agent-sessions/{attemptId}/failures/{failureId}': {
        get: {
          ...get('SessionFailure', CAPTURE_TIMEOUT_MS),
          parameters: [
            {
              name: 'job_id',
              in: 'query',
              description:
                "The lot whose view of the session the recovery is for: the attempt's own job by default, or a lot of its group.",
              schema: Id,
            },
          ],
        },
      },
      '/api/v1/agent-sessions/{attemptId}/raw-output': {
        get: get('RawOutputTurnList', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/agent-sessions/{attemptId}/raw-output/{turn}': {
        get: get('RawOutputTurn', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/agent-sessions': {
        get: {
          ...get('AgentSessionList', CAPTURE_TIMEOUT_MS),
          parameters: [
            {
              name: 'before',
              in: 'query',
              description: 'The cursor of the page read last; returns the next page.',
              schema: schemas.AgentSessionCursor,
            },
            { name: 'filter', in: 'query', schema: schemas.AgentSessionQuery.properties.filter },
            { name: 'batch_id', in: 'query', schema: Id },
            {
              name: 'day_start',
              in: 'query',
              description: "The start of the browser's local day, for Done today.",
              schema: schemas.AgentSessionQuery.properties.day_start,
            },
            {
              name: 'day_end',
              in: 'query',
              description: "The end of the browser's local day, exclusive.",
              schema: schemas.AgentSessionQuery.properties.day_end,
            },
            {
              name: 'include_display',
              in: 'query',
              description:
                'Opt in to bulk-resolved batch titles, subject labels and live-lot eligibility.',
              schema: schemas.AgentSessionQuery.properties.include_display,
            },
          ],
        },
      },
      '/api/v1/agents/providers/{provider}/check': {
        post: post('ProviderCheck', 'ProviderCheckResult', '200', credentialTimeout('codex')),
      },
      '/api/v1/agents/readiness': { get: get('AgentReadiness', CAPTURE_TIMEOUT_MS) },
      '/api/v1/agents/provider-status': {
        get: {
          ...get('ProviderStatus', CAPTURE_TIMEOUT_MS),
          parameters: [
            {
              name: 'credentials',
              in: 'query',
              description: 'Include version identities and API key status.',
              schema: schemas.ProviderStatusQuery.properties.credentials,
            },
          ],
        },
      },
      '/api/v1/agents/credentials/holds': {
        get: get('CredentialHolds', CAPTURE_TIMEOUT_MS),
        post: post('CredentialCheck', 'CredentialHold', '200', credentialTimeout('codex')),
      },
      '/api/v1/agents/credentials/holds/release': {
        post: post('CredentialRelease', 'CredentialReleased', '200', credentialTimeout('claude')),
      },
      '/api/v1/agents/credentials/holds/codex': {
        post: post(
          'CodexHoldCommand',
          'CodexSignInCommandResult',
          '200',
          credentialTimeout('codex'),
        ),
      },
      '/api/v1/agents/credentials/holds/codex/status': {
        post: post('CodexHoldPoll', 'CodexHoldStatus', '200', credentialTimeout('codex')),
      },
      '/api/v1/agents/sign-in-failures': {
        get: get('ProviderSignInFailures', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/agents/models': { get: get('AgentModelCatalog', CAPTURE_TIMEOUT_MS) },
      '/api/v1/agents/models/refresh': {
        post: post(
          'AgentModelCatalogRefresh',
          'AgentModelCatalogRefreshReceipt',
          '202',
          CAPTURE_TIMEOUT_MS,
        ),
      },
      '/api/v1/agents/pause': {
        put: post('AgentPauseUpdate', 'AgentPauseAll', '200', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/agents/instructions': {
        post: {
          'x-intake-client': { timeoutMs: CAPTURE_TIMEOUT_MS, errorMode: 'typed' },
          responses: commandResponses('InstructionDelivery', '200'),
        },
      },
      '/api/v1/batches/{id}/agents/pause': {
        put: post('AgentPauseUpdate', 'AgentPause', '200', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/processing-activity': { get: get('ProcessingActivity', CAPTURE_TIMEOUT_MS) },
      '/api/v1/batches/{id}/processing': {
        get: get('ProcessingSnapshot', CAPTURE_TIMEOUT_MS),
        post: post('ProcessingStart', 'ProcessingCommandReceipt', '202'),
      },
      '/api/v1/batches/{id}/field-questions': {
        get: get('FieldQuestions', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/flags': { get: get('LotFlags', CAPTURE_TIMEOUT_MS) },
      '/api/v1/batches/{id}/flags/{flagId}/resolution': {
        post: post('FlagResolution', 'FlagResolutionReceipt', '200', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/processing/images': {
        get: get('ProcessingImagesReview', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/processing/{jobId}/cancellation': {
        post: post('ProcessingCancellation', 'ProcessingCommandReceipt', '200', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/processing/activity': {
        get: {
          ...get('BatchActivity', CAPTURE_TIMEOUT_MS),
          parameters: [
            {
              name: 'limit',
              in: 'query',
              description: 'How many of the newest entries to return.',
              schema: schemas.BatchActivityQuery.properties.limit,
            },
          ],
        },
      },
      '/api/v1/batches/{id}/processing/{jobId}/attempts/{attemptId}/brief': {
        get: get('SessionHistoryBrief', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/processing/{jobId}/history': {
        get: {
          ...get('SessionHistory', CAPTURE_TIMEOUT_MS),
          parameters: [
            {
              name: 'before',
              in: 'query',
              description: 'The cursor of the page read last; returns the next older page.',
              schema: schemas.SessionHistoryCursor,
            },
            {
              name: 'attempt_id',
              in: 'query',
              description: 'Only this session of the job; all of its sessions without it.',
              schema: schemas.SessionHistoryQuery.properties.attempt_id,
            },
          ],
        },
      },
      '/api/v1/batches/{id}/processing/{jobId}/replacement': {
        post: post('SessionReplacement', 'ProcessingCommandReceipt', '202', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/processing/{jobId}/inbox': {
        post: {
          ...post('SessionInboxSubmission', 'SessionInboxReceipt', '200', CAPTURE_TIMEOUT_MS),
          parameters: ['receipt_only', 'record_key', 'capture_revision'].map((name) => ({
            name,
            in: 'query',
            schema: schemas.SessionInboxQuery.properties[name],
          })),
        },
      },
      '/api/v1/batches/{id}/questions/{questionId}/answers': {
        post: post('ProcessingAnswer', 'ProcessingAnswerReceipt'),
      },
      '/api/v1/batches/{id}/match': { get: get('BatchMatch', CAPTURE_TIMEOUT_MS) },
      '/api/v1/batches/{id}/match/questions/{questionId}/answers': {
        post: post('MatchAnswer', 'MatchAnswerReceipt', '200', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/match/answers': {
        post: post('MatchBatchAnswer', 'MatchAnswerReceipt', '200', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/match/checks': {
        post: post('MatchCheck', 'MatchCheckReceipt', '202', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/match/lots/{lotId}/question': {
        post: post('MatchReopen', 'MatchCheckReceipt', '200', CAPTURE_TIMEOUT_MS),
      },
      '/api/v1/batches/{batchId}/media': { get: get('MediaSnapshot') },
      '/api/v1/batches/{batchId}/media/removal-impact': {
        get: {
          ...get('MediaRemovalImpact'),
          parameters: [
            {
              name: 'evidence_ids',
              in: 'query',
              required: true,
              description: 'Comma-separated evidence IDs, each named once.',
              schema: { type: 'string', minLength: 36, maxLength: 7399 },
            },
          ],
        },
      },
      '/api/v1/batches/{batchId}/media/commands': { post: post('MediaEdit', 'MediaSnapshot') },
      '/api/v1/batches/{batchId}/media/datasheets': {
        post: post('MediaDatasheetFetch', 'MediaReceipt', '200', DATASHEET_FETCH_TIMEOUT_MS),
      },
      '/api/v1/batches/{batchId}/media/originals': {
        post: {
          'x-intake-client': { timeoutMs: MANUAL_TIMEOUT_MS, errorMode: 'typed' },
          responses: commandResponses('MediaReceipt'),
          parameters: [
            { name: 'x-intake-media-revision', in: 'header', required: true, schema: Revision },
            {
              name: 'x-intake-media-label',
              in: 'header',
              required: true,
              schema: { type: 'string', minLength: 1, maxLength: 3072 },
              description: 'Percent-encoded UTF-8 label, decoded and validated by the server.',
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' },
                'x-intake-max-bytes': MEDIA_SOURCE_MAX_BYTES,
              },
            },
          },
        },
      },
      '/api/v1/batches/{batchId}/media/versions/{resourceId}': {
        get: browserResource(
          'application/octet-stream',
          'Private forced download; use a browser resource URL.',
        ),
      },
      '/api/v1/batches/{batchId}/media/previews/{resourceId}': {
        get: browserResource(
          ['image/png', 'image/webp'],
          'Private image preview, revalidated by digest; use a browser resource URL.',
          { parameters: [renditionSize], revalidated: true },
        ),
      },
      '/api/v1/batches/{batchId}/processing/sessions/{jobId}/photo-views/{attemptId}/{seq}/crop': {
        get: browserResource(
          'image/png',
          "A session's photo view recut from its page preview at the size delivered; use a browser resource URL.",
          { revalidated: true },
        ),
      },
      '/api/v1/batches/{batchId}/processing/sessions/{jobId}/questions/{questionId}/figures/{index}/{size}':
        {
          get: browserResource(
            'image/webp',
            "A question figure's rendered view or thumbnail (size view or thumb, index 1 to 5); use a browser resource URL.",
            { revalidated: true },
          ),
        },
      '/api/v1/batches/{batchId}/processing/proposals/{proposalId}/figures/{field}/{index}/{size}':
        {
          get: browserResource(
            'image/webp',
            "A field question figure's rendered view or thumbnail (size view or thumb), by its Examine record, field and index 1 to 5; use a browser resource URL.",
            { revalidated: true },
          ),
        },
      '/api/v1/batches/{batchId}/processing/images/{proposalId}/crops/{index}/{size}': {
        parameters: [pathParameter('index', { type: 'integer', minimum: 1, maximum: 10 })],
        get: browserResource(
          'image/webp',
          "The app's rendering of an Images proposal's crop recipe (size view or thumb, index 1 to 10); use a browser resource URL.",
          { revalidated: true },
        ),
      },
      '/api/v1/batches/{batchId}/media/observations/{resourceId}/crop': {
        get: browserResource(
          ['image/png', 'image/webp'],
          "An observation's region, cut at full resolution and sized; use a browser resource URL.",
          {
            parameters: [
              renditionSize,
              {
                name: 'rev',
                in: 'query',
                required: false,
                description:
                  'Region revision; a revision other than the current region is refused.',
                schema: { type: 'string', pattern: '^[a-f0-9-]{36}(-\\d{1,9}){5}$' },
              },
            ],
            revalidated: true,
          },
        ),
      },
      '/api/v1/activity': { get: get('ManualActivity') },
      '/api/v1/batches/{id}/manual': { get: get('ManualWorkspace') },
      '/api/v1/batches/{id}/lots/{lot_id}/bought-as': {
        get: get('LotBoughtAs', CATALOGUE_SNAPSHOT_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/reviews': { post: post('ManualScope', 'ManualReviewResult') },
      '/api/v1/batches/{id}/preparations': {
        post: post('ManualPrepareScope', 'ManualPreparationResult'),
      },
      '/api/v1/preparations/{id}/approvals': { post: post('Approval', 'ManualAccepted') },
      '/api/v1/preparation-issue-pages/{id}': { get: get('PreparationIssuePage') },
      '/api/v1/preparations/{id}/tree': { get: get('PreparationTree') },
      '/api/v1/runs/{id}': { get: get('ManualRun') },
      '/api/v1/runs/{id}/start': { post: post('ManualRunCommand', 'ManualAccepted') },
      '/api/v1/runs/{id}/cancel': { post: post('ManualRunCommand', 'ManualAccepted') },
      '/api/v1/runs/{id}/recover': { post: post('ManualRecoveryCommand', 'ManualAccepted') },
      '/api/v1/runs/{id}/hand-record': { post: post('HandRecordCommand', 'ManualAccepted') },
      '/api/v1/runs/{id}/attach-record-files': {
        post: post('ManualRunCommand', 'ManualAccepted'),
      },
      '/api/v1/runs/{id}/stop-record-files': { post: post('ManualRunCommand', 'ManualAccepted') },
      '/api/v1/batches/{id}/operator-review': { get: get('OperatorReview') },
      '/api/v1/batches/{id}/attention': { get: get('BatchAttention', CAPTURE_TIMEOUT_MS) },
      '/api/v1/batches/{id}/records': { get: get('BatchRecords', CAPTURE_TIMEOUT_MS) },
      // Reads the target record by record, so it takes the catalogue snapshot's budget.
      '/api/v1/batches/{id}/records/existing': {
        get: get('RecordExistingValues', CATALOGUE_SNAPSHOT_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/records/existing/lookup': {
        post: post(
          'RecordExistingLookupRequest',
          'RecordExistingValues',
          '200',
          CATALOGUE_SNAPSHOT_TIMEOUT_MS,
        ),
      },
      '/api/v1/batches/{id}/records/existing/parts/{part_pk}': {
        get: get('ExistingPartHoldings', CATALOGUE_SNAPSHOT_TIMEOUT_MS),
      },
      '/api/v1/batches/{id}/issue-dispositions': {
        post: post('IssueDisposition', 'OperatorReview'),
      },
      '/api/v1/batches/{id}/bulk-edits': { post: post('BulkEdit', 'BulkEditResult') },
      '/api/v1/batches/{id}/restructures': { post: post('Restructure', 'RestructureResult') },
      '/api/v1/batches/{id}/instructions': { post: post('InstructionEdit', 'OperatorReview') },
    },
    components: { schemas: componentSchemas(schemas) },
  }
  for (const [path, item] of Object.entries(document.paths)) {
    const parameters = pathParameters(path, item.parameters)
    if (parameters.length > 0) {
      item.parameters = parameters
    }
  }
  const declarations = await generateOpenApiTypes(
    typeDocument(JSON.parse(JSON.stringify(document))),
  )
  const aliases = Object.keys(schemas).map(
    (name) => `export type ${name} = components['schemas']['${name}']`,
  )
  const files = {
    'openapi.json': JSON.stringify(document, null, 2) + '\n',
    'api.d.ts': declarations + '\n' + aliases.join('\n') + '\n',
    'operations.ts': `// Generated by contracts/scripts/generate.cjs; do not edit.
import type { ClientOperation } from '../src/client-policy.ts'
export const clientOperations = new Map<string, ClientOperation>(${JSON.stringify(clientPolicies(document.paths), null, 2)})
`,
    'client.ts': `// Generated by contracts/scripts/generate.cjs; do not edit.
export { captureClient, catalogueClient, batchDefaultsClient, inboxClient, headerClient, attentionClient, recordsClient, manualClient, intakeClient, sessionClient, IntakeRequestError } from '../src/client.ts'
export { agentsClient } from '../src/client-agents.ts'
export { processingClient } from '../src/client-processing.ts'
export { mediaClient } from '../src/client-media.ts'
export { operatorReviewClient } from '../src/client-operator-review.ts'
`,
  }
  await writeArtifacts(files)
}
module.exports = { clientPolicies, pathParameters }

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  })
}
