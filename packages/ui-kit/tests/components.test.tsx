// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, expect, it, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { AstelumePrismLogo, CodeFrame, ModalDrawer, SegmentedPill, StatusPill } from '../src'
afterEach(cleanup)

it('keeps every SVG paint reference local to the logo', () => {
  const { container } = render(
    <>
      <AstelumePrismLogo />
      <AstelumePrismLogo label="Astelume" />
    </>,
  )
  const ids = [...container.querySelectorAll('[id]')].map((n) => n.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(screen.getByRole('img', { name: 'Astelume' })).toHaveAttribute('viewBox', '0 0 520 520')
})
it('exposes value and status without relying on color', () => {
  const onChange = vi.fn()
  render(
    <>
      <SegmentedPill
        value="day"
        label="外观"
        options={[
          { value: 'day', label: '日' },
          { value: 'night', label: '夜' },
        ]}
        onChange={onChange}
      />
      <StatusPill tone="positive">已通过</StatusPill>
    </>,
  )
  expect(screen.getByText('日')).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByText('夜'))
  expect(onChange).toHaveBeenCalledWith('night')
  expect(screen.getByText('已通过').querySelector('svg')).toBeTruthy()
})
it('renders code as text only, then reports successful copying', async () => {
  const copy = vi.fn(async () => undefined)
  const code = '<img src=x onerror=alert(1)>'
  const { container } = render(<CodeFrame code={code} language="html" copy={copy} />)
  expect(container.querySelector('img')).toBeNull()
  fireEvent.click(screen.getByText('复制代码'))
  expect(await screen.findByText('已复制')).toBeVisible()
  expect(copy).toHaveBeenCalledWith(code)
})
it('labels the modal and handles cancellation and focus', () => {
  const onClose = vi.fn()
  render(
    <ModalDrawer title="设置" onClose={onClose}>
      <input data-autofocus aria-label="名称" />
    </ModalDrawer>,
  )
  const dialog = screen.getByRole('dialog', { name: '设置' })
  expect(screen.getByLabelText('名称')).toHaveFocus()
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
  expect(onClose).toHaveBeenCalledOnce()
})
