import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentChild } from '#/agents/child/child.ts'
import {
  admitClaudeSession,
  ClaudeEndedBeforeAdmission,
} from '#/agents/session/claude-session-admission.ts'
import {
  SESSION_CAPABILITY_VARIABLE,
  SESSION_MCP_SERVER,
} from '#/agents/session/session-adapters.ts'
import { STAGE_RESEARCH_SESSION_TOOLS } from '#/agents/session/session-runner.service.ts'
import { issueSessionCapability } from '#/agents/tools/capability.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { transaction } from '#/db/database.ts'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { ownedResources } from '@invimport/test-kit/owned'

useSystemClock()

describe('claude-session-admission', () => {
  // web-fetch-agent is the built-in set a 2.1.319 subscription CLI reports; extra-agent is a user agent.
  for (const mode of ['normal', 'web-fetch-agent', 'skills-enabled', 'extra-tool', 'extra-agent']) {
    test(`Claude pre-input admission: ${mode}`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'claude-admission-'))
      const path = join(root, 'provider.cjs')
      const log = join(root, 'events')
      const tools = [
        'status',
        'ask',
        'propose',
        'reply',
        'fetch_evidence',
        'read_inbox',
        'read_batch',
        'record_observation',
        'propose_lot',
        'regroup',
      ]
      await writeFile(
        path,
        await readFile(new URL('../../../tests/fixtures/session-agent.cjs', import.meta.url)),
      )
      await writeFile(join(root, 'fake-session.json'), JSON.stringify({ mode, log, tools }))
      const signal = AbortSignal.timeout(5000)
      const child = new AgentChild(process.execPath, [path], root, {}, signal)
      try {
        if (mode === 'normal' || mode === 'web-fetch-agent') {
          await admitClaudeSession(child, tools, signal)
        } else {
          await expect(admitClaudeSession(child, tools, signal)).rejects.toThrow(
            /agent_(policy|tool)_refused/,
          )
        }
        assert.strictEqual(
          await readFile(log, 'utf8').catch(() => ''),
          '',
          'no user message or tool invocation preceded admission',
        )
      } finally {
        child.endInput()
        await child.close()
        await rm(root, { recursive: true })
      }
    })
  }

  // The VM tests pin no tools, so a fake reporting a fixed list would refuse every stage session.
  test("the fake CLI reports the tool server's tools/list, so a stage session is admitted", async (t) => {
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: 'shared-vm-agent/4' })
    own(() => fixture.dispose())
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      config: fixture.config,
      statusIntervalMs: 0,
    })
    own(() => server.close())
    const capture = await fixture.seedCapture()
    // `/4` seals a `/7` Research input, whose tools are the Research stage's.
    const session = await lotSession(fixture, capture, capture.packetA, {
      profile: {
        id: 'shared-vm-agent/4',
        agent: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
        settingsRevision: '1',
      },
    })
    const token = await transaction(fixture.runner.pool, (client) =>
      issueSessionCapability(client, session.attempt),
    )
    const root = await mkdtemp(join(tmpdir(), 'claude-admission-'))
    own(() => rm(root, { recursive: true }))
    const path = join(root, 'provider.cjs')
    const mcpConfig = join(root, 'mcp.json')
    // The shape `session-adapters.ts` writes for a Claude turn.
    await writeFile(
      mcpConfig,
      JSON.stringify({
        mcpServers: {
          [SESSION_MCP_SERVER]: {
            type: 'http',
            url: server.url,
            headers: { Authorization: `Bearer \${${SESSION_CAPABILITY_VARIABLE}}` },
          },
        },
      }),
    )
    await writeFile(
      path,
      await readFile(new URL('../../../tests/fixtures/session-agent.cjs', import.meta.url)),
    )
    await writeFile(
      join(root, 'fake-session.json'),
      JSON.stringify({ mode: 'normal', log: join(root, 'events') }),
    )
    const signal = AbortSignal.timeout(10000)
    const child = new AgentChild(
      process.execPath,
      [path, '--mcp-config', mcpConfig],
      root,
      { [SESSION_CAPABILITY_VARIABLE]: token },
      signal,
    )
    try {
      await admitClaudeSession(child, STAGE_RESEARCH_SESSION_TOOLS, signal)
    } finally {
      child.endInput()
      await child.close()
    }
  })

  test('a CLI that ends before answering admission is reported as ended, not as a refusal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-admission-'))
    const path = join(root, 'provider.cjs')
    await writeFile(
      path,
      await readFile(new URL('../../../tests/fixtures/session-agent.cjs', import.meta.url)),
    )
    await writeFile(join(root, 'fake-session.json'), JSON.stringify({ mode: 'normal', tools: [] }))
    const signal = AbortSignal.timeout(5000)
    // No transcript was kept for this session, so the CLI can't resume it.
    const child = new AgentChild(process.execPath, [path, '--resume', 'missing'], root, {}, signal)
    try {
      await expect(admitClaudeSession(child, [], signal)).rejects.toThrow(
        ClaudeEndedBeforeAdmission,
      )
    } finally {
      child.endInput()
      await child.close().catch(() => {})
      await rm(root, { recursive: true })
    }
  })
})
