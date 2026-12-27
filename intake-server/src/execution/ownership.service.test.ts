import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testId } from '@invimport/contracts/testing'
import { afterEach, assert, beforeEach, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import {
  durableExclusive,
  ExternalGate,
  privateWitnesses,
  publishExclusive,
  reconcileWitnesses,
  requireGateRoot,
} from './ownership.service.ts'

const INTENT = testId('a', 1)
const DEPLOYMENT = testId('a', 2)
const PLAN = Buffer.alloc(32, 1)
const REQUEST = Buffer.alloc(32, 2)

describe('ownership.service', () => {
  let root: string
  let gate: ExternalGate

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'ownership-')))
    mkdirSync(join(root, 'witnesses'), { mode: 0o700 })
    activate({ enabled: true })
    gate = new ExternalGate(root)
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  function activate(value: unknown) {
    writeFileSync(join(root, 'activation.json'), JSON.stringify(value), { mode: 0o600 })
  }

  test('an exclusive file is private, whole and never replaced', async () => {
    for (const write of [durableExclusive, publishExclusive]) {
      const path = join(root, write.name)
      await write(path, 'first')

      assert.strictEqual(statSync(path).mode & 0o777, 0o600)
      await expect(write(path, 'second')).rejects.toMatchObject({ code: 'EEXIST' })
      assert.strictEqual(readFileSync(path, 'utf8'), 'first')
    }
    assert.isFalse(readdirSync(root).some((name) => name.endsWith('.tmp')))
  })

  test('only an explicit true activates the gate', async () => {
    assert.isTrue((await gate.activation()).enabled)
    for (const value of [{ enabled: false }, { enabled: 'true' }, {}, null]) {
      activate(value)
      await expect(gate.activation(), JSON.stringify(value)).rejects.toThrow('apply_disabled')
    }
  })

  test('a gate or activation others could change is refused', async () => {
    const link = `${root}-link`
    symlinkSync(root, link)
    try {
      await expect(requireGateRoot(link)).rejects.toThrow('private_executor_state_required')
    } finally {
      rmSync(link)
    }
    await requireGateRoot(root)
    chmodSync(join(root, 'activation.json'), 0o644)
    await expect(gate.activation()).rejects.toThrow('private_executor_state_required')
    chmodSync(join(root, 'activation.json'), 0o600)
    chmodSync(root, 0o750)
    await expect(gate.activation()).rejects.toThrow('private_executor_state_required')
    chmodSync(root, 0o700)
  })

  test('witnesses are private files named for their intent', async () => {
    await gate.witness(INTENT, PLAN, REQUEST, DEPLOYMENT)
    assert.deepEqual(await privateWitnesses(root), [INTENT])

    const stray = join(root, 'witnesses', 'stray')
    writeFileSync(stray, '', { mode: 0o600 })
    await expect(privateWitnesses(root)).rejects.toThrow('external_witness_corrupt')
    rmSync(stray)
    writeFileSync(`${stray}.json`, '', { mode: 0o600 })
    await expect(privateWitnesses(root)).rejects.toThrow('invalid_executor_id')
    rmSync(`${stray}.json`)
    chmodSync(join(root, 'witnesses', `${INTENT}.json`), 0o644)
    await expect(privateWitnesses(root)).rejects.toThrow('private_executor_state_required')
  })

  test('a witness is written once, and only for an intent ID', async () => {
    await gate.witness(INTENT, PLAN, REQUEST, DEPLOYMENT)

    await expect(gate.witness(INTENT, PLAN, REQUEST, DEPLOYMENT)).rejects.toMatchObject({
      code: 'EEXIST',
    })
    await expect(gate.witness('../activation', PLAN, REQUEST, DEPLOYMENT)).rejects.toThrow(
      'invalid_executor_id',
    )
  })

  test('every witness must name an intent this database keeps, exactly', async () => {
    await gate.witness(INTENT, PLAN, REQUEST, DEPLOYMENT)
    const row = {
      id: INTENT,
      deployment_id: DEPLOYMENT,
      request_digest: REQUEST,
      plan_digest: PLAN,
    }
    const reconcile = (rows: object[]) =>
      reconcileWitnesses(
        fakePool([
          { match: 'to_regclass', reply: () => [{ media: 'x', supported: 'x' }] },
          {
            match: 'FROM executor_intent',
            reply: ([intents]) => ((intents as string[]).includes(INTENT) ? rows : []),
          },
        ]).pool,
        root,
      )

    await reconcile([row])
    for (const rows of [
      [],
      [row, row],
      [{ ...row, deployment_id: testId('a', 3) }],
      [{ ...row, request_digest: PLAN }],
      [{ ...row, plan_digest: REQUEST }],
      [{ ...row, id: testId('a', 3) }],
    ]) {
      await expect(reconcile(rows)).rejects.toThrow('restore_history_missing')
    }
  })

  test('many witnesses are asked of the database a few times, and each is still checked', async () => {
    const intents = Array.from({ length: 450 }, (_, n) => testId('b', n + 1))
    for (const intent of intents) {
      await gate.witness(intent, PLAN, REQUEST, DEPLOYMENT)
    }
    const asked: string[][] = []
    const reconcile = (changed?: string) =>
      reconcileWitnesses(
        fakePool([
          { match: 'to_regclass', reply: () => [{ media: 'x', supported: 'x' }] },
          {
            match: 'FROM executor_intent',
            reply: ([ids]) => {
              asked.push(ids as string[])
              return (ids as string[]).toReversed().map((id) => ({
                id,
                deployment_id: DEPLOYMENT,
                request_digest: id === changed ? PLAN : REQUEST,
                plan_digest: PLAN,
              }))
            },
          },
        ]).pool,
        root,
      )

    await reconcile()

    assert.sameMembers(asked.flat(), intents)
    assert.isAtMost(asked.length, 3)
    for (const changed of [intents[0], intents[449]]) {
      await expect(reconcile(changed)).rejects.toThrow('restore_history_missing')
    }
  })

  test('a witness whose intent is missing is refused though another intent is kept twice', async () => {
    const other = testId('a', 3)
    for (const intent of [INTENT, other]) {
      await gate.witness(intent, PLAN, REQUEST, DEPLOYMENT)
    }
    const row = {
      id: INTENT,
      deployment_id: DEPLOYMENT,
      request_digest: REQUEST,
      plan_digest: PLAN,
    }
    const { pool } = fakePool([
      { match: 'to_regclass', reply: () => [{ media: 'x', supported: 'x' }] },
      { match: 'FROM executor_intent', reply: () => [row, row] },
    ])

    await expect(reconcileWitnesses(pool, root)).rejects.toThrow('restore_history_missing')
  })

  test('one claim holds the gate until its own owner releases it', async () => {
    const claim = await gate.claim()
    await gate.requireClaim(claim.token)

    await expect(gate.claim()).rejects.toMatchObject({ code: 'EEXIST' })
    await expect(gate.requireClaim(testId('a', 9))).rejects.toThrow('host_claim_missing')
    await expect(gate.requireClaim('x')).rejects.toThrow('invalid_executor_id')
    writeFileSync(join(root, 'writer', 'owner'), testId('a', 9))
    await expect(claim.releaseAfterReap()).rejects.toThrow('host_owner_changed')
    writeFileSync(join(root, 'writer', 'owner'), claim.token)
    await claim.releaseAfterReap()
    assert.isFalse(existsSync(join(root, 'writer')))
    await (await gate.claim()).releaseAfterReap()
  })

  test('a disabled gate cannot be claimed', async () => {
    activate({ enabled: false })

    await expect(gate.claim()).rejects.toThrow('apply_disabled')
    assert.isFalse(existsSync(join(root, 'writer')))
  })
})
