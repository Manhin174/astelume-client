import { screen } from '@testing-library/react'
import type userEvent from '@testing-library/user-event'
export async function choose(
  user: ReturnType<typeof userEvent.setup>,
  control: HTMLElement,
  value: string,
) {
  if (control.getAttribute('aria-expanded') !== 'true') await user.click(control)
  const item = screen.getAllByRole('option').find((el) => el.dataset.value === value)
  if (!item) throw new Error('缺少选项 ' + value)
  await user.click(item)
}
