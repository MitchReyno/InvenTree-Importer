import { assert, describe, test } from 'vitest'
import { NativeSessionError, type RefusedToolDto } from '#/agents/failures/failure-model.ts'
import { codexRequestRefused, requireCodexItem, requireOnlyAppServer } from './codex-items.ts'

describe('codex-items', () => {
  const host = { server: 'intake', tools: ['status', 'propose'] }
  const guest = { ...host, guestTools: true }

  /** The refusal `act` ends with, or undefined when it is allowed. */
  function refusal(act: () => void) {
    try {
      act()
    } catch (error) {
      assert.ok(error instanceof NativeSessionError)
      assert.strictEqual(error.code, 'agent_tool_refused')
      return error
    }
    return undefined
  }

  const refusedItem = (item: Record<string, unknown>, policy: typeof host = host) =>
    refusal(() => requireCodexItem(item, policy))

  // The frames codex-cli 0.166.0 wrote in a recorded turn, with the fields that differ by event.
  const listing = (tool: string, changes: Record<string, unknown> = {}) => ({
    type: 'mcpToolCall',
    id: 'exec-1',
    server: 'codex',
    tool,
    status: 'inProgress',
    arguments: {},
    appContext: null,
    mcpAppUi: null,
    pluginId: null,
    readOnlyHint: null,
    result: null,
    error: null,
    durationMs: null,
    ...changes,
  })
  const completed = (key: string) => ({
    status: 'completed',
    durationMs: 7,
    result: {
      content: [{ type: 'text', text: JSON.stringify({ [key]: [] }) }],
      structuredContent: null,
      _meta: null,
    },
  })
  const LISTINGS = [
    ['list_mcp_resources', 'resources'],
    ['list_mcp_resource_templates', 'resourceTemplates'],
  ] as const

  test("Codex's own empty resource listings are allowed as they start and complete", () => {
    for (const policy of [host, guest]) {
      for (const [tool, key] of LISTINGS) {
        assert.isUndefined(refusedItem(listing(tool), policy), tool)
        assert.isUndefined(refusedItem(listing(tool, completed(key)), policy), tool)
      }
    }
    // A cursor without a server fails inside Codex and names no server.
    const failed = { arguments: { cursor: 'x' }, status: 'failed', error: { message: 'x' } }
    assert.isUndefined(refusedItem(listing('list_mcp_resources', failed)))
  })

  test('a listing is allowed only while its arguments name no server', () => {
    for (const named of [null, {}, { server: null }, { server: '' }, { server: ' ' }]) {
      const item = listing('list_mcp_resources', { arguments: named })
      assert.isUndefined(refusedItem(item), JSON.stringify(named))
    }
    for (const named of [
      undefined,
      'intake',
      [],
      { server: 'codex' },
      { server: 'intake' },
      { server: 'other' },
      { server: ['other'] },
    ]) {
      const item = listing('list_mcp_resources', { arguments: named })
      assert.ok(refusedItem(item), JSON.stringify(named))
    }
  })

  test('the listing names are refused on any other server, and by any other item type', () => {
    for (const [tool] of LISTINGS) {
      for (const server of ['intake', 'other', 'Codex', 'codex ', '', null, undefined, ['codex']]) {
        for (const policy of [host, guest]) {
          assert.ok(refusedItem(listing(tool, { server }), policy), `${tool} on ${server}`)
        }
      }
      for (const type of ['dynamicToolCall', 'functionCallOutput', 'McpToolCall', 'mcpToolCall ']) {
        assert.ok(refusedItem(listing(tool, { type })), type)
      }
    }
  })

  test('every other tool of the codex server is refused, near-miss names included', () => {
    for (const tool of [
      'read_mcp_resource',
      'request_user_input',
      // An app tool is the app's only on its own server.
      'status',
      'list_mcp_resource',
      'list_mcp_resources ',
      'List_mcp_resources',
      'list_mcp_resources_templates',
      'list_mcp_resource_template',
      'mcp__codex__list_mcp_resources',
      '',
    ]) {
      for (const policy of [host, guest]) {
        assert.ok(refusedItem(listing(tool), policy), tool)
      }
    }
    assert.ok(refusedItem(listing('list_mcp_resources', { tool: ['list_mcp_resources'] })))
  })

  test("the session's own items and app tools are allowed, and VM tools only in the VM", () => {
    for (const type of ['userMessage', 'agentMessage', 'reasoning', 'contextCompaction']) {
      assert.isUndefined(refusedItem({ type }))
    }
    assert.isUndefined(refusedItem({ type: 'mcpToolCall', server: 'intake', tool: 'propose' }))
    assert.ok(refusedItem({ type: 'mcpToolCall', server: 'intake', tool: 'shell' }))
    for (const type of ['commandExecution', 'fileChange', 'imageView', 'webSearch']) {
      assert.isUndefined(refusedItem({ type }, guest), type)
      assert.ok(refusedItem({ type }), type)
    }
    // A type that isn't text is refused, even when its text form is an allowed type.
    assert.ok(refusedItem({ type: ['reasoning'] }, guest))
    assert.ok(refusedItem({}))
  })

  test('a refusal names what was refused from fixed lists, and nothing the model wrote', () => {
    const cases: [Record<string, unknown>, RefusedToolDto][] = [
      [
        { type: 'commandExecution', command: 'secret' },
        { event: 'item', type: 'commandExecution', server: null, tool: null },
      ],
      [
        listing('read_mcp_resource', { server: 'intake', arguments: { uri: 'secret' } }),
        { event: 'item', type: 'mcpToolCall', server: 'intake', tool: 'read_mcp_resource' },
      ],
      [
        listing('secret', { server: 'secret' }),
        { event: 'item', type: 'mcpToolCall', server: 'unknown', tool: 'unknown' },
      ],
      [
        { type: 'secret', server: 'intake', tool: 'read_mcp_resource' },
        { event: 'item', type: 'unknown', server: null, tool: null },
      ],
    ]
    for (const [item, expected] of cases) {
      const error = refusedItem(item)
      assert.deepEqual(error?.refusedTool, expected)
      assert.notInclude(JSON.stringify({ ...error, message: error?.message }), 'secret')
    }
  })

  test('a request Codex sends is refused by its listed method', () => {
    const named = codexRequestRefused('item/tool/requestUserInput')
    assert.strictEqual(named.code, 'agent_tool_refused')
    assert.deepEqual(named.refusedTool, {
      event: 'request',
      type: 'item/tool/requestUserInput',
      server: null,
      tool: null,
    })
    for (const method of ['secret/method', 7, undefined]) {
      assert.strictEqual(codexRequestRefused(method).refusedTool?.type, 'unknown')
    }
  })

  test("admission needs the app's server alone, with exactly its tools and no resources", () => {
    const app = {
      name: 'intake',
      serverCapabilities: { tools: { listChanged: true } },
      tools: { status: {}, propose: {} },
      resources: [],
      resourceTemplates: [],
    }
    const admit = (servers: unknown[], configured: Record<string, unknown> = { intake: {} }) =>
      refusal(() => requireOnlyAppServer(configured, { data: servers }, host))

    assert.isUndefined(admit([app]))
    // Codex gives null while it has no capabilities to report.
    assert.isUndefined(admit([{ ...app, serverCapabilities: null }]))
    for (const [name, servers, configured] of [
      ['a resource', [{ ...app, resources: [{ uri: 'x://y', name: 'y' }] }]],
      ['a template', [{ ...app, resourceTemplates: [{ uriTemplate: 'x://{y}', name: 'y' }] }]],
      ['a resources capability', [{ ...app, serverCapabilities: { tools: {}, resources: {} } }]],
      ['no resource list', [{ ...app, resources: undefined }]],
      ['no template list', [{ ...app, resourceTemplates: undefined }]],
      ['an extra tool', [{ ...app, tools: { ...app.tools, shell: {} } }]],
      ['a missing tool', [{ ...app, tools: { status: {} } }]],
      ['no tools', [{ ...app, tools: undefined }]],
      ['another listed server', [app, { ...app, name: 'other' }]],
      ['a listed server of another name', [{ ...app, name: 'codex' }]],
      ['no listed server', []],
      ['another configured server', [app], { intake: {}, other: {} }],
      ['no configured server', [app], {}],
    ] as [string, unknown[], Record<string, unknown>?][]) {
      assert.ok(admit(servers, configured), name)
    }
    assert.ok(refusal(() => requireOnlyAppServer({ intake: {} }, {}, host)))
  })
})
