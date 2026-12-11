'use strict'

// Who owns a path: the guidelines to read and the checks that cover it, plus rules that tie a path
// to another (mirrored skills, generated contracts, immutable migrations).

const { posix } = require('node:path')

const OWNERS = [
  {
    prefix: 'intake-server/',
    guides: [
      'intake-server/CODE_GUIDELINES.md',
      'intake-server/TESTING.md',
      'intake-server/ARCHITECTURE.md',
    ],
    checks: [
      'pnpm --filter @invimport/intake-server typecheck',
      'pnpm --filter @invimport/intake-server test',
      'pnpm lint:readability',
    ],
  },
  {
    prefix: 'frontend/',
    guides: ['frontend/CODE_GUIDELINES.md', 'frontend/TESTING.md', 'frontend/ARCHITECTURE.md'],
    checks: [
      'pnpm --filter @invimport/frontend typecheck',
      'pnpm test:frontend',
      'pnpm lint:frontend',
    ],
  },
  {
    prefix: 'contracts/',
    guides: ['contracts/TESTING.md'],
    checks: [
      'pnpm contracts:check',
      'pnpm --filter @invimport/contracts test',
      'pnpm typecheck:intake',
    ],
  },
  {
    prefix: 'media-decoder/',
    guides: ['media-decoder/TESTING.md'],
    checks: [
      'pnpm --filter @invimport/media-decoder typecheck',
      'pnpm --filter @invimport/media-decoder test',
    ],
  },
  {
    prefix: 'backend/',
    guides: ['backend/CODE_GUIDELINES.md', 'backend/README.md'],
    checks: ['pnpm lint:backend', 'pnpm test:backend'],
  },
  {
    prefix: 'tooling/',
    guides: ['TESTING.md'],
    checks: ['pnpm lint:tooling', 'pnpm test:tooling'],
  },
  {
    prefix: '.github/',
    guides: ['README.md#commit-hooks-and-ci'],
    checks: ["python3 -m unittest discover -s .github/scripts -p 'test_*.py'", 'pnpm test:tooling'],
  },
]

const MIRRORS = [
  ['.claude/skills/', '.agents/skills/'],
  ['.agents/skills/', '.claude/skills/'],
]

function ownerOf(path) {
  return OWNERS.find((owner) => path.startsWith(owner.prefix)) ?? null
}

function mirrorOf(path) {
  for (const [from, to] of MIRRORS) {
    if (path.startsWith(from)) {
      return `${to}${path.slice(from.length)}`
    }
  }
  return null
}

function agentCounterpart(path) {
  const claude = /^\.claude\/agents\/([^/]+)\.md$/.exec(path)
  if (claude) {
    return `.codex/agents/${claude[1]}.toml`
  }
  const codex = /^\.codex\/agents\/([^/]+)\.toml$/.exec(path)
  return codex ? `.claude/agents/${codex[1]}.md` : null
}

/** Path-specific notes for the report. `staged` maps each changed path to its new blob. */
function pathNotes(change, staged, trackedBlob) {
  const notes = []
  const mirror = mirrorOf(change.path)
  if (mirror) {
    const mirrorBlob = staged.has(mirror) ? staged.get(mirror) : trackedBlob(mirror)
    const state = mirrorBlob === change.newBlob ? 'matches' : 'differs from'
    notes.push(
      `Mirrored skill: ${mirror} ${state} this file. Skill copies must stay identical; run \`pnpm workflow-sync\`.`,
    )
  }
  const counterpart = agentCounterpart(change.path)
  if (counterpart) {
    const updated = staged.has(counterpart) ? 'is also staged' : 'is not staged'
    notes.push(
      `Agent counterpart ${counterpart} ${updated}. Keep the Claude and Codex agents in step; run \`pnpm workflow-sync\`.`,
    )
  }
  if (/(?:^|\/)migrations\//.test(change.path) && change.status !== 'A') {
    notes.push(
      'Migration changed in place. Existing migrations are immutable: add a new one instead.',
    )
  }
  if (change.path.startsWith('contracts/') && !change.path.includes('/generated/')) {
    notes.push(
      'Contract source: regenerate with `pnpm contracts:generate` and check consumers in every package.',
    )
  }
  if (/(?:^|\/)package\.json$|^pnpm-(?:lock|workspace)\.yaml$/.test(change.path)) {
    notes.push(
      'Workspace manifest: scripts, dependencies and CI steps that name them are all consumers.',
    )
  }
  if (posix.basename(change.path) === '.pre-commit-config.yaml') {
    notes.push(
      'Hook configuration: run `pnpm test:formatting` and check every worktree that installs hooks.',
    )
  }
  return notes
}

module.exports = { ownerOf, pathNotes }
