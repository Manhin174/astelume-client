import { expect, test, type Page } from '@playwright/test'
import { accessible, button, selectMode, send, start, workspace } from './workspace'
import { navigate } from './navigation'

test.use({ serviceWorkers: 'block' })
const capsule = (page: Page) => page.locator('.composer .reasoning-capsule')
const popup = (page: Page) => page.getByRole('dialog', { name: '思考设置' })
const scrubber = (page: Page) => popup(page).getByRole('slider', { name: '推理等级' })
async function capture(page: Page, name: string) {
  if (process.env.ASTELUME_CAPTURE_V44)
    await page.screenshot({
      path: '.work/verification/screenshots-v44/' + name + '.png',
      animations: 'disabled',
    })
}
async function pick(page: Page, id: string, group: string, star = false) {
  await page.locator('.composer .model-capsule').click()
  const studio = page.locator('.model-studio')
  await studio.getByRole('button', { name: '查看分组 ' + id }).click()
  if (star) await button(page, '收藏 ' + id).click()
  await studio.locator('.group-options > button').filter({ hasText: group }).click()
  await expect(page.locator('.composer .model-capsule')).toHaveText(id)
}
test('v4.4 pointer capture, snapping, wheel focus, keyboard, model memory, studio badges and favorites', async ({
  page,
}) => {
  await start(page)
  await pick(page, 'gpt-5.2', 'plus', true)
  await capsule(page).click()
  const slider = scrubber(page)
  await expect(slider).toBeFocused()
  await expect(slider).toHaveAttribute('aria-valuemax', '5')
  const box = (await slider.boundingBox())!
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + 12, y)
  await page.mouse.down()
  await expect(slider).toHaveAttribute('data-value', 'off')
  await page.mouse.move(box.x + box.width + 30, y - 25, { steps: 10 })
  await expect(slider).toHaveAttribute('data-value', 'xhigh')
  await page.mouse.up()
  await slider.click({ position: { x: box.width * 0.58, y: 10 } })
  await expect(slider).toHaveAttribute('data-value', 'medium')
  await page.mouse.wheel(0, -60)
  await expect(slider).toHaveAttribute('aria-valuetext', '高 High')
  await slider.press('ArrowLeft')
  await expect(slider).toHaveAttribute('data-value', 'medium')
  await slider.press('Home')
  await slider.press('ArrowRight')
  await expect(slider).toHaveAttribute('data-value', 'default')
  await slider.press('End')
  await slider.press('Escape')
  await expect(capsule(page)).toHaveText('思考极高')
  await pick(page, 'claude-sonnet-4-5', 'default', true)
  await capsule(page).click()
  await scrubber(page).press('Home')
  await scrubber(page).press('Escape')
  const favorites = page.getByRole('group', { name: '收藏模型快切' })
  await expect(favorites.getByRole('button')).toHaveCount(2)
  await expect(favorites.getByRole('button', { name: /gpt-5.2/ })).toContainText('极高plus')
  await favorites.getByRole('button', { name: /gpt-5.2/ }).click()
  await expect(capsule(page)).toHaveAttribute('data-value', 'xhigh')
  await expect(page.locator('.composer .group-capsule')).toContainText('plus')
  await page.locator('.composer .model-capsule').click()
  await expect(page.locator('.studio-row.selected .reasoning-badge')).toHaveText('极高')
  await expect(
    page
      .locator('.studio-row')
      .filter({ hasText: 'claude-sonnet-4-5' })
      .locator('.reasoning-badge'),
  ).toHaveText('关闭')
  await capture(page, 'studio-memory')
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(capsule(page)).toHaveAttribute('data-value', 'xhigh')
  await favorites.getByRole('button', { name: /claude-sonnet/ }).click()
  await expect(capsule(page)).toHaveAttribute('data-value', 'off')
  await capture(page, 'favorites')
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem('astelume.reasoning.memory.v1')!)),
  ).toEqual({
    'gpt-5.2': 'xhigh',
    'claude-sonnet-4-5': 'off',
  })
})

test('v4.4 gateway extension requires opt-in, checks extensions, reflows immediately, maps requests and keeps Persistent separate', async ({
  page,
}) => {
  const { calls, errors, external } = await workspace(page, () => 'fixture response')
  const slider = scrubber(page)
  await capsule(page).click()
  await expect(slider).toHaveAttribute('aria-valuemax', '0')
  const unlock = popup(page).getByRole('switch', { name: '解锁网关扩展' })
  await unlock.click()
  const options = popup(page).getByRole('checkbox')
  await expect(options).toHaveCount(9)
  await popup(page).getByRole('checkbox', { name: /Ultra/ }).click()
  await expect(slider).toHaveAttribute('aria-valuemax', '1')
  await slider.press('End')
  await expect(slider).toHaveAttribute('aria-valuetext', 'Ultra · 网关扩展')
  const word = popup(page).getByLabel('自定义网关扩展词')
  for (const value of [
    'persistent',
    'sk-fixture-refused',
    'fixture-inference',
    'extra high',
    'a'.repeat(33),
  ]) {
    await word.fill(value)
    await word.press('Enter')
    await expect(popup(page).getByRole('alert')).toBeVisible()
  }
  expect(calls).toHaveLength(0)
  await word.fill('none')
  await button(page, '添加扩展词').click()
  await expect(slider).toHaveAttribute('aria-valuemax', '2')
  await slider.press('End')
  await expect(slider).toHaveAttribute('data-value', 'none')
  await button(page, '移除扩展词 none').click()
  await expect(slider).toHaveAttribute('data-value', 'default')
  await slider.press('End')
  await slider.press('Escape')
  await send(page, '测试扩展')
  expect(calls[0]?.body).toMatchObject({ reasoning_effort: 'ultra' })
  await page.reload()
  await expect(capsule(page)).toHaveAttribute('data-value', 'ultra')
  await capsule(page).click()
  await expect(unlock).toBeChecked()
  await expect(options).toHaveCount(9)
  await unlock.click()
  await expect(slider).toHaveAttribute('data-value', 'default')
  await popup(page)
    .getByRole('button', { name: /Persistent/ })
    .click()
  await expect(page.getByRole('dialog', { name: '以异步持续思考提交' })).toBeVisible()
  expect(calls).toHaveLength(1)
  await page.keyboard.press('Escape')
  await send(page, '测试默认档')
  expect(calls[1]?.path).toBe('/v1/responses')
  expect(calls[1]?.body).not.toHaveProperty('reasoning')
  expect(JSON.stringify(calls)).not.toContain('persistent')
  expect(
    await page.evaluate(() =>
      Object.entries(localStorage)
        .filter(([key]) => key.startsWith('astelume.reasoning.'))
        .map(([, value]) => value)
        .join(''),
    ),
  ).not.toMatch(/fixture-inference|sk-fixture|persistent/)
  await capsule(page).click()
  await button(page, '查看用量与日志').click()
  await expect(page).toHaveURL(/#keys$/)
  await expect(page.locator('#usage-logs')).toBeFocused()
  expect({ errors, external }).toEqual({ errors: [], external: [] })
})

test('v4.4 inspector, manual budget, Arena, Judge and pipeline have independent in-place sliders', async ({
  page,
}) => {
  await start(page)
  await button(page, '会话参数').click()
  const inspector = page.locator('.inspector')
  await inspector.getByText('手动 Token 预算').click()
  await inspector.getByRole('switch', { name: '手动预算' }).click()
  await inspector.getByRole('spinbutton').fill('30721')
  await expect(inspector.getByRole('alert')).toContainText('30720')
  await inspector.getByRole('spinbutton').fill('8192')
  await expect(capsule(page)).toHaveAttribute('data-value', 'budget')
  await button(page, '关闭分屏').click()
  await selectMode(page, '多模型 Arena')
  const pane = page.locator('.collaboration')
  await expect(pane.getByRole('slider', { name: /推理等级/ })).toHaveCount(3)
  await pane.getByRole('slider', { name: /通道 2 推理等级/ }).press('End')
  await expect(pane.getByRole('slider', { name: /裁判推理等级/ })).toBeDisabled()
  await expect(capsule(page)).toHaveAttribute('data-value', 'budget')
  await capture(page, 'arena')
  await button(page, '关闭分屏').click()
  await selectMode(page, '多 Agent 流水线')
  const nodes = pane.getByRole('slider', { name: /步骤 .* 推理等级/ })
  await expect(nodes).toHaveCount(3)
  await nodes.nth(1).press('Home')
  await expect(nodes.nth(1)).toHaveAttribute('data-value', 'off')
  await capture(page, 'pipeline')
})

for (const [width, theme, accent, density] of [
  [1440, 'dark', 'cobalt', 'comfortable'],
  [1440, 'light', 'pine', 'compact'],
  [390, 'dark', 'amber', 'compact'],
  [390, 'light', 'slate', 'comfortable'],
] as const) {
  const mobile = width < 500
  const slug = [width, theme, accent, density].join('-')
  test.describe(slug, () => {
    test.use({
      viewport: { width, height: mobile ? 844 : 900 },
      hasTouch: mobile,
      reducedMotion: mobile ? 'reduce' : 'no-preference',
    })
    test('v4.4 scrubber stays in viewport with both palettes and expanded level picker', async ({
      page,
    }) => {
      test.setTimeout(60_000)
      await page.addInitScript(
        (prefs) => {
          if (!localStorage.getItem('astelume.appearance.v2'))
            localStorage.setItem('astelume.appearance.v2', JSON.stringify(prefs))
        },
        { theme, accent, density, reasoningNebula: false },
      )
      await start(page)
      await pick(page, 'gpt-5.2', 'plus', true)
      await capsule(page).click()
      const panel = popup(page)
      const slider = scrubber(page)
      await expect(slider).toHaveCSS('height', density === 'compact' ? '38px' : '44px')
      if (mobile) {
        const box = (await slider.boundingBox())!
        await page.touchscreen.tap(box.x + box.width - 10, box.y + box.height / 2)
        expect(
          await slider.evaluate(
            (el) =>
              getComputedStyle(el.querySelector('.opt-scrubber-dust')!, '::before').animationName,
          ),
        ).toBe('none')
      } else await slider.press('End')
      await expect(slider).toHaveAttribute('aria-valuetext', '极高 Extra High')
      const themeSwitch = panel.getByRole('switch', { name: '星云紫光' })
      const local = panel.locator('.opt-scrubber')
      for (const name of ['accent', 'nebula', 'ccs']) {
        if (name === 'nebula') await themeSwitch.click()
        if (name === 'ccs') await panel.getByRole('switch', { name: '解锁网关扩展' }).click()
        await expect(local).toHaveAttribute('data-nebula', String(name !== 'accent'))
        await expect(page.locator('html')).toHaveAttribute('data-accent', accent)
        await expect(panel).toBeInViewport({ ratio: 1 })
        await expect(panel.locator('.rs-usage')).toBeInViewport({ ratio: 1 })
        const size = await panel.evaluate((el) => el.scrollWidth - el.clientWidth)
        expect(size).toBeLessThanOrEqual(1)
        await capture(page, slug + '-' + name)
        await accessible(page, slug + ' ' + name)
      }
      await page.keyboard.press('Escape')
      await page.reload()
      await capsule(page).click()
      await expect(themeSwitch).toBeChecked()
      await page.keyboard.press('Escape')
      await navigate(page, 'settings')
      const settingsSwitch = page.getByRole('switch', { name: '星云紫光' })
      await expect(settingsSwitch).toBeChecked()
      await settingsSwitch.click()
      await navigate(page, 'workbench')
      await capsule(page).click()
      await expect(themeSwitch).not.toBeChecked()
      await page.mouse.click(3, 3)
      await expect(panel).toHaveCount(0)
    })
  })
}

test('v4.4 both scrubber palettes and each badge pass AA on all eight theme/accent combinations', async ({
  page,
}, info) => {
  await start(page)
  await capsule(page).click()
  await expect(scrubber(page)).toBeVisible()
  const checks = await popup(page).evaluate((panel) => {
    const html = document.documentElement
    const rail = panel.querySelector<HTMLElement>('.opt-scrubber')!
    const label = rail.querySelector('.opt-scrubber-heading strong')!
    const thumb = rail.querySelector('.opt-scrubber-thumb')!
    const sample = document.createElement('span')
    const badge = document.createElement('span')
    badge.className = 'reasoning-badge'
    rail.append(sample, badge)
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    function luminance(color: string) {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      const pixel = ctx.getImageData(0, 0, 1, 1).data
      return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
        const c = pixel[i]! / 255
        return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
      }, 0)
    }
    function ratio(fg: string, bg: string) {
      const a = luminance(fg),
        b = luminance(bg)
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    }
    function swatch(name: string) {
      sample.style.color = 'var(--' + name + ')'
      return getComputedStyle(sample).color
    }
    const results = []
    for (const theme of ['light', 'dark'])
      for (const accent of ['cobalt', 'pine', 'amber', 'slate']) {
        html.dataset.theme = theme
        html.dataset.accent = accent
        const action = getComputedStyle(html).getPropertyValue('--action')
        for (const nebula of ['false', 'true']) {
          rail.dataset.nebula = nebula
          const ink = getComputedStyle(label).color
          results.push({
            theme,
            accent,
            nebula,
            label: Math.min(ratio(ink, swatch('panel')), ratio(ink, swatch('rs-panel-end'))),
            thumb: ratio(getComputedStyle(thumb).backgroundColor, swatch('rs-start')),
            globalUnchanged:
              getComputedStyle(html).getPropertyValue('--action') === action &&
              !getComputedStyle(html).getPropertyValue('--rs-accent'),
            badges: [
              'off',
              'default',
              'minimal',
              'low',
              'medium',
              'high',
              'xhigh',
              'max',
              'ultra',
              'budget',
              'none',
            ].map((level) => {
              badge.dataset.level = level
              const style = getComputedStyle(badge)
              return { level, ratio: ratio(style.color, style.backgroundColor) }
            }),
          })
        }
      }
    return results
  })
  await info.attach('scrubber-contrast.json', {
    body: JSON.stringify(checks),
    contentType: 'application/json',
  })
  expect(checks).toHaveLength(16)
  expect(
    checks.filter(
      (c) =>
        !c.globalUnchanged || c.label < 4.5 || c.thumb < 3 || c.badges.some((b) => b.ratio < 4.5),
    ),
  ).toEqual([])
})

test.describe('v4.4 touch and narrow controls', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: 'reduce',
  })
  test('captured touch drag, cancellation and a maximum-length extension fit portrait and landscape', async ({
    page,
  }) => {
    await start(page)
    await pick(page, 'gpt-5.2', 'plus')
    await capsule(page).tap()
    const panel = popup(page)
    const slider = scrubber(page)
    await expect(slider).toBeVisible()
    const box = (await slider.boundingBox())!
    const session = await page.context().newCDPSession(page)
    const y = box.y + box.height / 2
    const touch = (type: 'touchStart' | 'touchMove', x: number, dy = 0) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x, y: y + dy, id: 1 }] })
    await touch('touchStart', box.x + 12)
    for (let step = 1; step <= 9; step++)
      await touch('touchMove', box.x + 12 + ((box.width - 20) * step) / 9, step * 7)
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(slider).toHaveAttribute('data-value', 'xhigh')
    await touch('touchStart', box.x + box.width - 7)
    await touch('touchMove', box.x + 13, -60)
    await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await session.detach()
    await expect(slider).toHaveAttribute('data-value', 'xhigh')
    await slider.tap({ position: { x: box.width * 0.58, y: 10 } })
    await expect(slider).toHaveAttribute('data-value', 'medium')
    await panel.getByRole('switch', { name: '解锁网关扩展' }).tap()
    const word = 'u'.repeat(32)
    await panel.getByLabel('自定义网关扩展词').fill(word)
    await panel.getByRole('button', { name: '添加扩展词' }).tap()
    await slider.press('End')
    await expect(slider).toHaveAttribute('data-value', word)
    for (const [width, height] of [
      [390, 844],
      [320, 540],
      [844, 390],
    ] as const) {
      await page.setViewportSize({ width, height })
      await expect(panel).toBeInViewport({ ratio: 1 })
      await expect
        .poll(() =>
          panel.evaluate((el) =>
            Math.max(
              ...Array.from(
                el.querySelectorAll(
                  '.reasoning-settings,.opt-scrubber-heading,.rs-checks,.rs-custom',
                ),
                (item) => item.scrollWidth - item.clientWidth,
              ),
            ),
          ),
        )
        .toBeLessThanOrEqual(1)
      const remove = panel.getByRole('button', { name: '移除扩展词 ' + word })
      await remove.scrollIntoViewIfNeeded()
      await expect(remove).toBeInViewport({ ratio: 1 })
    }
    await panel.getByRole('button', { name: '移除扩展词 ' + word }).tap()
    await expect(slider).toHaveAttribute('data-value', 'default')
  })
})
