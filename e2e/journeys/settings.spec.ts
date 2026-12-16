import { expect, test } from '@playwright/test'

test('an agent setting keeps its saved value after a reload', async ({ page }) => {
  await page.goto('/#settings/agents/sessions')
  // The setting's row and its stepper share the name; the stepper is the inner group.
  const stepper = page.getByRole('group', { name: 'Sessions at once', exact: true }).last()
  const value = stepper.getByRole('status')
  await expect(value).toHaveText(/^\d+$/)
  const before = Number(await value.textContent())

  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/v1/agent-settings' &&
      response.request().method() !== 'GET',
  )
  await stepper.getByRole('button', { name: 'One more' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  expect((await saved).ok()).toBe(true)

  await page.reload()
  await expect(value).toHaveText(String(before + 1))
})
