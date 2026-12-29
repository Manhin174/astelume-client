import { choose } from './controls'
import { expect, test } from '@playwright/test'
import { resolve } from 'node:path'
import { accessible, button, composer } from './workspace'

test.use({ serviceWorkers: 'block', trace: 'off' })

/** Exercise the actual Quick entry with a four-command, memory-only IPC
 * double. Never register a hotkey or start a Windows process in this test. */
for (const [width, height, theme] of [
  [360, 400, 'dark'],
  [700, 530, 'light'],
] as const) {
  test(
    'Quick Ask capsule streams, cancels and hands off the selected route · ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height })
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        if (
          url.origin !== 'https://quick.test' ||
          !/^\/(?:quick\.html|assets\/[\w.-]+)$/.test(url.pathname)
        ) {
          errors.push('unexpected request')
          return route.abort()
        }
        return route.fulfill({ path: resolve('apps/tauri-app/dist', url.pathname.slice(1)) })
      })
      await page.addInitScript((theme) => {
        const gateway = 'https://quick-gateway.test'
        localStorage.setItem('astelume.appearance.v2', JSON.stringify({ theme }))
        localStorage.setItem(
          'astelume.reasoning.memory.v1',
          JSON.stringify({ 'gpt-5.2': 'medium', 'claude-sonnet-4-5': 2048 }),
        )
        localStorage.setItem(
          'astelume.quick.choices',
          JSON.stringify([
            { gateway, model: 'claude-sonnet-4-5', protocol: 'anthropic-messages' },
            { gateway, model: 'gpt-5.2', protocol: 'openai-responses', starred: true },
            {
              gateway: 'https://elsewhere.test',
              model: 'other',
              protocol: 'openai-chat',
              starred: true,
            },
          ]),
        )
        const calls: { name: string; payload: unknown }[] = []
        Object.defineProperty(window, 'quickCommands', { value: calls })
        let finish: (() => void) | undefined
        Object.defineProperty(window, '__TAURI_INTERNALS__', {
          value: {
            transformCallback: () => 1,
            invoke: async (
              name: string,
              args: {
                chunks?: { onmessage: (chunk: number[]) => void }
                prompt?: { question: string }
              } = {},
            ) => {
              const { chunks, ...payload } = args
              calls.push({ name, payload })
              if (name === 'astelume_quick_status') return { gateway }
              if (name === 'astelume_quick_cancel') {
                finish?.()
                return
              }
              if (name === 'astelume_quick_transfer') return
              if (name !== 'astelume_quick_stream' || !chunks) throw Error('unexpected command')
              const emit = (data: object) =>
                chunks.onmessage([
                  ...new TextEncoder().encode('data: ' + JSON.stringify(data) + '\n\n'),
                ])
              emit({ type: 'response.reasoning_summary_text.delta', delta: '梳理目标' })
              emit({ type: 'response.output_text.delta', delta: '一段回答' })
              if (payload.prompt?.question === '请停止')
                await new Promise<void>((r) => {
                  finish = r
                })
              emit({ type: 'response.output_text.delta', delta: '，继续补全。' })
              emit({ type: 'response.completed', response: { status: 'completed' } })
            },
          },
        })
      }, theme)
      await page.goto('https://quick.test/quick.html')
      const model = page.getByLabel('快速切换模型')
      const slider = page.getByRole('slider', { name: '推理等级' })
      await expect(slider).toHaveCSS('height', '38px')
      await expect(slider).toHaveAttribute('aria-valuetext', '预算 2048')
      await page.evaluate(() => {
        localStorage.setItem(
          'astelume.reasoning.memory.v1',
          JSON.stringify({ 'gpt-5.2': 'medium', 'claude-sonnet-4-5': 'off' }),
        )
        window.dispatchEvent(new Event('focus'))
      })
      await expect(slider).toHaveAttribute('data-value', 'off')
      await model.click()
      await expect(page.getByRole('option')).toHaveCount(2)
      await page.keyboard.press('Escape')
      await choose(model, { label: '星标 · gpt-5.2' })
      await expect(slider).toHaveAttribute('aria-valuetext', '中 Medium')
      await slider.press('End')
      await slider.press('ArrowLeft')
      await expect(slider).toHaveAttribute('aria-valuetext', '高 High')
      await composer(page).fill('请停止')
      await composer(page).press('Enter')
      await expect(model).toBeDisabled()
      await expect(page.getByText('一段回答')).toBeVisible()
      await button(page, '停止生成').click()
      await expect(page.getByText('已停止生成')).toBeVisible()
      await expect(page.getByText('继续补全。', { exact: false })).toHaveCount(0)
      await composer(page).fill('如何转入主窗口？')
      await button(page, '发送消息').click()
      await expect(page.getByText('一段回答，继续补全。')).toBeVisible()
      await expect(page.locator('details')).toContainText('梳理目标')
      await expect(page.getByText('一段回答，继续补全。')).toBeInViewport({ ratio: 0.9 })
      await accessible(page, 'Quick Ask 窗口')
      if (process.env.ASTELUME_CAPTURE_V44)
        await page.screenshot({
          path: '.work/verification/screenshots-v44/quick-' + width + '.png',
          animations: 'disabled',
        })
      if (process.env.ASTELUME_CAPTURE_V41)
        await page.screenshot({
          path: '.work/verification/v41/quick-' + width + '.png',
          animations: 'disabled',
        })
      const overflow = await page
        .locator('.quick-root,.quick-card,.quick-controls,footer')
        .evaluateAll((els) =>
          els
            .filter(
              (el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
            )
            .map((el) => el.className),
        )
      expect(overflow).toEqual([])
      await button(page, '转入主窗口继续').click()
      await expect(button(page, '已转入主窗口')).toBeDisabled()
      const calls = await page.evaluate(
        () =>
          Reflect.get(window, 'quickCommands') as {
            name: string
            payload: { id?: string; prompt?: { id: string } }
          }[],
      )
      const writes = calls.filter((c) => c.name !== 'astelume_quick_status')
      expect(writes.map((c) => c.name)).toEqual([
        'astelume_quick_stream',
        'astelume_quick_cancel',
        'astelume_quick_stream',
        'astelume_quick_transfer',
      ])
      expect(writes[0]?.payload.prompt?.id).toBe(writes[1]?.payload.id)
      expect(writes[2]?.payload.prompt).toMatchObject({
        model: 'gpt-5.2',
        protocol: 'openai-responses',
        reasoning: { mode: 'effort', effort: 'high' },
      })
      expect(writes[3]?.payload).toEqual({
        prompt: writes[2]?.payload.prompt,
        answer: '一段回答，继续补全。',
        reasoning: '梳理目标',
        stopped: false,
      })
      expect(
        await page.evaluate(() =>
          /sk-|access_token|如何转入主窗口|一段回答/i.test(JSON.stringify(localStorage)),
        ),
      ).toBe(false)
      expect(errors).toEqual([])
    },
  )
}
