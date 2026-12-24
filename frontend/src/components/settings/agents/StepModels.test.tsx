import { within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { AGENT_INSTRUCTION_STAGES, AGENT_SETTINGS_STAGES } from '@invimport/contracts'
import { agentSettings } from '#/test/agent-settings'
import { agentsPageCard } from '#/test/agents-page'
import { pickerText, pickOption } from '#/test/picker'
import { STAGE_LABEL } from './provider-form'

const CARD = 'Provider and model per step'
const saved = agentSettings('7', {
  provider: 'claude',
  authentication: 'subscription',
  model: 'opus',
})

test('every step has its own model, and only some take instructions', async () => {
  const { card } = await agentsPageCard(CARD)
  for (const stage of AGENT_SETTINGS_STAGES) {
    const step = card.getByRole('group', { name: STAGE_LABEL[stage] })
    expect(pickerText(STAGE_LABEL[stage], step)).toMatch(/^Default · Claude/)
    expect(
      within(step).queryByRole('button', { name: `Instructions for ${STAGE_LABEL[stage]}` }) !==
        null,
    ).toBe((AGENT_INSTRUCTION_STAGES as readonly string[]).includes(stage))
  }
})

test('one step’s model is changed and set back without touching the others', async () => {
  const { card, save, server } = await agentsPageCard(CARD)
  const user = userEvent.setup()
  const research = card.getByRole('group', { name: STAGE_LABEL.research })
  await user.click(within(research).getByRole('combobox', { name: STAGE_LABEL.research }))
  await user.click(within(research).getByRole('option', { name: /^Haiku/ }))
  expect(within(research).getByRole('img', { name: 'Changed, not saved' })).toBeVisible()
  await save()
  const [sent] = server.sent()
  expect(sent.stage_selections.research).toMatchObject({
    provider: 'claude',
    model: expect.stringMatching(/haiku/),
  })
  expect({ ...sent.stage_selections, research: undefined }).toEqual({
    ...saved.stage_selections,
    research: undefined,
  })

  await pickOption(user, STAGE_LABEL.research, /^Default · /, research)
  await save()
  expect(server.sent()[1].stage_selections.research).toBeUndefined()
})

test('a step set to a provider that is off keeps it, and says what to do', async () => {
  const { card } = await agentsPageCard(CARD, {
    stage_selections: { images: { provider: 'codex', model: 'gpt-6.2-sol' } },
  })
  const images = within(card.getByRole('group', { name: STAGE_LABEL.images }))
  expect(images.getByText(/Codex is off\. Choose another model or turn Codex on\./)).toBeVisible()
  const examine = within(card.getByRole('group', { name: STAGE_LABEL.examine }))
  expect(examine.queryByText(/is off/)).toBeNull()
})
