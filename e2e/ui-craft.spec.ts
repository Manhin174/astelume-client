import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { navigate, settleMotion } from './navigation'
import { accessible, start } from './workspace'

test.use({ serviceWorkers: 'block', reducedMotion: 'no-preference' })
const root = (page: Page) => page.locator('html')
const motion = (page: Page) => page.getByRole('group', { name: '动效强度' })
const saved = (page: Page) =>
  page.evaluate(() => [
    localStorage.getItem('astelume.motion'),
    JSON.parse(localStorage.getItem('astelume.appearance.v2') ?? '{}').motion,
  ])

test('first paint applies the same saved palette and motion with all React modules withheld', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript(() => {
    localStorage.setItem(
      'astelume.appearance.v2',
      JSON.stringify({ theme: 'nebula', motion: 'fluid', accent: 'pine' }),
    )
    localStorage.setItem('astelume.motion', 'soft')
  })
  // Serve only the built document and its blocking, local appearance script.
  // CSP also prevents an inline fallback from silently making this pass.
  for (const [app, html] of [
    ['web-pwa', 'index'],
    ['tauri-app', 'index'],
    ['tauri-app', 'quick'],
  ] as const) {
    const base = 'apps/' + app + '/dist/'
    const body = await readFile(base + html + '.html', 'utf8')
    const script = body.match(/<script src="\/(assets\/appearance-init-[\w-]+\.js)"/)?.[1]
    expect(script).toBeTruthy()
    expect(body.indexOf(script!)).toBeLessThan(body.indexOf('type="module"'))
    await page.route('**/*', (route) => {
      const req = route.request()
      if (req.resourceType() === 'document')
        return route.fulfill({
          contentType: 'text/html',
          body,
          headers: { 'Content-Security-Policy': "script-src 'self'" },
        })
      if (new URL(req.url()).pathname === '/' + script)
        return route.fulfill({ path: base + script })
      return route.abort()
    })
    for (const reduced of [false, true]) {
      await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
      await page.goto('/first-paint/' + app + '/' + html + '.html')
      await expect(root(page)).toHaveAttribute('data-motion', reduced ? 'minimal' : 'soft')
      await expect(root(page)).toHaveAttribute('data-palette', 'nebula')
      await expect(root(page)).toHaveAttribute('data-theme', 'dark')
      await expect(root(page)).toHaveAttribute('data-accent', 'pine')
      await expect(page.locator('#root')).toBeEmpty()
      expect(await saved(page)).toEqual(['soft', 'fluid'])
    }
    await page.unrouteAll()
  }
  expect(errors).toEqual([])
})

test('three motion preferences move the measured indicator, sync across tabs and survive a system override', async ({
  page,
  context,
}) => {
  await page.goto('/#settings')
  const pill = motion(page)
  await expect(pill).toHaveAttribute('data-measured', 'true')
  const peer = await context.newPage()
  await peer.goto('/#settings')
  await expect(motion(peer)).toBeVisible()
  for (const [label, value] of [
    ['柔和', 'soft'],
    ['极简', 'minimal'],
    ['饱满', 'full'],
  ] as const) {
    await pill.getByRole('button', { name: label }).click()
    await expect(pill.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true')
    await expect(root(page)).toHaveAttribute('data-motion', value)
    await expect(root(peer)).toHaveAttribute('data-motion', value)
    await expect(motion(peer).getByRole('button', { name: label })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(await saved(page)).toEqual([value, value])
    const duration = await pill.evaluate(
      (el) => getComputedStyle(el, '::before').transitionDuration,
    )
    if (value === 'minimal') expect(duration).toBe('0s')
    else expect(duration).not.toBe('0s')
    await settleMotion(pill)
    const delta = await pill.evaluate((el) => {
      const b = el.querySelector<HTMLButtonElement>('button[aria-pressed=true]')!
      const computed = getComputedStyle(el, '::before')
      const matrix = new DOMMatrixReadOnly(computed.transform)
      return Math.max(
        Math.abs(matrix.e - b.offsetLeft),
        Math.abs(matrix.f - b.offsetTop),
        Math.abs(parseFloat(computed.width) - b.offsetWidth),
        Math.abs(parseFloat(computed.height) - b.offsetHeight),
      )
    })
    expect(delta).toBeLessThan(1)
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(root(page)).toHaveAttribute('data-motion', 'minimal')
  await expect(page.getByText(/系统已开启减少动态效果/)).toBeVisible()
  await expect(pill.getByRole('button', { name: '饱满' })).toHaveAttribute('aria-pressed', 'true')
  expect(await saved(page)).toEqual(['full', 'full'])
  // A different site only writes the public raw key.
  await peer.evaluate(() => localStorage.setItem('astelume.motion', 'soft'))
  await expect(pill.getByRole('button', { name: '柔和' })).toHaveAttribute('aria-pressed', 'true')
  expect(await saved(page)).toEqual(['soft', 'soft'])
  await page.reload()
  await expect(root(page)).toHaveAttribute('data-motion', 'minimal')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(root(page)).toHaveAttribute('data-motion', 'soft')
  await expect(root(peer)).toHaveAttribute('data-motion', 'soft')
  await peer.close()
})

test('one model scrubber follows keyboard focus, cancels cleanly and applies only with a chosen group', async ({
  page,
}) => {
  await start(page)
  const model = page.locator('.composer .model-capsule')
  const studio = page.locator('.model-studio')
  const search = studio.getByRole('searchbox')
  const groups = studio.locator('.group-options > button')
  const rail = studio.getByRole('slider', { name: '模型推理等级' })
  const memory = () => page.evaluate(() => localStorage.getItem('astelume.reasoning.memory.v1'))
  const before = await memory()
  await model.click()
  await expect(search).toBeFocused()
  for (const key of ['ArrowDown', 'ArrowUp', 'ArrowDown']) {
    await search.press(key)
    await expect(studio.locator('.opt-scrubber')).toHaveCount(1)
  }
  await expect(studio.locator('.studio-row.selected .studio-model-id')).toHaveText('gpt-5.2')
  await expect(studio.locator('.studio-row.selected .studio-brand svg')).toBeVisible()
  await expect(studio.locator('.studio-row.selected .model-quote')).toHaveText(/¥.+×/)
  await expect(rail).toHaveAttribute('aria-valuemax', '5')
  await rail.press('End')
  await expect(rail).toHaveAttribute('aria-valuetext', '极高 Extra High')
  await expect(studio.getByRole('status')).toContainText('选择分组以应用推理等级')
  await rail.press('Escape')
  await expect(studio).toHaveCount(0)
  expect(await memory()).toBe(before)
  await expect(model).toHaveText('claude-sonnet-4-5')
  await model.click()
  await search.fill('gpt-5.2')
  await expect(rail).toHaveAttribute('data-value', 'default')
  await rail.press('End')
  await search.press('Alt+ArrowRight')
  await expect(groups.first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(groups.nth(1)).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(search).toBeFocused()
  await search.press('Alt+ArrowRight')
  await page.keyboard.press('End')
  await expect(groups.last()).toBeFocused()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  const plus = groups.filter({ hasText: 'plus' })
  await expect(plus).toBeFocused()
  await accessible(page, 'optical picker, keyboard group selection')
  await page.keyboard.press('Enter')
  await expect(studio).toHaveCount(0)
  await expect(model).toHaveText('gpt-5.2')
  await expect(page.locator('.composer .group-capsule')).toContainText('plus')
  await expect(page.locator('.composer .reasoning-capsule')).toHaveAttribute('data-value', 'xhigh')
  await expect.poll(memory).toContain('"gpt-5.2":"xhigh"')
})

test('marketplace and workshop spotlight tilt only at full motion and stay still on reduced motion', async ({
  page,
  context,
}) => {
  await start(page)
  const peer = await context.newPage()
  await peer.goto('/#settings')
  for (const [id, selector] of [
    ['models', '.model-card'],
    ['studio', '.studio-form'],
  ] as const) {
    await navigate(page, id)
    const card = page.locator(selector + '.opt-spotlight').first()
    await expect(card).toBeVisible()
    for (const [mode, x] of [
      ['full', 45],
      ['soft', 80],
      ['minimal', 105],
    ] as const) {
      await peer.evaluate((m) => localStorage.setItem('astelume.motion', m), mode)
      await expect(root(page)).toHaveAttribute('data-motion', mode)
      await settleMotion(page)
      await card.hover({ position: { x, y: 55 } })
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      )
      if (mode === 'minimal') await expect(card).not.toHaveAttribute('data-lit')
      else await expect(card).toHaveAttribute('data-lit', 'true')
      const vars = await card.evaluate((el) =>
        ['--opt-mx', '--opt-ry'].map((p) => (el as HTMLElement).style.getPropertyValue(p)),
      )
      expect(Boolean(vars[0])).toBe(mode !== 'minimal')
      expect(Boolean(vars[1])).toBe(mode === 'full')
      if (mode !== 'full') await expect(card).toHaveCSS('transform', 'none')
    }
    await peer.evaluate(() => localStorage.setItem('astelume.motion', 'full'))
    await expect(root(page)).toHaveAttribute('data-motion', 'full')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await card.hover({ position: { x: 120, y: 70 } })
    await expect(card).not.toHaveAttribute('data-lit')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  await peer.close()
})

test('a fine pointer in a narrow window tilts the light without shrinking 44px controls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await start(page)
  await navigate(page, 'models')
  const card = page.locator('.model-card.opt-spotlight').first()
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await card.hover({ position: { x: width === 390 ? 36 : 28, y: 34 } })
    await expect(card).toHaveAttribute('data-lit', 'true')
    await settleMotion(card)
    const geometry = await card.evaluate((el) => {
      const matrix = (pseudo?: string) =>
        new DOMMatrixReadOnly(getComputedStyle(el, pseudo).transform)
      return {
        flat: matrix().is2D,
        tilt: !matrix('::before').is2D,
        overflow: el.scrollWidth - el.clientWidth,
        sizes: Array.from(el.querySelectorAll('button, summary, input'), (button) => {
          const { width, height } = button.getBoundingClientRect()
          return Math.min(width, height)
        }).filter((size) => size > 0),
      }
    })
    expect(geometry.flat).toBe(true)
    expect(geometry.tilt).toBe(true)
    expect(geometry.overflow).toBe(0)
    expect(geometry.sizes.length).toBeGreaterThan(3)
    expect(Math.min(...geometry.sizes)).toBeGreaterThanOrEqual(44)
  }
})

test.describe('320px touch', () => {
  test.use({ viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true })
  test('slider values stay on one line inside the track at both endpoints and large type', async ({
    page,
  }) => {
    await page.goto('/#settings')
    const size = page.getByRole('slider', { name: '基础字号' })
    const value = size.locator('.opt-slider-value')
    await size.scrollIntoViewIfNeeded()
    for (const [key, expected] of [
      ['End', '20px'],
      ['ArrowLeft', '19.5px'],
      ['Home', '13px'],
    ] as const) {
      await size.press(key)
      await expect(value).toHaveText(expected)
      await expect(value).toHaveCSS('opacity', '1')
      await settleMotion(size)
      const fits = await size.evaluate((el) => {
        const track = el.getBoundingClientRect()
        const label = el.querySelector('.opt-slider-value')!
        const rect = label.getBoundingClientRect()
        return (
          rect.left >= track.left - 0.5 &&
          rect.right <= track.right + 0.5 &&
          rect.height < 24 &&
          label.scrollWidth <= label.clientWidth &&
          el.scrollWidth <= el.clientWidth
        )
      })
      expect(fits).toBe(true)
    }
  })

  test('fits the model picker, aurora rail, model cards and workshop without horizontal overflow', async ({
    page,
  }) => {
    await start(page)
    await page.locator('.composer .model-capsule').tap()
    const studio = page.locator('.model-studio')
    await studio.getByRole('button', { name: '查看分组 gpt-5.2' }).tap()
    const slider = studio.getByRole('slider')
    await expect(slider).toHaveCount(1)
    await slider.tap({ position: { x: 16, y: 20 } })
    await expect(slider).toHaveAttribute('data-value', 'off')
    await accessible(page, 'model, group and reasoning at 320px')
    expect(
      await studio.locator('.opt-scrubber').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBe(0)
    expect((await slider.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await studio.locator('.group-options > button').filter({ hasText: 'plus' }).tap()
    await expect(page.locator('.composer .reasoning-capsule')).toHaveAttribute('data-value', 'off')
    for (const id of ['models', 'studio']) {
      await navigate(page, id)
      await expect(page.locator('.opt-spotlight').first()).toBeVisible()
      await accessible(page, 'touch ' + id)
      const clipped = await page
        .locator('.opt-spotlight:visible')
        .evaluateAll((cards) =>
          cards
            .filter(
              (c) =>
                c.scrollWidth > c.clientWidth || c.getBoundingClientRect().right > innerWidth + 1,
            )
            .map((c) => c.className),
        )
      expect(clipped).toEqual([])
      await expect(page.locator('[data-lit]')).toHaveCount(0)
    }
  })
})

test('all optical themes and accents meet AA for surfaces, status text and both stardust gradients', async ({
  page,
}, info) => {
  await start(page)
  await page.locator('.composer .reasoning-capsule').click()
  const panel = page.getByRole('dialog', { name: '思考设置' })
  await expect(panel.getByRole('slider')).toBeVisible()
  await settleMotion(page)
  const results = await panel.evaluate((el) => {
    const html = document.documentElement
    html.dataset.motion = 'minimal'
    const rail = el.querySelector<HTMLElement>('.opt-scrubber')!
    const sample = document.createElement('span')
    sample.style.position = 'absolute'
    rail.append(sample)
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    function luminance(expression: string) {
      sample.style.color = expression
      ctx.fillStyle = getComputedStyle(sample).color
      ctx.fillRect(0, 0, 1, 1)
      const pixel = ctx.getImageData(0, 0, 1, 1).data
      return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
        const c = pixel[i]! / 255
        return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
      }, 0)
    }
    const swatch = (name: string) => luminance('var(--' + name + ')')
    const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    const results = []
    for (const palette of ['light', 'dark', 'daybreak', 'nebula', 'parchment', 'obsidian']) {
      html.dataset.palette = palette
      html.dataset.theme = ['dark', 'nebula', 'obsidian'].includes(palette) ? 'dark' : 'light'
      for (const accent of ['cobalt', 'pine', 'amber', 'slate']) {
        html.dataset.accent = accent
        const scores: Record<string, number> = {}
        for (const color of ['text', 'muted', 'action', 'success', 'warning', 'error']) {
          const foreground = swatch(color)
          scores[color] = Math.min(
            ...['bg', 'panel', 'inset'].map((bg) => ratio(foreground, swatch(bg))),
          )
        }
        for (const [fg, bg] of [
          ['opt-action-ink', 'action'],
          ['tint-ink', 'tint'],
          ['action', 'tint'],
          ['opt-measure-container-ink', 'opt-measure-container'],
          ['opt-hint-container-ink', 'opt-hint-container'],
          ['error', 'opt-error-container'],
        ] as const)
          scores[fg + '/' + bg] = ratio(swatch(fg), swatch(bg))
        const thumb = luminance(
          getComputedStyle(rail.querySelector('.opt-scrubber-thumb')!).backgroundColor,
        )
        let label = Infinity,
          knob = Infinity
        for (const nebula of ['false', 'true']) {
          rail.dataset.nebula = nebula
          for (let stop = 0; stop <= 6; stop++) {
            rail.style.setProperty('--rs-rest', String(stop / 6))
            const end = luminance('color-mix(in srgb, var(--rs-accent) 72%, var(--text))')
            for (const ink of [swatch('rs-accent'), end]) {
              label = Math.min(
                label,
                ratio(ink, swatch('panel')),
                ratio(ink, swatch('rs-panel-end')),
              )
            }
            knob = Math.min(knob, ratio(thumb, swatch('rs-start')))
          }
        }
        scores.label = label
        results.push({ palette, accent, scores, knob })
      }
    }
    sample.remove()
    return results
  })
  await info.attach('optical-contrast.json', {
    contentType: 'application/json',
    body: JSON.stringify(results),
  })
  expect(results).toHaveLength(24)
  const failures = results.flatMap(({ palette, accent, scores, knob }) =>
    Object.entries({ ...scores, knob })
      .filter(([key, value]) => value < (key === 'knob' ? 3 : 4.5))
      .map(([key, value]) => [palette, accent, key, value]),
  )
  expect(failures).toEqual([])
})

test('each optical palette keeps settings and measured controls accessible', async ({ page }) => {
  await page.goto('/#settings')
  for (const [theme, accent] of [
    ['daybreak', 'pine'],
    ['nebula', 'amber'],
    ['parchment', 'cobalt'],
    ['obsidian', 'slate'],
  ] as const) {
    await page.locator('.theme-list button[data-palette=' + theme + ']').click()
    await page.locator('.accent-list button[data-color=' + accent + ']').click()
    await expect(root(page)).toHaveAttribute('data-palette', theme)
    await expect(root(page)).toHaveAttribute('data-accent', accent)
    await accessible(page, theme + ' ' + accent)
  }
})

test('soft retains a single slowed dust layer, minimal disables both layers and snap movement', async ({
  page,
}) => {
  await start(page)
  const trigger = page.locator('.composer .reasoning-capsule')
  for (const [label, mode] of [
    ['柔和', 'soft'],
    ['极简', 'minimal'],
    ['饱满', 'full'],
  ] as const) {
    await navigate(page, 'settings')
    await motion(page).getByRole('button', { name: label }).click()
    await navigate(page, 'workbench')
    await trigger.click()
    const panel = page.locator('.reasoning-popover')
    await panel.getByRole('slider').press('End')
    const dust = panel.locator('.opt-scrubber-dust')
    const before = await dust.evaluate((el) => getComputedStyle(el, '::before').animationDuration)
    const after = await dust.evaluate((el) => getComputedStyle(el, '::after').animationName)
    expect(before).toBe(mode === 'minimal' ? '0s' : mode === 'soft' ? '6s' : '1.8s')
    expect(after.includes('rs-left')).toBe(mode === 'full')
    await expect(panel.locator('.opt-scrubber-carrier')).toHaveCSS(
      'transition-duration',
      mode === 'minimal' ? '0s' : '0.245s',
    )
    await page.keyboard.press('Escape')
  }
})

test('built desktop and Quick Ask share motion locally without invoking any transport', async ({
  page,
  context,
}) => {
  const quick = await context.newPage()
  const errors: string[] = []
  const origin = 'https://ui-desktop.test'
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (
      url.origin !== origin ||
      !/^\/(?:(?:index|quick)\.html|assets\/[\w.-]+)$/.test(url.pathname)
    ) {
      errors.push('Unexpected request ' + url.pathname)
      return route.abort()
    }
    return route.fulfill({ path: 'apps/tauri-app/dist' + url.pathname })
  })
  for (const view of [page, quick]) {
    view.on('pageerror', (e) => errors.push(e.message))
    await view.addInitScript(() => {
      const calls: string[] = []
      let id = 0
      Object.assign(window, {
        desktopCalls: calls,
        __TAURI_INTERNALS__: {
          transformCallback: () => ++id,
          unregisterCallback: () => {},
          async invoke(name: string, args: Record<string, unknown> = {}) {
            calls.push(name)
            if (name === 'astelume_quick_status') return { gateway: null }
            if (name === 'plugin:event|listen') return args.handler
            if (name === 'astelume_db_summaries') return { items: [], nextCursor: null }
            if (name === 'astelume_db_count') return 0
            if (name === 'astelume_db_list_conversations' || name === 'astelume_jobs_list')
              return []
            if (name === 'astelume_db_apply')
              return Number((args.change as { revision: number }).revision) + 1
            if (name === 'astelume_tray_settings')
              return { version: '0.6.0', resident: true, available: true }
            if (name === 'astelume_companion_settings')
              return { enabled: false, screenshot: 'Ctrl+Shift+A', selection: 'Ctrl+Shift+E' }
            return null
          },
        },
      })
    })
  }
  const calls = (view: Page) => view.evaluate(() => Reflect.get(window, 'desktopCalls') as string[])
  await page.goto(origin + '/index.html')
  await expect(page.getByRole('button', { name: '本地编码工作区' })).toBeVisible()
  await navigate(page, 'settings')
  await motion(page).getByRole('button', { name: '柔和' }).click()
  await quick.setViewportSize({ width: 360, height: 520 })
  await quick.goto(origin + '/quick.html')
  await expect(quick.getByRole('heading', { name: '快速提问' })).toBeVisible()
  await expect(root(quick)).toHaveAttribute('data-motion', 'soft')
  await expect.poll(() => calls(quick)).toContain('astelume_quick_status')
  await motion(page).getByRole('button', { name: '极简' }).click()
  await expect(root(quick)).toHaveAttribute('data-motion', 'minimal')
  await expect(quick.locator('.opt-scrubber-carrier')).toHaveCSS('transition-duration', '0s')
  expect(
    (await calls(page)).filter((c) =>
      /plugin:http|network_route|check_update|download_update|sync_token|sync_vault|workspace_|open_external/.test(
        c,
      ),
    ),
  ).toEqual([])
  expect([...new Set(await calls(quick))]).toEqual(['astelume_quick_status'])
  expect(errors).toEqual([])
  await quick.close()
})

test('glass ecosystem menu marks the current site and preserves external link policies', async ({
  page,
}) => {
  await start(page)
  const trigger = page.getByRole('button', { name: '生态切换' })
  await trigger.press('Enter')
  const nav = page.getByRole('navigation', { name: '生态切换' })
  await expect(nav).toHaveCSS('animation-name', 'opt-appear')
  const active = nav.locator('[aria-current=page]')
  await expect(active).toHaveText('AI 工作台')
  expect(await active.evaluate((el) => getComputedStyle(el, '::after').width)).toBe('7px')
  const links = nav.getByRole('link')
  await expect(links).toHaveCount(5)
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    await expect(link).toHaveAttribute('referrerpolicy', 'no-referrer')
  }
  await page.keyboard.press('Tab')
  await expect(links.first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await trigger.click()
  await expect(nav).toHaveCSS('animation-name', 'none')
})

test('optical controls preserve focus, pause toast progress and show native copy feedback', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => {} },
    })
  })
  await start(page)
  await page.getByText('流式响应与事件解析', { exact: true }).click()
  const thinking = page.locator('.execution-thought').first()
  await thinking.locator('summary').click()
  await expect(thinking.locator('p')).toHaveCSS('animation-name', 'opt-appear')
  const copy = page.locator('.code-copy').first()
  await copy.press('Enter')
  await expect(copy).toHaveAttribute('data-feedback', 'success')
  await expect(copy.locator('svg')).toHaveCSS('animation-name', 'code-check')
  await navigate(page, 'models')
  const card = page.locator('.model-card').first()
  const box = card.getByRole('checkbox', { name: '加入对比' })
  await box.press('Space')
  await expect(box).toBeChecked()
  await expect(box.locator('.opt-box svg')).toHaveCSS('opacity', '1')
  await page.evaluate(() => {
    // Both clipboard paths must fail for the manual fallback to be offered.
    Object.defineProperty(navigator, 'clipboard', { value: undefined })
    Object.defineProperty(document, 'execCommand', { value: () => false })
  })
  await card.getByRole('button', { name: '复制 ID' }).click()
  const toast = page.locator('.opt-toast').filter({ hasText: '剪贴板不可用' })
  const progress = toast.locator('.opt-toast-progress')
  await expect(progress).toHaveCSS('animation-name', 'opt-countdown')
  await toast.hover()
  await expect(progress).toHaveCSS('animation-play-state', 'paused')
  await toast.getByRole('button', { name: '关闭通知' }).press('Enter')
  await expect(toast).toHaveCount(0)
  await navigate(page, 'studio')
  const select = page.locator('.studio-form .opt-select:enabled').first()
  await select.press('Enter')
  const popup = page.locator('.opt-menu')
  await expect(popup).toHaveCSS('animation-name', 'opt-appear')
  await expect(popup).toHaveAttribute('data-side', /^(top|bottom)$/)
  await page.keyboard.press('Escape')
  await expect(select).toBeFocused()
  await expect(popup).toHaveCount(0)
  await navigate(page, 'settings')
  const toggle = page.getByRole('switch', { name: '减弱透明效果' })
  await toggle.press('Space')
  await expect(toggle).toBeChecked()
  await expect(root(page)).toHaveAttribute('data-reduced-transparency', 'true')
  await expect(page.getByRole('slider', { name: '玻璃模糊强度' })).toBeDisabled()
  await motion(page).getByRole('button', { name: '极简' }).click()
  await expect(toggle.locator('span')).toHaveCSS('transition-duration', '0s')
})
