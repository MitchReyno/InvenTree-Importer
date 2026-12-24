import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { mkdtemp, rm, readdir, chmod, writeFile, unlink, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import {
  requireCodexSessionVersion,
  requireClaudeSessionConfig,
  requireCodexSessionConfig,
  requireCodexThreadPolicy,
  rememberAdmission,
  hasAdmission,
} from '#/agents/session/session-admission.ts'

useSystemClock()

describe('session-admission', () => {
  test('unknown or malformed native versions are refused', () => {
    requireCodexSessionVersion('bench_intake/0.166.0 (test)')
    for (const version of [
      undefined,
      '',
      'bench_intake/0.166.1',
      'bench_intake/0.166.0-dev',
      'other/0.166.0',
    ]) {
      assert.throws(() => requireCodexSessionVersion(version), /agent_version_unqualified/)
    }
  })

  test('configuration admission rejects absent, ignored and widened settings', () => {
    const config = {
      approval_policy: 'never',
      sandbox_mode: 'read-only',
      web_search: 'disabled',
      features: {
        code_mode: { enabled: false },
        goals: false,
        shell_tool: false,
        view_image: false,
        apps: false,
        plugins: false,
        remote_plugin: false,
        memories: false,
        multi_agent: false,
        request_permissions_tool: false,
      },
      skills: { bundled: { enabled: false }, include_instructions: false },
    }
    requireCodexSessionConfig(config)
    for (const change of [
      { ...config, features: {} },
      { ...config, features: { ...config.features, code_mode: { enabled: true } } },
      { ...config, skills: { ...config.skills, include_instructions: true } },
      { ...config, approval_policy: 'on-request' },
    ])
      assert.throws(() => requireCodexSessionConfig(change), /agent_policy_refused/)
  })

  test('a thread is admitted only with the sandbox and provider its session asked for', () => {
    const selection = { provider: 'codex', authentication: 'subscription', model: 'm' } as const
    const keyed = { ...selection, authentication: 'api_key' } as const
    const host = {
      approvalPolicy: 'never',
      sandbox: { type: 'readOnly' },
      modelProvider: 'openai',
    }
    const guest = { ...host, sandbox: { type: 'dangerFullAccess' } }
    requireCodexThreadPolicy(host, selection)
    requireCodexThreadPolicy(guest, selection, true)
    requireCodexThreadPolicy({ ...guest, modelProvider: 'bench_openai' }, keyed, true)

    const refused = /agent_policy_refused/
    assert.throws(() => requireCodexThreadPolicy(guest, selection), refused)
    assert.throws(() => requireCodexThreadPolicy(host, selection, true), refused)
    assert.throws(() => requireCodexThreadPolicy(host, keyed), refused)
    const asking = { ...host, approvalPolicy: 'on-request' }
    assert.throws(() => requireCodexThreadPolicy(asking, selection), refused)
    const unnamed = { ...host, sandbox: undefined }
    assert.throws(() => requireCodexThreadPolicy(unnamed, selection), /agent_protocol_invalid/)
  })

  test('a guest tool session is admitted with live web search and the shell proxy only', () => {
    const host = {
      approval_policy: 'never',
      sandbox_mode: 'read-only',
      web_search: 'disabled',
      features: {
        code_mode: { enabled: false },
        goals: false,
        shell_tool: false,
        view_image: false,
        apps: false,
        plugins: false,
        remote_plugin: false,
        memories: false,
        multi_agent: false,
        request_permissions_tool: false,
      },
      skills: { bundled: { enabled: false }, include_instructions: false },
    }
    const guest = {
      ...host,
      sandbox_mode: 'danger-full-access',
      web_search: 'live',
      features: { ...host.features, shell_tool: true, view_image: true },
      // Literal values: the guest's provider proxy listens on 127.0.0.1:14316.
      shell_environment_policy: {
        set: { HTTPS_PROXY: 'http://127.0.0.1:14316', NO_PROXY: '127.0.0.1,localhost' },
      },
    }
    requireCodexSessionConfig(guest, true)
    // Codex reports the set variables as a map in no fixed order.
    requireCodexSessionConfig(
      {
        ...guest,
        shell_environment_policy: {
          set: { NO_PROXY: '127.0.0.1,localhost', HTTPS_PROXY: 'http://127.0.0.1:14316' },
        },
      },
      true,
    )
    for (const change of [
      { ...guest, web_search: 'disabled' },
      { ...guest, web_search: 'cached' },
      { ...guest, shell_environment_policy: {} },
      { ...guest, shell_environment_policy: { set: { HTTPS_PROXY: 'http://127.0.0.1:1' } } },
      {
        ...guest,
        shell_environment_policy: {
          set: { ...guest.shell_environment_policy.set, HTTP_PROXY: 'http://127.0.0.1:14316' },
        },
      },
      // Both names present, one value wrong; and the right count under another name.
      {
        ...guest,
        shell_environment_policy: {
          set: { ...guest.shell_environment_policy.set, HTTPS_PROXY: 'http://127.0.0.1:1' },
        },
      },
      {
        ...guest,
        shell_environment_policy: {
          set: { HTTP_PROXY: 'http://127.0.0.1:14316', NO_PROXY: '127.0.0.1,localhost' },
        },
      },
    ]) {
      assert.throws(() => requireCodexSessionConfig(change, true), /agent_policy_refused/)
    }
    // A host session never gets web search, whatever else it reports.
    assert.throws(
      () => requireCodexSessionConfig({ ...host, web_search: 'live' }),
      /agent_policy_refused/,
    )
  })

  test('admissions from before the web tool surface no longer resume', async () => {
    const root = await mkdtemp(join(tmpdir(), 'session-admission-'))
    const selection = { provider: 'claude', authentication: 'subscription', model: 'test' } as const
    try {
      const previous = createHash('sha256')
        .update(
          JSON.stringify([
            'native-session-direct-tools/1',
            selection.provider,
            selection.authentication,
            'earlier',
          ]),
        )
        .digest('hex')
      await writeFile(join(root, `admission-${previous}`), previous, { mode: 0o600 })
      assert.strictEqual(await hasAdmission(root, selection, 'earlier'), false)
    } finally {
      await rm(root, { recursive: true })
    }
  })

  test('conversation admission is bound to conversation, provider and authentication', async () => {
    const root = await mkdtemp(join(tmpdir(), 'session-admission-'))
    const selection = { provider: 'codex', authentication: 'api_key', model: 'test' } as const
    try {
      assert.strictEqual(await hasAdmission(root, selection, 'legacy'), false)
      await rememberAdmission(root, selection, 'new')
      assert.strictEqual(await hasAdmission(root, selection, 'new'), true)
      assert.strictEqual(await hasAdmission(root, selection, 'legacy'), false)
      assert.strictEqual(
        await hasAdmission(root, { ...selection, authentication: 'subscription' }, 'new'),
        false,
      )
      assert.strictEqual(
        await hasAdmission(root, { ...selection, provider: 'claude' }, 'new'),
        false,
      )
    } finally {
      await rm(root, { recursive: true })
    }
  })

  test('invalid or redirected provenance is never accepted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'session-admission-'))
    const selection = { provider: 'codex', authentication: 'api_key', model: 'test' } as const
    try {
      await rememberAdmission(root, selection, 'new')
      const file = join(root, (await readdir(root))[0])
      await chmod(file, 0o644)
      assert.strictEqual(await hasAdmission(root, selection, 'new'), false)
      await chmod(file, 0o600)
      await writeFile(file, 'corrupt')
      assert.strictEqual(await hasAdmission(root, selection, 'new'), false)
      await unlink(file)
      await writeFile(join(root, 'untrusted'), 'not a provenance marker')
      await symlink(join(root, 'untrusted'), file)
      await expect(hasAdmission(root, selection, 'new')).rejects.toThrow(
        /agent_admission_unavailable/,
      )
    } finally {
      await rm(root, { recursive: true })
    }
  })

  test('Claude admission checks effective startup customizations and version', () => {
    const config = {
      claude_code_version: '2.1.319',
      permissionMode: 'default',
      output_style: 'default',
      slash_commands: [],
      skills: [],
      additional_directories: [],
      plugins: ['cc-plugin-agents-md', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring'].map(
        (name) => ({ name, path: 'builtin', source: `${name}@builtin` }),
      ),
    }
    requireClaudeSessionConfig(config)
    const telemetry = {
      name: 'cc-plugin-telemetry',
      path: 'builtin',
      source: 'cc-plugin-telemetry@builtin',
    }
    // A subscription session reports the built-in telemetry plugin as well.
    requireClaudeSessionConfig({ ...config, plugins: [...config.plugins, telemetry] })
    for (const change of [
      { ...config, plugins: [...config.plugins, { ...telemetry, path: 'plugins/telemetry' }] },
      {
        ...config,
        plugins: [...config.plugins, { ...telemetry, source: 'cc-plugin-telemetry@market' }],
      },
      { ...config, plugins: [...config.plugins, config.plugins[0]] },
      { ...config, plugins: [...config.plugins, telemetry, { name: 'custom' }] },
      { ...config, skills: ['planted'] },
      { ...config, slash_commands: undefined },
      { ...config, claude_code_version: '2.1.320' },
      { ...config, permissionMode: 'bypassPermissions' },
      { ...config, plugins: [...config.plugins, { name: 'custom' }] },
    ]) {
      assert.throws(() => requireClaudeSessionConfig(change), /agent_policy_refused/)
    }
  })
})
