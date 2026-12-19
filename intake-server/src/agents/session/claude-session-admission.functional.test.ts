import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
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
  test("the fake CLI reports the tool server's tools/list, so a stage session is admitted", async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-admission-'))
    const path = join(root, 'provider.cjs')
    const log = join(root, 'events')
    // As `tools/server.ts` does: tools/list names only the tools the session's capability offers.
    const listing = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => (body += chunk.toString()))
      req.on('end', () => {
        const { id, method } = JSON.parse(body) as { id: number; method: string }
        assert.strictEqual(method, 'tools/list')
        assert.strictEqual(req.headers.authorization, 'Bearer synthetic-capability')
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: { tools: STAGE_RESEARCH_SESSION_TOOLS.map((name) => ({ name })) },
          }),
        )
      })
    })
    await new Promise<void>((resolve) => listing.listen(0, '127.0.0.1', resolve))
    const { port } = listing.address() as AddressInfo
    const mcpConfig = join(root, 'mcp.json')
    // The shape `session-adapters.ts` writes for a Claude turn.
    await writeFile(
      mcpConfig,
      JSON.stringify({
        mcpServers: {
          [SESSION_MCP_SERVER]: {
            type: 'http',
            url: `http://127.0.0.1:${port}/mcp`,
            headers: { Authorization: `Bearer \${${SESSION_CAPABILITY_VARIABLE}}` },
          },
        },
      }),
    )
    await writeFile(
      path,
      await readFile(new URL('../../../tests/fixtures/session-agent.cjs', import.meta.url)),
    )
    await writeFile(join(root, 'fake-session.json'), JSON.stringify({ mode: 'normal', log }))
    const signal = AbortSignal.timeout(5000)
    const child = new AgentChild(
      process.execPath,
      [path, '--mcp-config', mcpConfig],
      root,
      { [SESSION_CAPABILITY_VARIABLE]: 'synthetic-capability' },
      signal,
    )
    try {
      await admitClaudeSession(child, STAGE_RESEARCH_SESSION_TOOLS, signal)
    } finally {
      child.endInput()
      await child.close()
      listing.close()
      await rm(root, { recursive: true })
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
