import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test } from 'vitest'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  access,
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { escapeIdentifier } from 'pg'
import { freePort } from '@invimport/test-kit/io'
import { ownedResources } from '@invimport/test-kit/owned'
import { database } from '#/db/database.ts'
import { localRoleName } from '#/dev/local-writer.ts'
import { readDevState } from '#/dev/state.ts'
import { writerSetup } from '#/dev/writer-setup.ts'
import {
  IDENTITY_READER,
  IDENTITY_WRITER,
  inventreeIdentity,
} from '#test/support/inventree-identity.ts'
import { processingCheckpoint } from '#test/support/processing-process.ts'

useSystemClock()

describe('live-app', () => {
  const repository = fileURLToPath(new URL('../../../', import.meta.url))
  // No process here can reach it.
  const ORIGIN = 'https://inventory.example.invalid'
  const GIT_ENV = {
    PATH: process.env.PATH,
    HOME: '/nonexistent',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
  }

  /** This checkout's files as they are, committed in a repository of their own as its `main`. */
  async function checkoutOnMain(root: string) {
    const listed = execFileSync(
      'git',
      ['-C', repository, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    )
    const packages = ['frontend', 'contracts', 'intake-server', 'media-decoder', 'tooling']
    const names = listed
      .split('\0')
      .filter((name) => packages.includes(name.split('/')[0]!) || (name && !name.includes('/')))
      .filter((name) => existsSync(join(repository, name)))
    await Promise.all(
      [...new Set(names.map((name) => dirname(join(root, name))))].map((directory) =>
        mkdir(directory, { recursive: true }),
      ),
    )
    await Promise.all(names.map((name) => cp(join(repository, name), join(root, name))))
    for (const directory of ['', ...packages]) {
      const modules = join(repository, directory, 'node_modules')
      if (existsSync(modules)) {
        await symlink(modules, join(root, directory, 'node_modules'))
      }
    }
    // The real pattern names directories only, and these are links.
    await appendFile(join(root, '.gitignore'), 'node_modules\n')
    const git = (...args: string[]) =>
      promisify(execFile)('git', ['-C', root, ...args], { env: GIT_ENV })
    await git('init', '--quiet', '--initial-branch=main')
    await git('add', '--all')
    await git('commit', '--quiet', '--message', 'main')
    await git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    return { restore: () => git('checkout', '--quiet', '--', '.') }
  }

  /** Drops what the command prepared, found from its files, so an early failure leaves nothing. */
  async function dropPrepared(state: string) {
    if (!existsSync(join(state, 'app.json'))) {
      return
    }
    const prepared = await readDevState(state)
    assert.ok(prepared.version === 2)
    const addresses = [
      prepared.apiUrl,
      prepared.processingUrl,
      prepared.mediaUrl,
      prepared.schedulerUrl,
    ]
    const agentWriter = join(state, 'agent-writer.json')
    if (existsSync(agentWriter)) {
      addresses.push(JSON.parse(await readFile(agentWriter, 'utf8')).url)
    }
    const roles = [
      ...addresses.map((address) => new URL(address).username),
      localRoleName(prepared.databaseName, 'runner'),
      localRoleName(prepared.databaseName, 'apply'),
    ]
    const admin = database(process.env.INTAKE_TEST_ADMIN_URL!)
    try {
      const name = escapeIdentifier(prepared.databaseName)
      await admin.pool.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      for (const role of roles) {
        await admin.pool.query(`DROP ROLE IF EXISTS ${escapeIdentifier(role)}`)
      }
    } finally {
      await admin.close()
    }
  }

  test(
    'pnpm dev writes to a designated server only from main, and stops when its source changes',
    { timeout: 240000 },
    async (t) => {
      assert.ok(process.env.INTAKE_TEST_ADMIN_URL)
      assert.match(process.env.INTAKE_MEDIA_DECODER_IMAGE ?? '', /^sha256:[a-f0-9]{64}$/)
      const own = ownedResources(t)
      const base = await realpath(await mkdtemp(join(tmpdir(), 'bench-live-app-')))
      own(() => rm(base, { recursive: true, force: true }))
      const [checkout, state, devState] = ['checkout', 'state', 'dev-state'].map((name) =>
        join(base, name),
      ) as [string, string, string]
      await Promise.all([state, devState].map((path) => mkdir(path, { mode: 0o700 })))
      const { restore } = await checkoutOnMain(checkout)
      const tokenFile = join(base, 'writer-token')
      await writeFile(tokenFile, IDENTITY_WRITER, { mode: 0o600 })
      const runnerFile = join(state, 'retained/runner.json')
      const settings = {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        INTAKE_ENV_FILE: '',
        INTAKE_APP_STATE: state,
        INTAKE_DEV_STATE: devState,
        INTAKE_DEV_PORT: String(await freePort()),
        INTAKE_DEV_ADMIN_URL: process.env.INTAKE_TEST_ADMIN_URL,
        INTAKE_MEDIA_DECODER_IMAGE: process.env.INTAKE_MEDIA_DECODER_IMAGE,
        INTAKE_INVENTREE_URL: ORIGIN,
        INTAKE_INVENTREE_TOKEN: IDENTITY_READER,
        INTAKE_INVENTREE_READ_ONLY: 'false',
        INTAKE_INVENTREE_WRITE_ORIGIN: ORIGIN,
        INTAKE_INVENTREE_WRITER_TOKEN_FILE: tokenFile,
        INTAKE_ACCESS_MODE: 'inventree-login',
        INTAKE_SIGN_IN_CLIENT_ID: 'synthetic',
        INTAKE_USE_MOCK_AI_AGENTS: 'false',
      }

      function launch(args: string[] = [], extra: NodeJS.ProcessEnv = {}) {
        const child = spawn(process.execPath, ['tooling/dev.cjs', ...args], {
          cwd: checkout,
          env: { ...settings, ...extra },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let output = ''
        for (const stream of [child.stdout, child.stderr]) {
          stream.on('data', (bytes: Buffer) => {
            output += bytes.toString()
          })
        }
        const closed = once(child, 'close').then(([code]) => ({ code: code as number, output }))
        own(async () => {
          child.kill('SIGTERM')
          await closed
        })
        const shows = (text: string) =>
          processingCheckpoint(
            async () => {
              assert.strictEqual(child.exitCode, null, output)
              return output
            },
            (current) => current.includes(text),
            60000,
          )
        return { child, closed, shows }
      }
      async function refused(code: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}) {
        const result = await launch(args, extra).closed
        assert.strictEqual(result.code, 1, result.output)
        assert.include(result.output, code)
        assert.notInclude(result.output, 'inv-synthetic')
      }
      const nothingKept = () => expect(access(runnerFile)).rejects.toThrow(/ENOENT/)

      await refused('writer_token_file_refused', [], {
        INTAKE_INVENTREE_WRITER_TOKEN_FILE: join(base, 'absent'),
      })
      await expect(access(join(state, 'supervisor.lock'))).rejects.toThrow(/ENOENT/)
      await refused('live_app_not_designated')

      // The command prepares the app and gets no answer; the same step finishes with one.
      const designate = ['--designate', `--confirm-origin=${ORIGIN}`, '--label=Workshop']
      own(() => dropPrepared(state))
      await refused('designation_server_unreadable', designate)
      const prepared = await readDevState(state)
      assert.ok(prepared.version === 2 && !prepared.writer)
      const url = new URL(process.env.INTAKE_TEST_ADMIN_URL!)
      url.pathname = `/${prepared.databaseName}`
      const db = database(url.toString())
      try {
        const env = {
          INTAKE_DESIGNATE_ORIGIN: ORIGIN,
          INTAKE_DESIGNATE_LABEL: 'Workshop',
          INTAKE_INVENTREE_WRITER_TOKEN_FILE: tokenFile,
          INTAKE_DEV_API_KEY: IDENTITY_READER,
        }
        await writerSetup(db.pool, state, prepared, env, inventreeIdentity().send)
      } finally {
        await db.close()
      }

      const running = launch()
      await running.shows('Development app ready:')
      assert.include(await readFile(runnerFile, 'utf8'), IDENTITY_WRITER)
      const { children, pause } = JSON.parse(
        await readFile(join(state, 'running.json'), 'utf8'),
      ) as { children: { name: string }[]; pause?: string }
      // Commands that delete data can pause any other app, and never a live one.
      assert.isUndefined(pause)
      assert.include(
        children.map(({ name }) => name),
        'apply',
      )
      await appendFile(join(checkout, 'frontend/src/main.tsx'), '\n// changed\n')
      const changed = await running.closed
      assert.include(changed.output, 'Source code changed.')
      assert.notInclude(changed.output, 'inv-synthetic')
      await nothingKept()
      await refused('live_app_source_changed')
      await restore()

      // Changed once the source was checked, while setup is still to come.
      const starting = launch()
      await starting.shows('Code: commit')
      await appendFile(join(checkout, 'tooling/dev/ui.cjs'), '\n// changed\n')
      const stopped = await starting.closed
      assert.strictEqual(stopped.code, 1)
      assert.match(stopped.output, /Source code changed\.|live_app_source_changed/)
      assert.notInclude(stopped.output, 'manual runner ready')
      await nothingKept()
      await restore()

      const again = launch()
      await again.shows('Development app ready:')
      again.child.kill('SIGINT')
      assert.strictEqual((await again.closed).code, 0)
      await nothingKept()
    },
  )
})
