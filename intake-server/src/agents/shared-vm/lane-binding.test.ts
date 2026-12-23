import { assert, describe, test } from 'vitest'
import {
  commandCredential,
  guestProvider,
  isLaneSelector,
  laneBinding,
  laneFromEnvironment,
  providerRoute,
  sameCredential,
  turnCredential,
  type LaneBinding,
} from './lane-binding.ts'

const VERSION = 'a1'.repeat(16)
const OTHER = 'b2'.repeat(16)
const RUN = '00000000-0000-4000-8000-000000000001'

const binding = (values: Partial<LaneBinding> = {}): LaneBinding => ({
  selector: 'default',
  route: 'claude',
  version_id: VERSION,
  run_id: RUN,
  credential_missing: false,
  ...values,
})

describe('lane-binding', () => {
  test('a provider and method name one route', () => {
    assert.strictEqual(providerRoute('claude', 'subscription'), 'claude')
    assert.strictEqual(providerRoute('codex', 'subscription'), 'codex')
    assert.strictEqual(providerRoute('claude', 'api_key'), 'claude-key')
    assert.strictEqual(providerRoute('codex', 'api_key'), 'codex-key')
  })

  test('exactly one flag selects the provider a guest runs', () => {
    const claude = { INTAKE_VM_CLAUDE_SUBSCRIPTION: '1' }
    const codex = { INTAKE_VM_CODEX_SUBSCRIPTION: '1' }

    assert.deepEqual(guestProvider(claude), { provider: 'claude', authentication: 'subscription' })
    assert.deepEqual(guestProvider(codex), { provider: 'codex', authentication: 'subscription' })
    assert.deepEqual(guestProvider({ INTAKE_VM_API_KEY_PROVIDER: 'codex' }), {
      provider: 'codex',
      authentication: 'api_key',
    })
    assert.isUndefined(guestProvider({ INTAKE_VM_CLAUDE_SUBSCRIPTION: '0' }))
    for (const env of [
      { ...claude, ...codex },
      { ...claude, INTAKE_VM_API_KEY_PROVIDER: 'claude' },
      { INTAKE_VM_API_KEY_PROVIDER: 'other' },
      { INTAKE_VM_API_KEY_PROVIDER: '' },
    ]) {
      assert.throws(() => guestProvider(env), 'invalid_lane')
    }
  })

  test('a selector is the default, a probe or a version', () => {
    assert.isTrue(['default', 'probe', VERSION].every(isLaneSelector))
    assert.isFalse(
      ['', 'latest', VERSION.toUpperCase(), VERSION.slice(1), null].some(isLaneSelector),
    )
  })

  test('a binding holds what its selector can mount', () => {
    for (const valid of [
      binding(),
      binding({ version_id: null, credential_missing: true }),
      binding({ selector: VERSION }),
      binding({ selector: VERSION, version_id: null, credential_missing: true }),
      binding({ selector: 'probe', version_id: null }),
      binding({ route: 'none', version_id: null }),
    ]) {
      assert.deepEqual(laneBinding(valid), valid)
    }
    for (const invalid of [
      binding({ version_id: null }),
      binding({ credential_missing: true }),
      binding({ selector: VERSION, version_id: OTHER }),
      binding({ selector: 'probe' }),
      binding({ selector: 'probe', version_id: null, credential_missing: true }),
      binding({ route: 'none' }),
    ]) {
      assert.throws(() => laneBinding(invalid), 'invalid_lane')
    }
  })

  test('a binding has exactly its fields, each of its own kind', () => {
    const { run_id: _run, ...short } = binding()
    for (const invalid of [
      null,
      [],
      short,
      { ...binding(), extra: 1 },
      { ...binding(), selector: 'latest' },
      { ...binding(), route: 'other' },
      { ...binding(), run_id: 'run' },
      { ...binding(), credential_missing: 0 },
      { ...binding(), version_id: 'rev-a' },
    ]) {
      assert.throws(() => laneBinding(invalid), 'invalid_lane')
    }
  })

  test("a command's credential is its lane's, or refused", () => {
    const credential = turnCredential(binding())

    assert.deepEqual(credential, { route: 'claude', version_id: VERSION, run_id: RUN })
    assert.deepEqual(commandCredential(credential), credential)
    assert.deepEqual(commandCredential({ ...credential, version_id: null }), {
      ...credential,
      version_id: null,
    })
    for (const invalid of [
      undefined,
      { ...credential, extra: 1 },
      { ...credential, route: 'other' },
      { ...credential, run_id: 1 },
      { ...credential, run_id: 'run' },
      { ...credential, version_id: 'rev-a' },
    ]) {
      assert.isUndefined(commandCredential(invalid))
    }
  })

  test('two credentials are the same only in every field', () => {
    const credential = turnCredential(binding())

    assert.isTrue(sameCredential(credential, { ...credential }))
    assert.isFalse(sameCredential(credential, { ...credential, route: 'codex' }))
    assert.isFalse(sameCredential(credential, { ...credential, version_id: OTHER }))
    assert.isFalse(sameCredential(credential, { ...credential, run_id: RUN.replace('1', '2') }))
  })

  test("a guest reads its lane from the keeper's variables", () => {
    const env = {
      INTAKE_VM_LANE_SELECTOR: 'default',
      INTAKE_VM_CREDENTIAL_VERSION: VERSION,
      INTAKE_VM_RUN_ID: RUN,
      INTAKE_VM_CREDENTIAL_MISSING: '0',
    }

    assert.deepEqual(laneFromEnvironment(env, 'claude'), binding())
    assert.deepEqual(
      laneFromEnvironment(
        { ...env, INTAKE_VM_CREDENTIAL_VERSION: 'none', INTAKE_VM_CREDENTIAL_MISSING: '1' },
        'claude',
      ),
      binding({ version_id: null, credential_missing: true }),
    )
    // A keeper of another release sets no such variables.
    assert.throws(() => laneFromEnvironment({}, 'claude'), 'invalid_lane')
    assert.throws(
      () => laneFromEnvironment({ ...env, INTAKE_VM_CREDENTIAL_MISSING: 'no' }, 'claude'),
      'invalid_lane',
    )
    assert.throws(
      () => laneFromEnvironment({ ...env, INTAKE_VM_RUN_ID: undefined }, 'claude'),
      'invalid_lane',
    )
  })
})
