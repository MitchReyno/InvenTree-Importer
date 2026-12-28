/** What a check came to. `not_checked` says why, and qualifies nothing. */
export type Outcome = 'passed' | 'failed' | 'not_checked'

export interface Finding {
  section: string
  name: string
  outcome: Outcome
  text: string
}

export interface QualificationReport {
  /** Runs one section. A section that throws is a failed check, and the next still runs. */
  section(title: string, work: () => Promise<void>): Promise<void>
  /** Compares what was found with what `/5` relies on, and returns whether they are equal. */
  check(name: string, expected: unknown, found: unknown): boolean
  /** Something seen that no expectation covers. */
  note(name: string, found: unknown): void
  notChecked(name: string, why: string): void
  findings(): readonly Finding[]
  /** Says why the run ended before its totals. */
  stopped(error: unknown): void
  /** Prints the totals and returns whether every check was made and passed. */
  finish(): boolean
}

const MARKS: Record<Outcome, string> = {
  passed: 'ok         ',
  failed: 'FAILED     ',
  not_checked: 'NOT CHECKED',
}

/**
 * Collects and prints the results. `secrets` never reach the output, whatever a reply holds. The
 * list may grow as credentials are read.
 */
export function qualificationReport(
  write: (line: string) => void,
  secrets: readonly string[] = [],
): QualificationReport {
  const found: Finding[] = []
  let current = ''

  const say = (line: string) => {
    write(secrets.reduce((text, secret) => text.replaceAll(secret, '[hidden]'), line))
  }

  const add = (name: string, outcome: Outcome, text: string) => {
    found.push({ section: current, name, outcome, text })
    say(`  ${MARKS[outcome]}  ${name}: ${text}`)
  }

  const count = (outcome: Outcome) => found.filter((each) => each.outcome === outcome).length

  return {
    async section(title, work) {
      current = title
      say(`\n${title}`)
      try {
        await work()
      } catch (error) {
        add('the section finished', 'failed', error instanceof Error ? error.message : 'unknown')
      }
    },
    check(name, expected, value) {
      const [wanted, seen] = [String(JSON.stringify(expected)), String(JSON.stringify(value))]
      const same = wanted === seen
      add(name, same ? 'passed' : 'failed', same ? seen : `expected ${wanted}, found ${seen}`)
      return same
    },
    note(name, value) {
      say(`  note         ${name}: ${JSON.stringify(value)}`)
    },
    notChecked(name, why) {
      add(name, 'not_checked', why)
    },
    findings: () => found,
    stopped(error) {
      say(`The qualification stopped: ${error instanceof Error ? error.message : 'unknown'}`)
    },
    finish() {
      const [passed, failed, skipped] = [count('passed'), count('failed'), count('not_checked')]
      say(`\n${passed} passed, ${failed} failed, ${skipped} not checked`)
      for (const { section, name, outcome } of found) {
        if (outcome !== 'passed') {
          say(`  ${MARKS[outcome]}  ${section}: ${name}`)
        }
      }
      return passed > 0 && failed === 0 && skipped === 0
    },
  }
}
