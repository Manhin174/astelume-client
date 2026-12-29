// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import {
  CodeFrame,
  ModalDrawer,
  OpticalCheckbox,
  OpticalRadio,
  OpticalSelect,
  OpticalSlider,
  OpticalTooltip,
  ProviderMark,
  Skeleton,
  ToastQueue,
  useToastQueue,
} from '../src'
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
const choices = [
  { label: 'Alpha', value: 'a' },
  { label: 'Bravo', value: 'b', disabled: true },
  { label: 'Charlie', value: 'c', subtitle: '低延迟', badge: '0.15×' },
  { label: 'Delta', value: 'd', warning: true },
]
function Select() {
  const [value, set] = useState('a')
  return <OpticalSelect label="线路" value={value} options={choices} onChange={set} />
}
it('navigates options, skipping disabled items, and restores focus on cancel and selection', async () => {
  const user = userEvent.setup()
  render(<Select />)
  const trigger = screen.getByRole('combobox')
  await user.tab()
  await user.keyboard('{ArrowDown}{ArrowDown}')
  const popup = screen.getByRole('listbox')
  expect(trigger).toHaveAttribute('aria-controls', popup.id)
  expect(trigger).toHaveAttribute(
    'aria-activedescendant',
    screen.getByRole('option', { name: /Charlie/ }).id,
  )
  expect(screen.getByText('0.15×')).toBeVisible()
  expect(screen.getByText('警示')).toBeVisible()
  expect(screen.getByRole('option', { name: 'Bravo' })).toHaveAttribute('aria-disabled', 'true')
  await user.keyboard('{Enter}')
  expect(trigger).toHaveFocus()
  expect(trigger).toHaveAttribute('data-value', 'c')
  await user.keyboard('{End}{Home}{Escape}')
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(trigger).toHaveAttribute('data-value', 'c')
  await user.keyboard('d{Enter}')
  expect(trigger).toHaveAttribute('data-value', 'd')
  await user.keyboard('{Home}{Enter}')
  expect(trigger).toHaveAttribute('data-value', 'a')
})
it('keeps the list in the active modal, supports search and closes on an outside press', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(
    <ModalDrawer title="弹窗" onClose={() => {}}>
      <OpticalSelect
        label="厂商"
        value="a"
        options={Array.from({ length: 13 }, (_, i) => ({ value: String(i), label: '厂商' + i }))}
        onChange={onChange}
      />
    </ModalDrawer>,
  )
  const dialog = screen.getByRole('dialog')
  await user.click(screen.getByRole('combobox'))
  const input = within(dialog).getByRole('searchbox')
  expect(input).toHaveFocus()
  await user.type(input, '厂商12')
  expect(screen.getAllByRole('option')).toHaveLength(1)
  await user.keyboard('{Enter}')
  expect(onChange).toHaveBeenCalledWith('12')
  await user.click(screen.getByRole('combobox'))
  await user.click(within(dialog).getByText('弹窗'))
  expect(screen.queryByRole('listbox')).toBeNull()
})
it('exposes mixed selection, radio keyboard controls, slider ticks and bounded fractional values', async () => {
  const user = userEvent.setup()
  const toggle = vi.fn(),
    radio = vi.fn()
  function Fixture() {
    const [value, set] = useState(0.5)
    return (
      <>
        <OpticalCheckbox checked={false} indeterminate onChange={toggle}>
          部分
        </OpticalCheckbox>
        <div role="radiogroup" aria-label="用途">
          <OpticalRadio checked name="choice" value="a" onChange={radio}>
            A
          </OpticalRadio>
          <OpticalRadio checked={false} name="choice" value="b" onChange={radio}>
            B
          </OpticalRadio>
        </div>
        <OpticalSlider
          min={0}
          max={1}
          step={0.1}
          value={value}
          onChange={set}
          ticks={[0, 0.5, 1]}
          aria-label="温度"
        />
        <Skeleton />
      </>
    )
  }
  const { container } = render(<Fixture />)
  expect(container.querySelector('input,select')).toBeNull()
  expect(screen.getByRole('checkbox')).toBePartiallyChecked()
  await user.tab()
  await user.keyboard(' ')
  expect(toggle).toHaveBeenCalledWith(true)
  await user.tab()
  await user.keyboard('{ArrowRight}')
  expect(screen.getByRole('radio', { name: 'B' })).toHaveFocus()
  expect(radio).toHaveBeenCalledWith(true)
  const slider = screen.getByRole('slider')
  slider.focus()
  await user.keyboard('{ArrowUp}{ArrowUp}')
  expect(slider).toHaveAttribute('aria-valuenow', '0.7')
  await user.keyboard('{End}{ArrowRight}')
  expect(slider).toHaveAttribute('aria-valuenow', '1')
  await user.keyboard('{Home}{ArrowLeft}')
  expect(slider).toHaveAttribute('aria-valuenow', '0')
  expect(container.querySelectorAll('.opt-track i')).toHaveLength(3)
})
it('stacks three notifications, preserves undo, pauses the timer and finalizes once', () => {
  vi.useFakeTimers()
  const undo = vi.fn(),
    commit = vi.fn()
  function Fixture() {
    const queue = useToastQueue()
    return (
      <>
        <button
          onClick={() =>
            queue.notify('已移除', {
              duration: 8000,
              onDismiss: commit,
              action: { label: '撤销', run: undo },
            })
          }
        >
          删除
        </button>
        <button onClick={() => queue.notify('提示')}>显示</button>
        <ToastQueue {...queue} />
      </>
    )
  }
  render(<Fixture />)
  fireEvent.click(screen.getByText('删除'))
  for (let n = 0; n < 4; n++) fireEvent.click(screen.getByText('显示'))
  expect(screen.getAllByRole('status')).toHaveLength(3)
  act(() => vi.advanceTimersByTime(7000))
  fireEvent.mouseEnter(screen.getByText('已移除').parentElement!)
  act(() => vi.advanceTimersByTime(10000))
  expect(commit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('撤销'))
  expect(undo).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByText('删除'))
  act(() => vi.advanceTimersByTime(7999))
  expect(commit).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(1))
  expect(commit).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByText('删除'))
  fireEvent.click(screen.getByLabelText('关闭通知'))
  expect(commit).toHaveBeenCalledTimes(2)
})
it('delays keyboard tooltips by 220 ms, escapes, and decorates diff lines without injecting code', () => {
  vi.useFakeTimers()
  const { container } = render(
    <>
      <button data-tooltip="快捷键">说明</button>
      <OpticalTooltip />
      <CodeFrame language="patch" code={'+<script>test</script>\n-delete'} />
      <ProviderMark provider="其他" />
    </>,
  )
  screen.getByText('说明').focus()
  fireEvent.scroll(window)
  fireEvent.mouseOut(document.body)
  act(() => vi.advanceTimersByTime(219))
  expect(screen.queryByRole('tooltip')).toBeNull()
  act(() => vi.advanceTimersByTime(1))
  expect(screen.getByRole('tooltip')).toHaveTextContent('快捷键')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('tooltip')).toBeNull()
  expect(container.querySelector('[data-change=add]')).toHaveTextContent('+<script>test</script>')
  expect(container.querySelector('[data-change=remove]')).toHaveTextContent('-delete')
  expect(container.querySelector('script')).toBeNull()
  expect(container.querySelector('.opt-provider text')).toHaveTextContent('其他')
})
