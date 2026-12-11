import { selectedProfile, type Harness } from './profile.ts'

/** The line prefix a CI log is searched for, to compare executed corpora with a baseline. */
export const EXECUTED_PREFIX = 'test-kit executed '

type Tuple = { seed: number; steps: number }

/**
 * Runs of consecutive seeds with one step count, in execution order: `1-150@8`, or
 * `20261207@120`, joined with commas. It names every tuple, so two corpora compare as text.
 */
export function compactTuples(tuples: readonly Tuple[]): string {
  const runs: { first: number; last: number; steps: number }[] = []
  for (const { seed, steps } of tuples) {
    const current = runs.at(-1)
    if (current && current.steps === steps && seed === current.last + 1) {
      current.last = seed
    } else {
      runs.push({ first: seed, last: seed, steps })
    }
  }
  return runs
    .map(({ first, last, steps }) => `${first === last ? first : `${first}-${last}`}@${steps}`)
    .join(',')
}

/**
 * Records the (variant, seed, steps) tuples one variant of a harness executed, and prints them
 * as one line. The variant names every input that changes the generated scenario; `steps` is the
 * configured step count or bound, not what a seed happened to generate.
 */
export function executedTuples(
  harness: Harness,
  variant: string,
  env: Record<string, string | undefined> = process.env,
) {
  const tuples: Tuple[] = []
  const recorder = {
    add(seed: number, steps: number) {
      tuples.push({ seed, steps })
      return recorder
    },
    line() {
      return (
        EXECUTED_PREFIX +
        JSON.stringify({
          harness,
          variant,
          profile: selectedProfile(env),
          count: tuples.length,
          tuples: compactTuples(tuples),
        })
      )
    },
    /** Prints the line to stdout, which Vitest passes through even for passing tests. */
    report() {
      const line = recorder.line()
      process.stdout.write(`${line}\n`)
      return line
    },
  }
  return recorder
}

export type Executed = {
  harness: string
  variant: string
  profile: string
  count: number
  tuples: string
}

/** Every executed line in a log, in order. A line a reporter indented or prefixed still counts. */
export function parseExecuted(log: string): Executed[] {
  const found: Executed[] = []
  for (const line of log.split('\n')) {
    const at = line.indexOf(EXECUTED_PREFIX)
    if (at >= 0) {
      found.push(JSON.parse(line.slice(at + EXECUTED_PREFIX.length)) as Executed)
    }
  }
  return found
}

const SHOWN_TUPLES = 120

/** A Markdown table of executed lines, for a workflow summary. */
export function executedTable(executed: readonly Executed[]): string {
  if (executed.length === 0) {
    return 'No executed lines found.\n'
  }
  const rows = executed.map(({ harness, variant, profile, count, tuples }) => {
    const shown = tuples.length > SHOWN_TUPLES ? `${tuples.slice(0, SHOWN_TUPLES)}…` : tuples
    return `| ${harness} | ${variant} | ${profile} | ${count} | \`${shown}\` |`
  })
  return [
    '| Harness | Variant | Profile | Count | Tuples |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n')
}
