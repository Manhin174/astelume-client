import { test, expect, type Page } from '@playwright/test'
import { accessible, button, start } from './workspace'
import { navigate, settleMotion as settle } from './navigation'

test.use({ serviceWorkers: 'block', reducedMotion: 'no-preference' })

async function capture(page: Page, name: string) {
  if (process.env.ASTELUME_CAPTURE_V45)
    await page.screenshot({
      path: '.work/verification/screenshots-v45/' + name + '.png',
    })
}
async function openSlider(page: Page) {
  await start(page)
  await page.locator('.composer .model-capsule').click()
  const studio = page.locator('.model-studio')
  await studio.getByRole('button', { name: '查看分组 gpt-5.2' }).click()
  await studio.locator('.group-options > button').filter({ hasText: 'plus' }).click()
  const trigger = page.locator('.composer .reasoning-capsule')
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '思考设置' })
  const slider = dialog.getByRole('slider')
  await expect(slider).toHaveAttribute('aria-valuemax', '5')
  await dialog.getByRole('switch', { name: '解锁网关扩展' }).click()
  await dialog.getByRole('checkbox', { name: /Ultra/ }).click()
  await expect(slider).toHaveAttribute('aria-valuemax', '6')
  await expect(dialog.getByRole('button', { name: '档位勾选 · 7' })).toBeVisible()
  await expect(dialog).not.toContainText('CCS')
  await expect(dialog.locator('[aria-label*="CCS"]')).toHaveCount(0)
  await dialog.getByRole('button', { name: '档位勾选 · 7' }).click()
  await settle(dialog)
  return { trigger, dialog, slider }
}

test('v4.6 · 320px continuous scrub holds the panel in place through saturation and reversal', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 844 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (e) => {
    if (/ResizeObserver loop/i.test(e.text())) errors.push(e.text())
  })
  const { dialog, slider, trigger } = await openSlider(page)
  const rail = (await slider.boundingBox())!
  const anchor = (await dialog.boundingBox())!
  const y = rail.y + rail.height / 2
  const startX = rail.x + rail.height / 2
  const endX = rail.x + rail.width - rail.height / 2
  let maxDeltaX = 0,
    maxDeltaY = 0,
    maxThumbError = 0
  await page.mouse.move(startX, y)
  await page.mouse.down()
  for (let i = 0; i <= 48; i++) {
    const x = Math.round(startX + (endX - startX) * (0.5 - 0.55 * Math.cos((i * Math.PI) / 16)))
    await page.mouse.move(x, y)
    const { left, top, center } = await dialog.evaluate((el) => {
      const { left, top } = el.getBoundingClientRect()
      const thumb = el.querySelector('.opt-scrubber-thumb')!.getBoundingClientRect()
      return { left, top, center: thumb.left + thumb.width / 2 }
    })
    maxDeltaX = Math.max(maxDeltaX, Math.abs(left - anchor.x))
    maxDeltaY = Math.max(maxDeltaY, Math.abs(top - anchor.y))
    maxThumbError = Math.max(maxThumbError, Math.abs(center - Math.max(startX, Math.min(endX, x))))
  }
  await page.mouse.up()
  await expect(trigger).toHaveAttribute('data-value', 'ultra')
  await expect(dialog.locator('.opt-scrubber-bloom')).toHaveCSS('animation-duration', '0.18s')
  await expect(slider.locator('.opt-scrubber-fill > .opt-scrubber-dust')).toHaveCSS(
    'overflow',
    'hidden',
  )
  await info.attach('scrub-320.json', {
    body: JSON.stringify({ maxDeltaX, maxDeltaY, maxThumbError, errors }),
    contentType: 'application/json',
  })
  expect([maxDeltaX, maxDeltaY]).toEqual([0, 0])
  expect(maxThumbError).toBeLessThan(1)
  expect(errors).toEqual([])
})
test('optical motion uses one-shot message reveals, streaming breath, springs and card lift', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const effects: string[] = []
    Object.assign(window, { effects })
    document.addEventListener('animationstart', (e) => {
      if (!(e.target instanceof Element)) return
      if (e.animationName === 'optical-message')
        effects.push(e.target.classList.contains('user-message') ? 'user' : 'answer')
      if (
        e.animationName === 'optical-breathe' &&
        e.target.matches('.answer[data-streaming=true] .answer-heading svg')
      )
        effects.push('breathing')
    })
  })
  await start(page)
  await settle(page)
  const starter = page.locator('.starter-grid button').first()
  const rest = (await starter.boundingBox())!
  await starter.hover()
  await settle(starter)
  expect((await starter.boundingBox())!.y).toBe(rest.y - 2)
  expect(await starter.evaluate((el) => getComputedStyle(el, '::after').opacity)).toBe('1')
  await page.mouse.down()
  await settle(starter)
  expect(
    await starter.evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a),
  ).toBeCloseTo(0.98, 3)
  await page.mouse.up()
  await page.getByLabel('消息输入框').fill('观察流式输出')
  await button(page, '发送消息').click()
  await expect(button(page, '发送消息')).toBeVisible()
  const effects = await page.evaluate(() => Reflect.get(window, 'effects') as string[])
  expect(effects.filter((name) => name === 'user')).toHaveLength(1)
  expect(effects.filter((name) => name === 'answer')).toHaveLength(1)
  expect(effects).toContain('breathing')
  await expect(page.locator('.answer-heading > svg').first()).toHaveCSS('animation-name', 'none')
  await page.keyboard.press('Control+/')
  const shortcuts = page.getByRole('dialog')
  await expect(shortcuts).toHaveCSS('animation-name', 'opt-appear')
  expect(await shortcuts.evaluate((el) => getComputedStyle(el, '::backdrop').animationName)).toBe(
    'opt-fade',
  )
  await page.keyboard.press('Escape')
  await navigate(page, 'models')
  const route = page.locator('.content-page')
  await expect(route).toHaveCSS('animation-name', 'optical-page')
  await expect(route).toHaveCSS('animation-duration', '0.17s')
  await settle(page)
  const card = page.locator('.model-card').first()
  await card.hover()
  await settle(card)
  expect(await card.evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).f)).toBe(
    -2,
  )
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(card).toHaveCSS('transform', 'none')
  await expect(card).toHaveCSS('transition-duration', '0s')
})

test('settings tabs adapt at 900px and retain the open section when rotating', async ({ page }) => {
  await start(page)
  await navigate(page, 'settings')
  const tabs = page.getByRole('tablist', { name: '设置分类' })
  await tabs.getByRole('tab', { name: '诊断与维护' }).click()
  for (const width of [900, 899, 320, 844, 1024]) {
    await page.setViewportSize({ width, height: width === 844 ? 390 : 760 })
    await expect(tabs).toHaveAttribute('aria-orientation', width < 900 ? 'horizontal' : 'vertical')
    await expect(tabs.getByRole('tab', { selected: true })).toHaveText('诊断与维护')
    await expect(tabs.getByRole('tab', { selected: true })).toBeInViewport()
    expect(
      await page.locator('#settings-content').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1)
  }
})

for (const width of [1440, 390]) {
  const mobile = width === 390
  const height = mobile ? 844 : 900
  test.describe('Wave 4.5 · ' + width, () => {
    test.use({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile })
    test('Web navigation and the five searchable settings sections fit the viewport', async ({
      page,
    }) => {
      test.setTimeout(60000)
      await start(page)
      const dashboard = 'https://astelume.cc.cd/dashboard/overview'
      if (mobile) await button(page, '更多').click()
      const trigger = button(page, '生态切换')
      if (!mobile) {
        await expect(trigger).toHaveAttribute('data-tooltip', '生态切换')
        expect((await trigger.boundingBox())!.y).toBeGreaterThan(height - 100)
      }
      await trigger.click()
      const sites = page.getByRole('navigation', { name: '生态切换' })
      await expect(sites.locator(':scope > *')).toHaveText([
        '生态总站',
        'API 中转',
        'AI 工作台',
        '全球网络',
        '统一账户',
        '客户端下载',
      ])
      await expect(sites.getByRole('link', { name: 'API 中转' })).toHaveAttribute('href', dashboard)
      await expect(sites.locator('[aria-current="page"]')).toHaveText('AI 工作台')
      if (mobile) await settle(page.getByRole('dialog'))
      await expect(sites).toBeInViewport({ ratio: 1 })
      await capture(page, width + '-return')
      await page.keyboard.press('Escape')
      await expect(sites).toBeHidden()
      await expect(trigger).toBeFocused()
      if (mobile) await page.keyboard.press('Escape')
      await navigate(page, 'settings')
      const tabs = page.getByRole('tablist', { name: '设置分类' })
      const search = page.getByRole('searchbox', { name: '搜索设置项' })
      const content = page.locator('#settings-content')
      const names = [
        '外观与动效',
        '对话、语音与预算',
        '网关与账号',
        '数据、备份与同步',
        '诊断与维护',
      ]
      await expect(tabs.getByRole('tab')).toHaveText(names)
      await expect(tabs).toHaveAttribute('aria-orientation', mobile ? 'horizontal' : 'vertical')
      if (mobile) expect(await tabs.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
      else {
        expect((await tabs.boundingBox())!.width).toBe(220)
        expect((await content.boundingBox())!.width).toBe(760)
        await expect(trigger).toHaveText('生态切换')
        await trigger.click()
        await expect(sites.getByRole('link', { name: '生态总站' })).toHaveAttribute(
          'href',
          'https://astelume.cc.cd/',
        )
        await expect(sites).toBeInViewport({ ratio: 1 })
        await trigger.click()
        await capture(page, width + '-return')
      }
      for (const [i, name] of names.entries()) {
        const tab = tabs.getByRole('tab', { name })
        await tab.click()
        await expect(tab).toHaveAttribute('aria-selected', 'true')
        await expect(page.getByRole('tabpanel', { name })).toBeVisible()
        await expect(content.locator('.settings-group:visible')).toHaveCount(1)
        await expect(search).toBeInViewport()
        if (i === 3) {
          await expect(content.locator('.panel:visible')).toHaveCount(3)
          await expect(
            page.locator('#setting-sync details').filter({ hasText: '自托管 HTTPS 端点' }),
          ).toHaveJSProperty('open', false)
          await expect(page.locator('#setting-backup')).toContainText('ChatGPT')
          await expect(button(page, '导出加密全库备份')).toBeVisible()
        }
        if (i === 4) {
          await expect(page.locator('#setting-desktop')).toHaveCount(0)
          for (const id of ['health', 'probe', 'offline'])
            await expect(page.locator('#setting-' + id)).toBeVisible()
        }
        await settle(page.locator('.content-page'))
        await capture(page, width + '-settings-' + i)
        await accessible(page, name)
        const overflow = await content
          .locator('.panel:visible,.budget-grid:visible,.settings-group:visible')
          .evaluateAll((els) =>
            els
              .filter((el) => el.scrollWidth > el.clientWidth + 1)
              .map((el) => [el.className, el.scrollWidth - el.clientWidth]),
          )
        expect(overflow).toEqual([])
        if (i === 1) {
          const grid = page.locator('.budget-grid')
          await grid.evaluate((el) => el.scrollIntoView({ block: 'center' }))
          await expect(grid).toBeInViewport()
          const cells = await grid.locator('input').evaluateAll((els) =>
            els.map((el) => {
              const { x, y, width } = el.getBoundingClientRect()
              return [x, y, width]
            }),
          )
          expect(cells).toHaveLength(4)
          expect(new Set(cells.map((c) => c[0])).size).toBe(2)
          expect(new Set(cells.map((c) => c[1])).size).toBe(2)
          expect(new Set(cells.map((c) => c[2])).size).toBe(1)
          await capture(page, width + '-budget')
        }
      }
      await tabs.getByRole('tab', { name: '诊断与维护' }).press('Home')
      await tabs.getByRole('tab', { name: '外观与动效' }).press(mobile ? 'ArrowRight' : 'ArrowDown')
      const draft = page.locator('#setting-instructions textarea')
      await draft.fill('Private unsaved preference')
      await search.fill('private unsaved')
      await expect(content).toContainText('没有匹配')
      for (const [q, id] of Object.entries({
        预算: 'budget',
        记忆: 'memory',
        口令: 'backup',
        同步: 'sync',
        代理: 'probe',
        字号: 'font',
        动效: 'motion',
        退出: 'account',
        自检: 'health',
        BUDGET: 'budget',
        'font size': 'font',
        logout: 'account',
        motion: 'motion',
        proxy: 'probe',
        sync: 'sync',
      })) {
        await search.fill(q)
        await expect(page.locator('#setting-' + id + '[data-match=true]')).toBeVisible()
        await expect(content.locator('[data-match=false]:visible')).toHaveCount(0)
      }
      await search.fill('口令')
      await settle(content)
      await capture(page, width + '-search')
      await accessible(page, '口令过滤')
      await button(page, '清空搜索').click()
      await expect(tabs.getByRole('tab', { name: '对话、语音与预算' })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      await expect(draft).toHaveValue('Private unsaved preference')
      await search.fill('动效')
      await search.press('Enter')
      await expect(page.locator('#setting-motion')).toBeFocused()
      await expect(page.locator('#setting-motion')).toHaveAttribute('data-match', 'true')
      await expect(search).toHaveValue('')
      await search.fill('预算')
      await button(page, '定位到费用与上下文提醒').click()
      await expect(page.locator('#setting-budget')).toBeFocused()
      await expect(page.locator('.budget-grid')).toBeInViewport()
    })
    test('appearance persists, with live reduced motion overriding the saved mode', async ({
      page,
    }) => {
      await start(page)
      const root = page.locator('html')
      await expect(root).toHaveAttribute('data-motion', 'fluid')
      await navigate(page, 'settings')
      await button(page, '烟熏陶黑').click()
      await expect(root).toHaveAttribute('data-theme', 'dark')
      expect(await page.evaluate(() => localStorage.getItem('astelume.theme'))).toBe('dark')
      await button(page, '极简').click()
      await expect(root).toHaveAttribute('data-motion', 'minimal')
      await page.reload()
      await expect(root).toHaveAttribute('data-motion', 'minimal')
      await expect(button(page, '极简')).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Control+k')
      await expect(page.getByRole('dialog')).toHaveCSS('animation-name', 'none')
      await page.keyboard.press('Escape')
      await button(page, '流畅').click()
      await expect(root).toHaveAttribute('data-motion', 'fluid')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect(root).toHaveAttribute('data-motion', 'minimal')
      await expect(button(page, '流畅')).toHaveAttribute('aria-pressed', 'true')
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await expect(root).toHaveAttribute('data-motion', 'fluid')
      await page.keyboard.press('Control+k')
      await expect(page.getByRole('dialog')).toHaveCSS('animation-name', /opt-appear/)
      await page.keyboard.press('Escape')
      await capture(page, width + '-settings-dark')
    })
    test('captured motion is continuous, anchored and masked with two live leftward layers', async ({
      page,
    }, info) => {
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (message) => {
        if (/ResizeObserver loop/i.test(message.text())) errors.push(message.text())
      })
      await page.addInitScript(() => {
        const issues: string[] = []
        window.addEventListener('error', (e) => {
          if (/ResizeObserver loop/i.test(e.message)) issues.push(e.message)
        })
        Object.assign(window, { resizeIssues: issues })
        window.addEventListener('pointermove', (e) =>
          Object.assign(window, { currentPointer: e.clientX }),
        )
        localStorage.setItem('astelume.theme', 'dark')
      })
      const { trigger, dialog, slider } = await openSlider(page)
      const scrub = dialog.locator('.opt-scrubber')
      await expect(scrub).toHaveAttribute('data-nebula', 'true')
      const getMemory = () =>
        page.evaluate(() => localStorage.getItem('astelume.reasoning.memory.v1'))
      const memory = await getMemory()
      const before = (await trigger.boundingBox())!
      const text = await trigger.textContent()
      const box = (await slider.boundingBox())!
      const anchor = (await dialog.boundingBox())!
      const startX = box.x + box.height / 2,
        distance = box.width - box.height
      const session = await page.context().newCDPSession(page)
      const y = box.y + box.height / 2
      const touch = (type: 'touchStart' | 'touchMove', x: number) =>
        session.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x, y, id: 1 }] })
      if (mobile) await touch('touchStart', startX)
      else {
        await page.mouse.move(startX, y)
        await page.mouse.down()
      }
      const samples = []
      for (const f of [
        0.13, 0.274, 0.34, 0.45, 0.51, 0.622, 0.67, 0.78, 0.834, 0.89, 0.932, 1, 0.77, 0.53, 0.23,
        0.049, 0.49, 0.94,
      ]) {
        const x = Math.round(startX + distance * f)
        if (mobile) await touch('touchMove', x)
        else await page.mouse.move(x, y)
        const metrics = await dialog.evaluate(async (d) => {
          await new Promise(requestAnimationFrame)
          const el = (s: string) => d.querySelector<HTMLElement>(s)!
          const thumb = el('.opt-scrubber-thumb').getBoundingClientRect()
          const rect = d.getBoundingClientRect()
          return {
            left: rect.x,
            top: rect.y,
            center: thumb.x + thumb.width / 2,
            eventX: Reflect.get(window, 'currentPointer') as number,
            carrier: getComputedStyle(el('.opt-scrubber-carrier')).transitionDuration,
            fill: getComputedStyle(el('.opt-scrubber-fill')).transitionDuration,
            hue: getComputedStyle(el('.opt-scrubber-heading strong')).color,
          }
        })
        samples.push({ x, ...metrics })
        expect(metrics.left).toBe(anchor.x)
        expect(metrics.top).toBe(anchor.y)
        expect(Math.abs(metrics.center - x), JSON.stringify(samples)).toBeLessThan(1)
        expect([metrics.carrier, metrics.fill]).toEqual(['0s', '0s'])
        expect(await trigger.textContent()).toEqual(text)
        expect(await getMemory()).toBe(memory)
        if (f === 0.89) await expect(scrub).toHaveAttribute('data-aura', 'true')
        if (f === 0.45 && process.env.ASTELUME_CAPTURE_V45) {
          await settle(dialog.locator('.opt-scrubber-heading'))
          await capture(page, width + '-scrub-preview')
        }
      }
      expect(new Set(samples.map((s) => s.hue)).size).toBeGreaterThan(10)
      await info.attach('pointer-samples.json', {
        body: JSON.stringify(samples),
        contentType: 'application/json',
      })
      if (mobile)
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      else await page.mouse.up()
      await session.detach()
      await expect(trigger).toHaveAttribute('data-value', 'ultra')
      await expect(scrub).toHaveAttribute('data-dragging', 'false')
      await expect(scrub).toHaveAttribute('data-aura', 'true')
      await expect(dialog.locator('.opt-scrubber-carrier')).toHaveCSS(
        'transition-duration',
        '0.16s',
      )
      await expect(dialog.locator('.opt-scrubber-bloom')).toHaveCSS('animation-duration', '0.18s')
      await settle(dialog)
      expect(await getMemory()).toContain('ultra')
      expect((await trigger.boundingBox())!.width).toBe(before.width)
      expect((await dialog.boundingBox())!.x).toBe(anchor.x)
      const dust = slider.locator('.opt-scrubber-fill > .opt-scrubber-dust')
      await expect(dust).toHaveCSS('overflow', 'hidden')
      await expect(dust).toHaveCSS('mask-image', /linear-gradient/)
      const flow = await dust.evaluate(async (el) => {
        const layers = el
          .getAnimations({ subtree: true })
          .filter((a) => a instanceof CSSAnimation && a.animationName === 'rs-left')
        const times = layers.map((a) => a.effect?.getComputedTiming().duration).sort()
        const moving = layers.every((a) => a.playState === 'running')
        layers.forEach((a) => {
          a.currentTime = 100
        })
        const offset = (pseudo: string) =>
          new DOMMatrixReadOnly(getComputedStyle(el, pseudo).transform).m41
        const a = [offset('::before'), offset('::after')]
        await new Promise((resolve) => setTimeout(resolve, 120))
        const b = [offset('::before'), offset('::after')]
        return { times, moving, a, b }
      })
      expect(flow.times).toEqual([1800, 3600])
      expect(flow.moving).toBe(true)
      expect(flow.b[0]!).toBeLessThan(flow.a[0]!)
      expect(flow.b[1]!).toBeLessThan(flow.a[1]!)
      expect(flow.a[0]! - flow.b[0]!).toBeGreaterThan(flow.a[1]! - flow.b[1]!)
      await capture(page, width + '-scrub-full')
      await slider.press('Home')
      await slider.press('ArrowRight')
      await slider.press('ArrowRight')
      await settle(dialog)
      await expect(scrub).toHaveAttribute('data-aura', 'false')
      await expect(slider.locator('.opt-scrubber-fill')).toHaveCSS('clip-path', /inset/)
      // The clean portion must be visually identical at two different energies and dust phases.
      const a = await slider.screenshot()
      await slider.press('ArrowRight')
      await settle(dialog)
      const b = await slider.screenshot()
      const diff = await page.evaluate(
        async ([first, second]) => {
          async function pixels(data: string) {
            const image = new Image()
            image.src = 'data:image/png;base64,' + data
            await image.decode()
            const canvas = document.createElement('canvas')
            canvas.width = image.width
            canvas.height = image.height
            const ctx = canvas.getContext('2d')!
            ctx.drawImage(image, 0, 0)
            return ctx.getImageData(0, 0, canvas.width, canvas.height)
          }
          const [a, b] = await Promise.all([pixels(first!), pixels(second!)])
          let changed = 0
          for (let y = 5; y < a.height - 5; y++)
            for (let x = Math.floor(a.width * 0.72); x < a.width - 10; x++) {
              const i = 4 * (x + y * a.width)
              if ([0, 1, 2].some((j) => Math.abs(a.data[i + j]! - b.data[i + j]!) > 3)) changed++
            }
          return changed
        },
        [a.toString('base64'), b.toString('base64')],
      )
      expect(diff).toBe(0)
      await capture(page, width + '-scrub-mid')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect(page.locator('html')).toHaveAttribute('data-motion', 'minimal')
      expect(await dust.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
      expect(await page.evaluate(() => Reflect.get(window, 'resizeIssues'))).toEqual([])
      expect(errors).toEqual([])
    })
  })
}
