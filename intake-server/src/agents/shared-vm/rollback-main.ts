// The rollback conversion's entry (design decision 7), run as a one-off container by
// `bridge/credential-rollback.sh` while the turn keeper is closed. It rebuilds the layout an older
// image reads from the guest defaults, and changes nothing else.
import { join } from 'node:path'

import { runEntrypoint } from '#/events/entrypoint.ts'
import { writeMarker } from '#/events/interface-lines.ts'

import { convertForRollback } from './credential-rollback.ts'
import { VersionStore } from './credential-versions.ts'

async function main() {
  process.umask(0o077)
  await convertForRollback({
    claudeStore: '/run/claude-store',
    codexState: '/run/codex-state',
    threads: '/run/codex-threads',
    tokens: new VersionStore(join('/run/claude-versions', 'token')),
    signins: new VersionStore(join('/run/codex-versions', 'signin')),
  })
  writeMarker('stdout', 'credential_rollback_converted')
}

runEntrypoint('vm-rollback', main)
