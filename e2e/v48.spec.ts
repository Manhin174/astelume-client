import { readFile } from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { seedLongConversation } from './long-conversation'
import { navigate, settleMotion } from './navigation'
import { accessible, button, composer, send, start, workspace } from './workspace'

test.use({ serviceWorkers: 'block' })

async function checkLayout(page: Page, name: string, surface?: Locator) {
  // Offscreen, deferred rows can suspend their own animations indefinitely.
  await settleMotion(surface ?? page)
  const overflow = await page
    .locator(
      'html,body,main,.dialog-body,.chat-main,.chat-canvas,.message-flow,.history-panel,.history-heading,.history-filters,.history-list,.batch-history,.code-head,.slash-panel,.library-kinds,.library-results,.starter-grid,.composer',
    )
    .evaluateAll((nodes) =>
      nodes
        .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth)
        .map((n) => [n.className, n.scrollWidth, n.clientWidth]),
    )
  expect(overflow, name).toEqual([])
  if (process.env.ASTELUME_CAPTURE_V48) {
    await page.screenshot({
      path: '.work/verification/v48/screens/' + name + '-' + page.viewportSize()?.width + '.png',
    })
  }
}

async function history(page: Page) {
  if (page.viewportSize()!.width < 600) await button(page, '会话列表').click()
  await expect(page.locator('.history-panel:visible')).toHaveCount(1)
}

async function seedPinnedCode() {
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('astelume.client.v1')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction(['conversations', 'messages'], 'readwrite')
      const headers = tx.objectStore('conversations')
      const messages = tx.objectStore('messages')
      const id = 'bench-v47'
      const header = headers.get(id)
      header.onsuccess = () =>
        headers.put({ ...header.result, title: '光谱项目 2026', pinned: true })
      const row = messages.get([id, 'row-3'])
      row.onsuccess = () => {
        const content = [
          '**实验结论 002** 保留 <img src="raw-text"> 原文。',
          '',
          '~~~typescript',
          ...Array.from({ length: 42 }, (_, i) => 'const value' + i + ' = ' + i),
          'const deepNeedle = 1',
          '~~~',
        ].join('\n')
        messages.put({ ...row.result, payload: { ...row.result.payload, content } })
      }
      const prose = messages.get([id, 'row-5'])
      prose.onsuccess = () => {
        const content =
          '光学记录的背景与参数。\n\n'.repeat(54) + '**跨页**定位' + '\n\n背景段落。'.repeat(34)
        messages.put({ ...prose.result, payload: { ...prose.result.payload, content } })
      }
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onabort = () => {
        db.close()
        reject(tx.error)
      }
    }
  })
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test.describe('v0.4.5 ' + viewport.width, () => {
    test('four welcome scenarios keep existing text and focus in light and dark with lazy menus', async ({
      page,
    }) => {
      const chunks: string[] = []
      page.on('request', (r) => {
        if (/\/(?:SlashMenu|LibrarySearch)-.*\.js/.test(r.url())) chunks.push(r.url())
      })
      await page.setViewportSize(viewport)
      await start(page)
      const cards = page.getByRole('group', { name: '新对话场景' }).getByRole('button')
      await expect(cards).toHaveCount(4)
      for (let i = 0; i < 4; i++) await expect(cards.nth(i)).toBeInViewport({ ratio: 1 })
      await accessible(page, '欢迎场景')
      await checkLayout(page, 'welcome-light')
      await page.evaluate(() => localStorage.setItem('astelume.theme', 'dark'))
      await page.reload()
      await expect(cards).toHaveCount(4)
      await accessible(page, '深色欢迎场景')
      await checkLayout(page, 'welcome-dark')
      expect(chunks).toEqual([])
      const field = composer(page)
      await field.fill('保留这段原文')
      for (const [index, phrase] of [
        [0, '架构师'],
        [1, '前端原型'],
        [3, '复现路径'],
        [2, '独立分析'],
      ] as const) {
        await cards.nth(index).click()
        await expect(field).toBeFocused()
        const value = await field.inputValue()
        expect(value).toContain(phrase)
        expect(value.endsWith('\n\n保留这段原文')).toBeTruthy()
        expect(value.split('\n\n')).toHaveLength(2)
      }
      await checkLayout(page, 'starter-filled')
    })

    test('inline slash menu supports pinyin, pointer and keyboard selection and ignores paths, paste and IME confirmation', async ({
      page,
      context,
    }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await page.setViewportSize(viewport)
      await start(page)
      await page.evaluate(() =>
        localStorage.setItem(
          'astelume.knowledge.v1:custom',
          JSON.stringify({
            id: 'custom',
            name: '项目周报',
            type: 'prompt',
            text: '提炼 {{本周成果}} 与 {{风险}}',
          }),
        ),
      )
      const field = composer(page)
      const menu = page.getByRole('listbox', { name: '斜杠命令' })
      const selected = () =>
        field.evaluate((n: HTMLTextAreaElement) => n.value.slice(n.selectionStart, n.selectionEnd))
      await field.fill('前文  后文')
      await field.evaluate((n: HTMLTextAreaElement) => n.setSelectionRange(3, 3))
      await field.pressSequentially('/xmzb')
      await expect(menu.getByRole('option', { selected: true })).toContainText('项目周报')
      await field.press('Tab')
      await expect(field).toBeFocused()
      expect(await selected()).toBe('{{本周成果}}')
      await page.keyboard.insertText('A')
      await expect(field).toHaveValue('前文 提炼 A 与 {{风险}} 后文')
      await field.fill('/')
      await expect(menu).toBeVisible()
      for (const command of ['review', 'refactor', 'explain', 'translate', 'sql', 'summarize'])
        await expect(menu.getByText('/' + command, { exact: true })).toHaveCount(1)
      await field.press('ArrowUp')
      await expect(menu.getByRole('option').last()).toHaveAttribute('aria-selected', 'true')
      await field.press('ArrowDown')
      await expect(menu.getByRole('option').first()).toHaveAttribute('aria-selected', 'true')
      await checkLayout(page, 'slash')
      await field.press('Escape')
      await expect(menu).toBeHidden()
      await expect(field).toHaveValue('/')
      await field.fill('说明\n/review')
      await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
      await expect(menu).toBeVisible()
      await field.press('Enter')
      await expect(field).toHaveValue(/^说明\n请深度审阅/)
      expect(await selected()).toBe('{{代码}}')
      await field.fill('/fanyi')
      await menu.getByRole('option', { name: /技术中英互译/ }).click()
      await expect(field).toBeFocused()
      expect(await selected()).toBe('{{原文}}')
      await field.fill('/总结')
      await expect(menu.getByRole('option', { selected: true })).toContainText('/summarize')
      for (const path of [
        'https://site.test/review',
        '目录 /var/log/',
        'C:/review',
        '~~~ts\n/review',
      ]) {
        await field.fill(path)
        await expect(menu).toHaveCount(0)
      }
      await field.fill('')
      const code = 'const expr = /review'
      await page.evaluate((s) => navigator.clipboard.writeText(s), code)
      await field.press('Control+v')
      await expect(field).toHaveValue(code)
      await expect(menu).toHaveCount(0)
    })

    test('global search highlights safe snippets and navigates to a deferred, folded code line via keyboard or sidebar', async ({
      page,
    }) => {
      await page.setViewportSize(viewport)
      await start(page)
      await page.evaluate(seedLongConversation, 72)
      await page.evaluate(seedPinnedCode)
      await page.reload()
      await expect(page.locator('.message-flow [data-message-id]')).toHaveCount(24)
      await history(page)
      await button(page, '新建对话').click()
      await composer(page).fill('切换后保留的草稿')
      await page.keyboard.press('Control+Shift+f')
      const input = page.getByLabel('搜索消息正文')
      const result = page.locator('.library-results > button')
      const kind = (name: string) =>
        page.getByRole('group', { name: '全局搜索筛选' }).getByRole('button', { name, exact: true })
      await expect(input).toBeFocused()
      await input.fill('光谱项目')
      await expect(result).toHaveCount(1)
      await expect(result.locator('strong mark')).toHaveText('光谱项目')
      await expect(result.locator('time')).toHaveAttribute('datetime', /^2030-/)
      await input.fill('实验问题 001')
      await kind('仅助手回复').click()
      await expect(result).toHaveCount(0)
      await input.fill('raw-text')
      await expect(result.locator('span mark')).toHaveText('raw-text')
      await expect(result.locator('img')).toHaveCount(0)
      await kind('仅已置顶会话').click()
      await expect(result).toHaveCount(1)
      await kind('仅代码块').click()
      await expect(result).toHaveCount(0)
      await input.fill('deepneedle')
      await expect(result.locator('span mark')).toHaveText('deepNeedle')
      await accessible(page, '全库代码搜索')
      await checkLayout(page, 'search')
      await input.press('ArrowDown')
      await expect(result).toBeFocused()
      await page.keyboard.press('Enter')
      const target = page.locator('[data-message-id="row-3"]')
      await expect(target).toHaveAttribute('data-found', '')
      await expect(target.locator('.code-toggle')).toHaveAttribute('aria-expanded', 'true')
      await expect(
        target.locator('.syntax-line').filter({ hasText: 'deepNeedle' }),
      ).toBeInViewport()
      await expect(target).not.toHaveAttribute('data-found', '')
      await expect(
        target.locator('.syntax-line').filter({ hasText: 'deepNeedle' }),
      ).toBeInViewport()
      await checkLayout(page, 'located', target)
      await history(page)
      await button(page, '全局搜索').click()
      await kind('全部').click()
      await input.fill('实验问题 001')
      await result.click()
      await expect(page.locator('[data-message-id="row-0"] .user-text')).toBeInViewport()
      await expect(input).toBeHidden()
    })

    test('global shortcut from the model page reveals deep prose in minimal motion and clears feedback', async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.setViewportSize(viewport)
      await start(page)
      await page.evaluate(seedLongConversation, 72)
      await page.evaluate(seedPinnedCode)
      await page.reload()
      await expect(page.locator('.message-flow [data-message-id]')).toHaveCount(24)
      await navigate(page, 'models')
      await page.keyboard.press('Control+Shift+f')
      const input = page.getByLabel('搜索消息正文')
      await expect(input).toBeFocused()
      await input.fill('跨页')
      await expect(page.locator('.library-results span mark')).toHaveText('跨页')
      await input.press('Enter')
      await expect(page.locator('.app-shell')).toHaveAttribute('data-page', 'workbench')
      const target = page.locator('[data-message-id="row-5"]')
      await expect(target).toHaveAttribute('data-found', '')
      await expect(target.locator('strong').filter({ hasText: '跨页' })).toBeInViewport()
      await expect
        .poll(() => page.evaluate(() => CSS.highlights?.get('astelume-library')?.size))
        .toBe(1)
      await expect(target).not.toHaveAttribute('data-found', '')
      expect(await page.evaluate(() => CSS.highlights.has('astelume-library'))).toBeFalsy()
      await checkLayout(page, 'prose', target)
    })

    test('sidebar filters, inversion, combined Markdown, pin and unpin, counted delete confirmation and undo', async ({
      page,
    }) => {
      const { errors, external } = await workspace(page, (_, i) =>
        i === 0 ? '~~~js\nconst first=1\n~~~' : '回答编号 ' + i,
      )
      for (const title of ['第一段源码', '第二段归档', '第三段保留']) {
        if (title !== '第一段源码') await button(page, '新建对话').click()
        await send(page, title)
      }
      await page.setViewportSize(viewport)
      await history(page)
      const rows = page.locator('.history-panel:visible .history-item')
      const all = page.getByRole('checkbox', { name: '全选当前列表' })
      const batch = button(page, '批量管理')
      const keep = page.getByRole('checkbox', { name: '选择会话 第三段保留' })
      await button(page, '含代码').click()
      await expect(rows).toHaveCount(1)
      await expect(rows).toContainText('第一段源码')
      await button(page, '含代码').click()
      await expect(rows).toHaveCount(1)
      await button(page, '近期活跃').click()
      await expect(rows).toHaveCount(3)
      await button(page, '全部').click()
      await batch.click()
      await keep.click()
      await button(page, '反选').click()
      await expect(keep).toHaveAttribute('aria-checked', 'false')
      await expect(all).toHaveAttribute('aria-checked', 'mixed')
      await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(2)
      await accessible(page, '批量管理')
      await checkLayout(page, 'batch')
      await button(page, '批量置顶').click()
      await expect(batch).toBeVisible()
      await button(page, '已置顶').click()
      await expect(rows).toHaveCount(2)
      await batch.click()
      await all.click()
      const download = page.waitForEvent('download')
      await button(page, '批量导出 Markdown').click()
      const file = await download
      expect(file.suggestedFilename()).toMatch(/^astelume-conversations-\d{4}-\d\d-\d\d-2\.md$/)
      const archive = await readFile(await file.path(), 'utf8')
      expect(archive).toContain('第一段源码')
      expect(archive).toContain('const first=1')
      expect(archive).toContain('\n\n---\n\n')
      expect(archive).toContain('第二段归档')
      expect(archive).not.toContain('第三段保留')
      await batch.click()
      await all.click()
      await button(page, '取消置顶').click()
      await expect(rows).toHaveCount(0)
      await button(page, '全部').click()
      await batch.click()
      await keep.click()
      await button(page, '反选').click()
      await button(page, '批量删除').click()
      const confirm = page.getByRole('dialog', { name: '删除会话' })
      await expect(confirm).toContainText('2 条会话')
      await confirm.getByRole('button', { name: '取消' }).click()
      await expect(all).toHaveAttribute('aria-checked', 'mixed')
      await button(page, '批量删除').click()
      await button(page, '确认删除').click()
      await button(page, '撤销').click()
      await history(page)
      await expect(rows).toHaveCount(3)
      expect(errors).toEqual([])
      expect(external).toEqual([])
    })

    test('code toolbar counts lines, copies by keyboard and sends the chosen duplicate to canvas', async ({
      page,
      context,
    }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      const code = 'const label = 1\n\nconsole.log(label)'
      const block = '~~~ts\n' + code + '\n~~~'
      const { errors, external } = await workspace(page, () =>
        [block, block, '~~~html\n<section>独立预览</section>\n~~~'].join('\n\n'),
      )
      await page.setViewportSize(viewport)
      await send(page, '测试代码工具')
      const bars = page.getByRole('group', { name: 'TypeScript 代码工具' })
      await expect(bars).toHaveCount(2)
      const bar = bars.last()
      await expect(bar.locator('.code-lines')).toHaveText('3 行')
      await expect(bar.locator('.code-language')).toHaveText('TypeScript')
      const copy = bar.getByRole('button', { name: '复制代码' })
      await copy.press('Enter')
      await expect(bar.getByRole('button', { name: '已复制' })).toBeVisible()
      expect(
        (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n'),
      ).toBe(code)
      await expect(copy).toBeVisible()
      await expect(
        page
          .getByRole('group', { name: 'HTML 代码工具' })
          .getByRole('button', { name: '在右侧预览' }),
      ).toHaveCount(1)
      await accessible(page, '代码工具栏')
      await checkLayout(page, 'code')
      await bar.getByRole('button', { name: '发送至画布' }).press('Enter')
      const editor = page.getByLabel('编辑产物源码')
      await expect(editor).toHaveValue(code)
      await expect(page.locator('.artifact-content').locator('..')).toContainText('astelume-2.ts')
      await checkLayout(page, 'canvas')
      expect(errors).toEqual([])
      expect(external).toEqual([])
    })
  })
}

test('the first slash command accepts Enter during a cold import without submitting a message', async ({
  page,
}) => {
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(/\/assets\/SlashMenu-[\w-]+\.js$/, async (route) => {
    await waiting
    await route.continue()
  })
  await start(page)
  const field = composer(page)
  try {
    await field.fill('/sql')
    await expect(page.getByText('载入快捷指令…')).toBeVisible()
    await field.press('Enter')
    await expect(field).toHaveValue('/sql')
  } finally {
    release()
  }
  await expect(field).toHaveValue(/^请分析以下 SQL/)
  await page.keyboard.insertText('select 1')
  await expect(field).toHaveValue(/\n\nselect 1$/)
  await expect(page.locator('.message-flow [data-message-id]')).toHaveCount(0)
})

test('sidebar selection and global search reach older local pages outside the visible window', async ({
  page,
}) => {
  await start(page)
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('astelume.client.v1')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        const tx = db.transaction(['conversations', 'messages'], 'readwrite')
        const headers = tx.objectStore('conversations')
        const messages = tx.objectStore('messages')
        const req = headers.openCursor()
        req.onsuccess = () => {
          const header = req.result?.value
          if (!header || header.source !== 'demo') return tx.abort()
          for (let i = 0; i < 108; i++) {
            const id = 'v48-old-' + i
            const createdAt = new Date(Date.UTC(2021, 3, 3, 0, i)).toISOString()
            const title = '分页资料 ' + i + ' / 原始:标题?'
            headers.put({
              ...header,
              id,
              updatedAt: createdAt,
              title,
              revision: 1,
              pinned: false,
              starred: false,
              nextPosition: 1,
            })
            const payload = {
              role: 'user',
              content: i ? '普通记录 ' + i : '历史第一页末尾的唯一文本',
              id: 'old-row-' + i,
              source: 'demo',
              createdAt,
            }
            messages.put({ id: payload.id, conversationId: id, position: 0, payload })
          }
        }
        tx.oncomplete = () => {
          db.close()
          resolve()
        }
        tx.onabort = () => {
          db.close()
          reject(tx.error)
        }
      }
    })
  })
  await page.reload()
  await expect(button(page, '载入更多会话')).toBeVisible()
  await expect(page.locator('.history-item')).toHaveCount(30)
  await button(page, '批量管理').click()
  const options = page.getByRole('checkbox', { name: /^选择会话 分页资料/ })
  await expect(options).toHaveCount(108)
  await page.getByRole('checkbox', { name: '全选当前列表' }).click()
  await composer(page).pressSequentially('draft while managing history')
  await expect(composer(page)).toHaveValue('draft while managing history')
  await expect(
    page.locator('.history-item [aria-checked=true]').filter({ hasText: '分页资料' }),
  ).toHaveCount(108)
  await button(page, '反选').click()
  await expect(button(page, '批量删除')).toBeDisabled()
  await button(page, '退出批量').click()
  await button(page, '全局搜索').click()
  const search = page.getByLabel('搜索消息正文')
  await search.fill('分页资料')
  const list = page.locator('.library-results')
  await expect(list.locator('strong')).toHaveCount(50)
  await button(page, '显示更多结果').click()
  await expect(list.locator('strong')).toHaveCount(100)
  await search.fill('历史第一页末尾')
  await list.locator('button').click()
  await expect(page.locator('[data-message-id="old-row-0"] .user-text')).toBeInViewport()
  await checkLayout(page, 'paged')
  // Editing a draft should leave history selection intact. Real conversation
  // switches must still refresh the transcript and restore each draft.
  const draft = composer(page)
  await expect(draft).toHaveValue('')
  await draft.fill('第一页 /sql')
  await draft.press('Tab')
  await expect(draft).toHaveValue(/\{\{SQL\}\}$/)
  await expect(draft).toBeFocused()
  await page.keyboard.insertText('SELECT 42')
  await expect(draft).toHaveValue(/^第一页 请分析[\s\S]+SELECT 42$/)
  const retained = await draft.inputValue()
  for (const [query, row, text] of [
    ['普通记录 107', 'old-row-107', ''],
    ['历史第一页末尾', 'old-row-0', retained],
  ] as const) {
    await page.keyboard.press('Control+Shift+f')
    await search.fill(query)
    await list.locator('button').click()
    await expect(page.locator('[data-message-id="' + row + '"] .user-text')).toBeInViewport()
    await expect(draft).toHaveValue(text)
  }
})
