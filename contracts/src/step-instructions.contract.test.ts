import { test, expect } from 'vitest'
import { validate } from './index.ts'

const id = (n: number) => `7c3e1d04-92ab-4f6e-b81d-${n.toString(16).padStart(12, '0')}`

const fields = {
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
const update = { ...fields, page_save: 1, expected_revision: '4', save_id: id(9) }

// Four UTF-16 units each: two astral characters.
const ASTRAL = '\u{1F50C}'

test('settings carry each agent step’s instructions; Inventory and empty text are refused', () => {
  validate('AgentSettings', { ...fields, revision: '4' })
  validate('AgentSettingsUpdate', {
    ...update,
    stage_instructions: { research: 'Open the datasheet first.', images: 'Keep the bag.' },
  })
  // 1,000 astral characters fit the contract; the server counts the limit in characters.
  validate('AgentSettingsUpdate', {
    ...update,
    stage_instructions: { examine: ASTRAL.repeat(1000) },
  })
  const { stage_instructions: _missing, ...withoutInstructions } = update
  for (const body of [
    withoutInstructions,
    { ...update, stage_instructions: { inventory: 'Count the reels.' } },
    { ...update, stage_instructions: { research: '' } },
    { ...update, stage_instructions: { research: null } },
    { ...update, stage_instructions: { research: 'x'.repeat(2001) } },
  ]) {
    expect(() => validate('AgentSettingsUpdate', body)).toThrow(
      expect.objectContaining({ message: 'invalid_contract' }),
    )
  }
})

const sections = [
  { name: 'batch', count: 0 },
  { name: 'human', count: 1 },
  { name: 'asked', count: 0 },
  { name: 'evidence', count: 0 },
  { name: 'match', count: 0 },
  { name: 'identity', count: 0 },
  { name: 'observations', count: 0 },
  { name: 'vocabulary', count: 0 },
]
const guidance = {
  kind: 'step_guidance',
  source: 'human',
  stage: 'research',
  text: 'Open the manufacturer’s own datasheet first.',
}
const brief = (entries: unknown[]) => ({
  schema_version: 'bench-intake-brief/1',
  stage: 'research',
  lot_id: id(4),
  revision: '12',
  sections,
  entries,
})

test('a brief’s step guidance is the operator’s, for a step, within the limit', () => {
  validate('SessionBrief', brief([guidance]))
  validate('SessionBrief', brief([{ ...guidance, text: ASTRAL.repeat(1000) }]))
  for (const entry of [
    { ...guidance, source: 'agent' },
    { ...guidance, stage: 'inventory' },
    { ...guidance, text: '' },
    { ...guidance, text: 'x'.repeat(1001) },
    { ...guidance, extra: true },
  ]) {
    expect(() => validate('SessionBrief', brief([entry]))).toThrow(
      expect.objectContaining({ message: 'invalid_contract' }),
    )
  }
})
