import { useSystemClock } from '#test/support/clocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { smokeWorld } from '../support/vm-smoke-world.ts'
import {
  assertionPassed,
  before,
  configureFakeCli,
  deadline,
  failureCodes,
  progress,
  saveClaudeToken,
  sessionFile,
  sessionFileExists,
  sessionLimit,
  smokeControl,
  smokeMode,
  within,
  writeSessionFile,
} from '../support/vm-smoke.ts'
import { describe } from 'node:test'

useSystemClock()

describe('shared-vm-raw-output-vm', () => {
  /**
   * `smoke.sh` mode `raw-output` on the `controlled-provider` runner: a tool turn's raw output
   * record crosses the tool worker, the guest and the coordinator to a stored row. The fake CLI
   * prints every credential it can see, and the row is searched for each. The guest forwards the
   * worker's checked record unchanged, so the row holds what the worker frame carried.
   */
  const skip = smokeMode !== 'raw-output' || smokeControl
  const provider = process.env.INTAKE_TEST_VM_RAW_OUTPUT_PROVIDER
  /** One turn: its guest's start, the held turn and its removal. */
  const TURN_MS = 180_000
  /** The token `smoke.sh` seeds the store with, which the CLI starts with. */
  const STARTING_TOKEN = 'sk-ant-oat01-smoke-sentinel-token'
  /** Two tokens the operator saves while the turn runs. */
  const SAVED_TOKENS = [
    'sk-ant-oat01-rawOutputSavedFirst0123456789',
    'sk-ant-oat01-rawOutputSavedSecond0123456789',
  ]
  /** The opaque canary `smoke.sh` puts in the Codex account file. */
  const CODEX_ACCOUNT_CANARY = 'codex-account-canary-5f1e0c9b'

  test(
    'a Claude VM tool turn stores its record without the token it started with or either saved during it',
    { skip: skip || provider !== 'claude', timeout: 600_000 },
    async (t) => {
      const world = await smokeWorld(t, {
        sessions: 1,
        sessionLimit: sessionLimit(),
        rawOutput: true,
      })
      const [session] = world.sessions
      await configureFakeCli(session.lineage, {
        holdTurn: 'release-turn',
        canary: true,
        printFiles: ['saved-tokens'],
      })
      const by = deadline(TURN_MS)
      const run = world.run(session)
      await within(
        (ms) => sessionFileExists(session.lineage, 'turn-held', ms),
        'the CLI holds its started turn',
        120_000,
      )
      for (const token of SAVED_TOKENS) {
        await saveClaudeToken(token)
      }
      // A tool that reads the store prints both, with the starting token from its environment.
      // TODO(#720): a saved token's body without its prefix isn't printed, as the final store read
      // never learns a token saved during the turn; the prefixed tokens match the `sk-ant-` pattern.
      await writeSessionFile(session.lineage, 'saved-tokens', SAVED_TOKENS.join(' '))
      await writeSessionFile(session.lineage, 'release-turn')
      assert.equal(await before(run, by, 'the turn'), 'finished')
      const rows = await world.rawOutputRows(session)
      assert.equal(rows.length, 1)
      const capture = rows[0].capture
      progress(`stored record: ${capture.length} bytes`)
      // Fixed messages only: a failure must not print what it found.
      const printed = JSON.parse(await sessionFile(session.lineage, 'printed')) as {
        capability: string
        text: string
      }
      assert.ok(printed.capability.length > 0, 'the CLI was given a capability')
      const canaries = [printed.capability, STARTING_TOKEN, ...SAVED_TOKENS]
      canaries.forEach((canary, index) => {
        assert.ok(printed.text.includes(canary), `the CLI printed canary ${index}`)
        assert.ok(!capture.includes(canary), `canary ${index} leaked`)
      })
      // The printed line, with the reasoning beside it, is redacted, or withheld whole when a piece
      // of a known token survives.
      const withheld = /\[raw-output: line withheld, \d+ bytes\]/.test(capture)
      assert.ok(
        withheld || /printed \[redacted: /.test(capture),
        'the printed line is accounted for',
      )
      assert.ok(withheld || capture.includes('canary reasoning'), 'reasoning is kept')
      progress(`printed line ${withheld ? 'withheld' : 'redacted'}`)
      assert.ok(
        /Authorization: \[redacted: INTAKE_TOOL_CAPABILITY\]/.test(capture),
        'the capability on stderr is redacted by name',
      )
      assert.ok(/claude_code_version/.test(capture), "the CLI's other output is kept")
      await world.noGuestLeft()
      assertionPassed(t.name)
    },
  )

  test(
    'a Codex VM subscription tool turn stores a withheld record',
    { skip: skip || provider !== 'codex', timeout: 600_000 },
    async (t) => {
      const world = await smokeWorld(t, {
        sessions: 1,
        sessionLimit: sessionLimit(),
        rawOutput: true,
        provider: 'codex',
      })
      const [session] = world.sessions
      await configureFakeCli(session.lineage, {
        canary: true,
        printFiles: ['/run/codex-state/account/auth.json'],
      })
      const outcome = await before(world.run(session), deadline(TURN_MS), 'the turn')
      const failures = await failureCodes(world.pool, session.attempt)
      assert.equal(outcome, 'finished', `failure codes: ${JSON.stringify(failures)}`)
      const rows = await world.rawOutputRows(session)
      assert.equal(rows.length, 1)
      const capture = JSON.parse(rows[0].capture) as { stdout: string; stderr: string }
      const meta = JSON.parse(rows[0].meta) as {
        withheld?: string
        stdout: { bytes_read: number }
      }
      assert.equal(meta.withheld, 'credentials_unestablished')
      assert.ok(capture.stdout === '' && capture.stderr === '', 'the withheld record keeps no text')
      assert.ok(meta.stdout.bytes_read > 0, 'the CLI printed output, counted only')
      const printed = JSON.parse(await sessionFile(session.lineage, 'printed')) as { text: string }
      assert.ok(printed.text.includes(CODEX_ACCOUNT_CANARY), 'the CLI printed the account canary')
      assert.ok(!rows[0].capture.includes(CODEX_ACCOUNT_CANARY), 'the account canary leaked')
      await world.noGuestLeft()
      assertionPassed(t.name)
    },
  )
})
