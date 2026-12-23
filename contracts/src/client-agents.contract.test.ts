import { assert, test, expect } from 'vitest'
import { agentsClient, IntakeRequestError } from '../generated/client.ts'
import { validate } from './index.ts'
import type {
  AgentSettingsDto,
  AgentSettingsUpdateDto,
  AgentSettingsSaveResultDto,
} from './agents.ts'

const saveId = '10000000-0000-4000-8000-000000000001'
const fields: Omit<AgentSettingsDto, 'revision'> = {
  providers: {
    claude: { enabled: true, authentication: 'subscription', default_model: 'sonnet' },
    codex: { enabled: false, authentication: 'subscription', default_model: 'gpt-6.1-sol' },
  },
  default_provider: 'claude',
  stage_selections: {},
  stage_instructions: {},
  session_concurrency: 3,
  lots_per_session: { research: 5, images: 8 },
  new_batch_instructions: '',
  part_description_style: '',
  auto_tags_default: false,
  low_confidence: 'provisional',
  important_fields: ['quantity'],
  web: { public_pages: true, prefer_datasheets: true },
}
const update: AgentSettingsUpdateDto = {
  ...fields,
  page_save: 1,
  expected_revision: '4',
  save_id: saveId,
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function clientAnswering(response: () => Response) {
  const sent: unknown[] = []
  const transport: typeof fetch = async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)))
    return response()
  }
  return { sent, client: agentsClient('http://127.0.0.1:1', 'a'.repeat(64), transport) }
}

test('a settings update carries its save ID, and one without it is refused before sending', async () => {
  const { save_id: _saveId, ...withoutId } = update
  expect(() => validate('AgentSettingsUpdate', withoutId)).toThrow(
    expect.objectContaining({ message: 'invalid_contract' }),
  )
  expect(() => validate('AgentSettingsUpdate', { ...update, save_id: 'not-a-uuid' })).toThrow(
    expect.objectContaining({
      message: 'invalid_contract',
    }),
  )
  const { sent, client } = clientAnswering(() => json({ ...fields, revision: '5' }))
  assert.deepEqual(await client.saveSettings(update), { ...fields, revision: '5' })
  assert.deepEqual(sent, [update])
})

test('lots per session take 1 to 20 for each stage, in settings and in a save', () => {
  for (const lots of [1, 20]) {
    const lots_per_session = { research: lots, images: lots }
    validate('AgentSettings', { ...fields, lots_per_session, revision: '4' })
    validate('AgentSettingsUpdate', { ...update, lots_per_session })
  }
  for (const lots_per_session of [
    { research: 0, images: 8 },
    { research: 5, images: 21 },
    { research: 2.5, images: 8 },
    { research: 5 },
  ]) {
    expect(() => validate('AgentSettingsUpdate', { ...update, lots_per_session })).toThrow(
      expect.objectContaining({
        message: 'invalid_contract',
      }),
    )
  }
})

test('a save answers with the saved settings or, for a resend that already applied, its receipt', async () => {
  const replay: AgentSettingsSaveResultDto = { save_id: saveId, revision: '5', replayed: true }
  const { client } = clientAnswering(() => json(replay))
  assert.deepEqual(await client.saveSettings(update), replay)
  // A receipt is never mistaken for settings, nor settings for a receipt.
  expect(() => validate('AgentSettingsSaveResult', { ...replay, revision: '0' })).toThrow(
    expect.objectContaining({
      message: 'invalid_contract',
    }),
  )
  expect(() =>
    validate('AgentSettingsSaveResult', { ...fields, revision: '5', replayed: true }),
  ).toThrow(expect.objectContaining({ message: 'invalid_contract' }))
})

test('a save the server cannot confirm is a typed error, apart from a conflict', async () => {
  for (const [code, status] of [
    ['save_outcome_unknown', 409],
    ['revision_conflict', 412],
  ] as const) {
    const { client } = clientAnswering(() =>
      json(
        {
          code,
          message: 'Agent request could not be accepted.',
          recovery: 'refresh',
          correlation_id: 'c',
        },
        status,
      ),
    )
    await expect(client.saveSettings(update)).rejects.toSatisfy(
      (value) =>
        ((error: unknown) => {
          assert.ok(error instanceof IntakeRequestError)
          assert.strictEqual(error.code, code)
          assert.strictEqual(error.status, status)
          return true
        })(value) === true,
    )
  }
})

const selection = { provider: 'claude', authentication: 'subscription', model: 'claude-opus-5-5' }

test('a selection seals an effort or none, and an effort of the wrong shape is refused', () => {
  validate('AgentSelection', selection)
  validate('AgentSelection', { ...selection, effort: 'high' })
  validate('AgentSelection', { ...selection, effort: 'x_high-2' })
  validate('AgentSelection', { ...selection, effort: 'a'.repeat(32) })
  for (const effort of ['', 'High', '2high', 'very high', 'a'.repeat(33), 'high\n', null, 3]) {
    expect(
      () => validate('AgentSelection', { ...selection, effort }),
      JSON.stringify(effort),
    ).toThrow(expect.objectContaining({ message: 'invalid_contract' }))
  }
})

test('a settings update is marked as a whole-page save, and any other marking is refused', () => {
  validate('AgentSettingsUpdate', update)
  const { page_save: _page, ...unmarked } = update
  for (const body of [unmarked, { ...update, page_save: 2 }, { ...update, page_save: true }]) {
    expect(() => validate('AgentSettingsUpdate', body)).toThrow(
      expect.objectContaining({ message: 'invalid_contract' }),
    )
  }
})

test('settings with step and provider efforts round-trip, and a bad effort is refused before sending', async () => {
  const withEfforts: AgentSettingsUpdateDto = {
    ...update,
    providers: {
      claude: { ...fields.providers.claude, default_effort: 'high' },
      codex: { ...fields.providers.codex, default_effort: 'low' },
    },
    stage_selections: {
      research: { provider: 'claude', model: 'claude-opus-5-5', effort: 'max' },
      images: { provider: 'claude', model: 'claude-sonnet-5' },
    },
  }
  const { page_save: _page, expected_revision: _revision, save_id: _saveId, ...saved } = withEfforts
  const { sent, client } = clientAnswering(() => json({ ...saved, revision: '5' }))
  assert.deepEqual(await client.saveSettings(withEfforts), { ...saved, revision: '5' })
  assert.deepEqual(sent, [withEfforts])
  const badStep = {
    ...withEfforts,
    stage_selections: { research: { provider: 'claude', model: 'claude-opus-5-5', effort: 'Max' } },
  }
  const badProvider = {
    ...withEfforts,
    providers: {
      ...withEfforts.providers,
      codex: { ...fields.providers.codex, default_effort: '' },
    },
  }
  for (const body of [badStep, badProvider]) {
    const refused = clientAnswering(() => json({ ...saved, revision: '5' }))
    await expect(refused.client.saveSettings(body as AgentSettingsUpdateDto)).rejects.toMatchObject(
      {
        message: 'invalid_contract',
      },
    )
    assert.deepEqual(refused.sent, [])
  }
})
