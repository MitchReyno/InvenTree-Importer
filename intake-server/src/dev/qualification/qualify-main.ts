import '#/time/install.ts'
import { randomBytes } from 'node:crypto'
import { appApi } from './app-api.ts'
import { localCredentials, requireLocalApp } from './local-app.ts'
import { passwordForms } from './inventree-user.ts'
import { qualify } from './qualify.ts'
import { qualificationReport } from './report.ts'
import { accountName } from './server-checks.ts'

const say = (line: string) => {
  process.stdout.write(`${line}\n`)
}

const secrets: string[] = []
const report = qualificationReport(say, secrets)

async function main() {
  const root = process.env.INTAKE_APP_STATE
  if (!root) {
    throw new Error('run_pnpm_dev_qualify')
  }
  const local = await requireLocalApp(root)
  const credentials = await localCredentials()
  const stamp = randomBytes(4).toString('hex')
  const password = randomBytes(18).toString('base64url')
  secrets.push(
    credentials.reader,
    credentials.writer,
    ...passwordForms('admin', credentials.adminPassword),
    ...passwordForms(accountName(stamp), password),
  )
  return qualify({
    app: await appApi(local.origin),
    local,
    credentials,
    report,
    stamp,
    password,
    say,
  })
}

main().then(
  (passed) => {
    process.exitCode = passed ? 0 : 1
  },
  (error: unknown) => {
    report.stopped(error)
    process.exitCode = 1
  },
)
