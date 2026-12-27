import '#/time/install.ts'
import { randomBytes } from 'node:crypto'
import { appApi } from './app-api.ts'
import { localCredentials, requireLocalApp } from './local-app.ts'
import { qualify } from './qualify.ts'
import { qualificationReport } from './report.ts'

const say = (line: string) => {
  process.stdout.write(`${line}\n`)
}

async function main() {
  const root = process.env.INTAKE_APP_STATE
  if (!root) {
    throw new Error('run_pnpm_dev_qualify')
  }
  const local = await requireLocalApp(root)
  const credentials = await localCredentials()
  const password = randomBytes(18).toString('base64url')
  return qualify({
    app: await appApi(local.origin),
    local,
    credentials,
    report: qualificationReport(say, [...Object.values(credentials), password]),
    stamp: randomBytes(4).toString('hex'),
    password,
    say,
  })
}

main().then(
  (passed) => {
    process.exitCode = passed ? 0 : 1
  },
  (error: unknown) => {
    say(`The qualification stopped: ${error instanceof Error ? error.message : 'unknown'}`)
    process.exitCode = 1
  },
)
