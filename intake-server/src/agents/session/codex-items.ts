import { record } from '#/agents/child/child.ts'
import { NativeSessionError, refusedTool } from '#/agents/failures/failure-model.ts'

/** What one Codex session may use: the app's own MCP server and tools, and the guest's built-ins. */
export interface CodexToolPolicy {
  server: string
  tools: readonly string[]
  guestTools?: boolean
}

/** Item types an app-tools session can produce; anything else, such as a command, is refused. */
const SESSION_ITEM_TYPES = new Set([
  'userMessage',
  'agentMessage',
  'reasoning',
  'contextCompaction',
])

/** The built-in tools a guest tool session also has. */
const GUEST_ITEM_TYPES = new Set(['commandExecution', 'fileChange', 'imageView', 'webSearch'])

/**
 * Codex's own resource listings, which no configuration removes. Admission has shown that the
 * app's server is the only one and has no resources, so they list nothing.
 */
const RESOURCE_LISTINGS = new Set(['list_mcp_resources', 'list_mcp_resource_templates'])

/** The server Codex reports for a listing that names none; a named one is reported by its name. */
const UNNAMED_LISTING_SERVER = 'codex'

/** Whether a listing's arguments name no server. Codex reads a blank name as none. */
function namesNoServer(value: unknown) {
  if (value === null) {
    return true
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const { server } = value as Record<string, unknown>
  return (
    server === undefined ||
    server === null ||
    (typeof server === 'string' && server.trim().length === 0)
  )
}

/** Whether a listing's arguments are exactly this server's name and nothing else. */
function namesOnlyServer(value: unknown, server: string) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const keys = Object.keys(value)
  return keys.length === 1 && (value as Record<string, unknown>).server === server
}

function allowedCall(item: Record<string, unknown>, policy: CodexToolPolicy) {
  if (item.type !== 'mcpToolCall' || typeof item.tool !== 'string') {
    return false
  }
  if (item.server === policy.server) {
    // The app offers no tool with a listing's name, so such a call is Codex's own listing.
    return (
      policy.tools.includes(item.tool) ||
      (RESOURCE_LISTINGS.has(item.tool) && namesOnlyServer(item.arguments, policy.server))
    )
  }
  return (
    item.server === UNNAMED_LISTING_SERVER &&
    RESOURCE_LISTINGS.has(item.tool) &&
    namesNoServer(item.arguments)
  )
}

/** Refuses an item the session's tools can't produce, naming it only from the fixed lists. */
export function requireCodexItem(item: Record<string, unknown>, policy: CodexToolPolicy) {
  const type = typeof item.type === 'string' ? item.type : ''
  if (SESSION_ITEM_TYPES.has(type) || (policy.guestTools && GUEST_ITEM_TYPES.has(type))) {
    return
  }
  if (!allowedCall(item, policy)) {
    throw new NativeSessionError('agent_tool_refused', {
      refusedTool: refusedTool({
        event: 'item',
        type: item.type,
        server: item.server,
        tool: item.tool,
      }),
    })
  }
}

/** The refusal of a request Codex sends the app, such as an approval: a session answers none. */
export function codexRequestRefused(method: unknown) {
  return new NativeSessionError('agent_tool_refused', {
    refusedTool: refusedTool({ event: 'request', type: method }),
  })
}

/** Codex reports empty lists for a server it failed to read, so its capabilities are checked too. */
function declaresResources(app: Record<string, unknown> | undefined) {
  const capabilities = app?.serverCapabilities
  return typeof capabilities === 'object' && capabilities !== null && 'resources' in capabilities
}

function isEmptyList(value: unknown) {
  return Array.isArray(value) && value.length === 0
}

/**
 * Admits a session only when the app's server is the one configured, offers exactly the session's
 * tools and has no resources. `status` is the `mcpServerStatus/list` reply.
 */
export function requireOnlyAppServer(
  configured: Record<string, unknown>,
  status: Record<string, unknown>,
  policy: CodexToolPolicy,
) {
  const servers = Object.keys(configured)
  const listed = Array.isArray(status.data) ? status.data.map(record) : []
  const app = listed.find((server) => server.name === policy.server)
  const tools = Object.keys(record(app?.tools ?? {})).sort()
  const onlyServer =
    servers.length === 1 && servers[0] === policy.server && listed.length === 1 && Boolean(app)
  const exactTools = JSON.stringify(tools) === JSON.stringify([...policy.tools].sort())
  const noResources =
    isEmptyList(app?.resources) && isEmptyList(app?.resourceTemplates) && !declaresResources(app)
  if (!onlyServer || !exactTools || !noResources) {
    throw new NativeSessionError('agent_tool_refused')
  }
}
