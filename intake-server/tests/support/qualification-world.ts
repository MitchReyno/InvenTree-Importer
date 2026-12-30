import type { TestHooks } from '@invimport/test-kit'
import { basic, inventreeUser, token } from '#/dev/qualification/inventree-user.ts'
import { lotFiles } from '#/dev/qualification/lot-files.ts'
import { qualificationReport } from '#/dev/qualification/report.ts'
import type { RoundTools } from '#/dev/qualification/rounds.ts'
import type { Clock } from '#/time/clock.ts'
import { useClock } from './clocks.ts'
import { qualificationApp, type AppOptions } from './qualification-app.ts'
import { qualificationInventree, type Differences } from './qualification-inventree.ts'

/** A clock whose waits are over at once, and have taken as long as they asked. */
export function instantClock(): Clock {
  let now = 0
  return {
    now: () => now,
    wallNow: () => new Date(now),
    epochMs: () => now,
    after(ms, fire) {
      now += ms
      queueMicrotask(fire)
      return () => undefined
    },
  }
}

/** The qualification's tools over an app and an InvenTree in memory. */
export function qualificationWorld(
  t: TestHooks,
  options: AppOptions = {},
  differences?: Differences,
) {
  useClock(t, instantClock())
  const server = qualificationInventree(differences)
  const simulated = qualificationApp(server, options)
  const user = (authorization: string) => inventreeUser(authorization, server.send)
  const report = qualificationReport(() => undefined)
  const tools: RoundTools = {
    app: simulated.app,
    files: lotFiles(simulated.app, 'abc'),
    users: { writer: user(token('writer')), reader: user(token('reader')) },
    report,
    records: {
      category: '1',
      template: '2',
      supplier: '3',
      location: '4',
      otherMaker: '5',
      otherSupplier: '6',
      unknownSeller: '7',
    },
    stamp: 'abc',
  }
  const wrong = () =>
    report
      .findings()
      .filter(({ outcome }) => outcome !== 'passed')
      .map(({ name, outcome }) => [outcome, name])
  return { server, simulated, tools, report, wrong, admin: user(basic('admin', 'secret')) }
}
