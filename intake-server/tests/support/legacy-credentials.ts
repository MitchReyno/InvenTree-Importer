import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { credentialStore } from '#/agents/shared-vm/credentials/claude-credential.ts'
import { VersionStore } from '#/agents/shared-vm/credentials/credential-versions.ts'

/** A guest's credential directories, each kind with its versions store. */
export async function legacyGuest(t: TestHooks) {
  const root = await mkdtemp(join(tmpdir(), 'import-'))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  const claudeStore = join(root, 'claude-store')
  const codexState = join(root, 'codex-state')
  const threads = join(root, 'codex-threads', 'subscription')
  await mkdir(claudeStore)
  await mkdir(codexState)
  return {
    root,
    claudeStore,
    codexState,
    threads,
    tokens: new VersionStore(join(root, 'claude-versions', 'token')),
    signins: new VersionStore(join(root, 'codex-versions', 'signin')),
  }
}

/** Today's Claude store with `secret` saved, as the older image writes it. */
export function saveLegacyToken(directory: string, secret: string | null) {
  const store = credentialStore(directory)
  try {
    store.change(store.status().revision, secret)
  } finally {
    store.close()
  }
}

export async function secretOf(store: VersionStore, versionId: string) {
  return readFile(join(store.path(versionId), 'secret'), 'utf8')
}

/** Today's signed-in Codex home, with a thread and its state database, as Codex 0.166.0 keeps them. */
export async function legacyCodexHome(codexState: string, account = 'acct-1') {
  const home = join(codexState, 'account')
  await mkdir(join(home, 'sessions', '2026', '12', '10'), { recursive: true })
  await writeFile(join(home, 'auth.json'), JSON.stringify({ account }))
  await writeFile(join(home, 'config.toml'), 'model = "gpt-test"\n')
  await writeFile(join(home, 'sessions', '2026', '12', '10', 'rollout-a.jsonl'), '{"thread":"a"}\n')
  await mkdir(join(home, 'archived_sessions'))
  await writeFile(join(home, 'archived_sessions', 'rollout-old.jsonl'), '{"thread":"old"}\n')
  await writeFile(join(home, 'state_5.sqlite'), 'state-db')
  await writeFile(join(home, 'state_5.sqlite-wal'), 'state-wal')
  return home
}
