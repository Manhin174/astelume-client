import { expect, type Locator } from '@playwright/test'
export async function choose(
  control: Locator,
  target: string | { label: string } | { index: number },
) {
  await expect(control).toHaveRole('combobox')
  await control.click()
  await expect(control.page().locator('.opt-select[aria-expanded=true]')).toHaveCount(1)
  const popup = control.page().locator('.opt-menu [role="listbox"]')
  const option =
    typeof target === 'string'
      ? popup.locator('[role="option"][data-value=' + JSON.stringify(target) + ']')
      : 'label' in target
        ? popup.getByRole('option', { name: target.label, exact: true })
        : popup.getByRole('option').nth(target.index)
  await option.click()
  await expect(popup).toHaveCount(0)
}
