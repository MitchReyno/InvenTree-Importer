/** The run profiles: how many seeds, steps or cases a sequence or property test runs. */
export const PROFILES = ['quick', 'ci', 'deep'] as const

export type Profile = (typeof PROFILES)[number]

/**
 * Each harness's count in the `ci` profile. Pinned, not derived; harnesses whose `ci` count was
 * lowered because Deep carries the larger corpus keep their original `ci * 10` floor in
 * `DEEP_COUNTS`. The name is `<package>/<harness>`; the unit is the count the harness scales
 * (seeds, steps or cases), and everything else about a run is fixed.
 */
export const CI_COUNTS = {
  'intake/raw-output-property': 400,
  'intake/raw-output-property-fc': 400,
  'intake/fresh-batch-start': 5,
  'intake/turn-error': 3000,
  'intake/child-lifecycle': 2000,
  'intake/child-differential': 600,
  'intake/child-differential-production': 30,
  'intake/synthetic-lead': 150,
  'intake/synthetic-lead-fc': 150,
  'intake/continuation': 10,
  'intake/continuation-groups': 2,
  'intake/stock-line-sequence': 4,
  'intake/capture-stock-details': 250,
  'intake/capture-catalogue-drafts': 150,
  'intake/crashed-turns': 6,
  'intake/raw-output-storage': 1,
  'intake/raw-output-connection': 3,
  'intake/match-sweep-schedule': 400,
  'intake/match-identity': 160,
  'intake/facts-identity': 4,
  'intake/field-outcomes': 4,
  'intake/value-notices': 4,
  'intake/check-list-sequence': 12,
  'intake/catalogue-lookup': 6,
  'intake/sign-in-refresh': 60,
  'intake/access-checks': 60,
  'intake/claude-turns': 400,
  'intake/dispatch-wait': 10,
  'intake/brief-database-failures': 100,
  'intake/brief-inbox-reads': 30,
  'intake/attempt-watch': 60,
  'intake/lot-claim': 4,
  'intake/session-starts': 400,
  'intake/chat-handover': 6,
  'intake/examine-lead-evidence': 4,
  'intake/header-questions': 2,
  'intake/record-files-pass': 8,
  'intake/answers-sequence': 12,
  'intake/last-found-deleted': 200,
  'intake/gone-with-its-part': 200,
  'intake/released-rounds': 2,
  'intake/wanted-files': 2,
  'intake/stale-amendments': 4,
  'intake/answerable-questions': 6,
  'intake/operator-lot-questions': 6,
  'intake/operator-identifiers': 3,
  'intake/operator-corrections': 40,
  'intake/operator-identity': 250,
  'intake/kept-reads': 3000,
  'intake/dropped-finished-work': 4,
  'intake/finished-lot-notices': 4,
  'intake/stale-lots': 4,
  'intake/counting-outputs': 3,
  'intake/region-edits': 10,
  'intake/region-edits-stored': 10,
  'test-kit/cleanup-scope': 300,
  'contracts/sources-summary': 300,
  'contracts/confirmed-origins': 200,
  'contracts/lot-fields-levels': 300,
  'frontend/session-history': 60,
  'frontend/pushed-lines': 40,
  'frontend/write-gate': 120,
  'frontend/credential-check': 200,
  'frontend/chatgpt-sign-in': 200,
  'frontend/media-upload': 160,
  'frontend/evidence-selection': 60,
  'frontend/retained-command': 10,
  'frontend/agents-page': 300,
  'frontend/identity-answer': 10,
  'frontend/refused-actions': 40,
  'frontend/capture-settings-order': 8,
  'frontend/processing-follows-batch': 20,
  'frontend/picks-during-changes': 30,
  'frontend/typed-edits-survive-changes': 12,
  'frontend/lot-edit-fields': 15,
  'frontend/record-edits': 60,
  'frontend/settings-merge-order': 200,
  'frontend/bulk-edits': 18,
  'frontend/page-access': 300,
  'frontend/existing-part-changes': 12,
  'frontend/previewed-changes': 150,
  'frontend/region-choice': 2000,
  'frontend/agent-messages': 100,
  'frontend/picker-highlight': 80,
  'frontend/saved-value-edits': 150,
  'frontend/session-chat': 200,
} as const satisfies Record<string, number>

export type Harness = keyof typeof CI_COUNTS

/**
 * Per-harness `deep` overrides for harnesses whose `ci` count was lowered below their original
 * corpus, keeping Deep at least at the original `ci * 10` floor.
 */
export const DEEP_COUNTS = {
  'intake/fresh-batch-start': 160,
  'intake/continuation': 300,
  'intake/continuation-groups': 40,
  'intake/stock-line-sequence': 120,
  'intake/capture-stock-details': 3000,
  'intake/capture-catalogue-drafts': 3000,
  'intake/operator-corrections': 4000,
  'intake/operator-identity': 4000,
  'frontend/capture-settings-order': 140,
  'frontend/settings-merge-order': 4000,
} as const satisfies Partial<Record<Harness, number>>

type Env = Record<string, string | undefined>

/** `TEST_PROFILE`, or `ci` under `CI` and `quick` otherwise. An unknown value fails the run. */
export function selectedProfile(env: Env = process.env): Profile {
  const named = env.TEST_PROFILE
  if (named === undefined || named === '') {
    return env.CI ? 'ci' : 'quick'
  }
  const profile = PROFILES.find((candidate) => candidate === named)
  if (!profile) {
    throw new Error(`test_profile_unknown: TEST_PROFILE is "${named}", not quick, ci or deep`)
  }
  return profile
}

/** The fewest a quick run takes, so it still explores more than one or two cases. */
const QUICK_FLOOR = 5

/** A `ci` count in another profile: about a tenth (never above `ci`), or ten times. */
export function scaled(ci: number, profile: Profile): number {
  if (profile === 'ci') {
    return ci
  }
  if (profile === 'deep') {
    return ci * 10
  }
  return Math.min(ci, Math.max(QUICK_FLOOR, Math.ceil(ci / 10)))
}

/** The count a harness runs under the selected profile. */
export function runs(harness: Harness, env: Env = process.env): number {
  const profile = selectedProfile(env)
  const base = scaled(CI_COUNTS[harness], profile)
  if (profile === 'deep' && harness in DEEP_COUNTS) {
    return Math.max(base, DEEP_COUNTS[harness as keyof typeof DEEP_COUNTS])
  }
  return base
}

/**
 * A harness's seeds when its `ci` corpus is a fixed list: a prefix of it in `quick`, all of it in
 * `ci`, and in `deep` the list followed by seeds derived from it.
 */
export function seedsFrom(harness: Harness, pinned: readonly number[], env: Env = process.env) {
  if (pinned.length !== CI_COUNTS[harness]) {
    throw new Error(
      `test_profile_pinned: ${harness} lists ${pinned.length} seeds, not ${CI_COUNTS[harness]}`,
    )
  }
  const count = runs(harness, env)
  const seeds = pinned.slice(0, count)
  for (let index = seeds.length; index < count; index += 1) {
    const round = Math.floor(index / pinned.length)
    seeds.push((pinned[index % pinned.length]! ^ Math.imul(round, 0x9e3779b9)) >>> 0)
  }
  return seeds
}

/** Whether the run covers at least the `ci` corpus, so checks of what it reached apply. */
export function fullCorpus(env: Env = process.env): boolean {
  return selectedProfile(env) !== 'quick'
}
