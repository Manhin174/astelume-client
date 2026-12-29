import { expect, test, type Page } from '@playwright/test'
import { button, start, accessible } from './workspace'

test.use({ serviceWorkers: 'block' })
type AudioFixture = {
  level: number
  spoken: string[]
  cancelled: number
  stopped: number
  say: (input: string) => void
}
declare global {
  interface Window {
    audioFixture: AudioFixture
  }
}
async function voice(page: Page, denied = false) {
  await page.addInitScript((denied) => {
    const state: AudioFixture = { level: 0, spoken: [], cancelled: 0, stopped: 0, say: () => {} }
    window.audioFixture = state
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: async () => {
          if (denied) throw new DOMException('Permission denied')
          return { getTracks: () => [{ stop: () => state.stopped++ }] }
        },
      },
    })
    class Recognition {
      onend!: () => void
      onresult!: (event: unknown) => void
      start() {
        state.say = (transcript) =>
          this.onresult({ results: [{ 0: { transcript }, isFinal: true }] })
      }
      stop() {
        this.onend()
      }
      abort() {}
    }
    Object.defineProperty(window, 'SpeechRecognition', { value: Recognition })
    Object.defineProperty(window, 'AudioContext', {
      value: class {
        createAnalyser() {
          return { getFloatTimeDomainData: (data: Float32Array) => data.fill(state.level) }
        }
        createMediaStreamSource() {
          return { connect: () => {} }
        }
        async close() {}
      },
    })
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        speak: (u: { text: string }) => state.spoken.push(u.text),
        cancel: () => state.cancelled++,
        getVoices: () => [],
      },
    })
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      value: class {
        constructor(public text: string) {}
      },
    })
  }, denied)
  await start(page)
  await button(page, '实时语音对话').click()
  const room = page.getByRole('dialog', { name: '实时语音对话' })
  await expect(room).toBeVisible()
  return room
}
test('v0.6 · VAD commits at silence, a new utterance interrupts playback and appends dual live tracks', async ({
  page,
}) => {
  const room = await voice(page)
  await button(page, '免按键 VAD').click()
  await room.getByRole('slider', { name: '静音时长' }).press('Home')
  await button(page, '开始免按键对话').click()
  await expect(room.getByRole('status')).toHaveText('正在聆听')
  const tracks = room.getByRole('log', { name: '双轨实时字幕' })
  await page.evaluate(() => {
    window.audioFixture.level = 0.12
  })
  await expect(room.getByRole('status')).toHaveText('正在收音')
  await page.evaluate(() => {
    window.audioFixture.say('声音测试一')
    window.audioFixture.level = 0
  })
  await expect(tracks).toContainText('声音测试一')
  await expect(room.getByRole('status')).toContainText('正在朗读')
  await expect.poll(() => page.evaluate(() => window.audioFixture.spoken.length)).toBe(1)
  const cancels = await page.evaluate(() => window.audioFixture.cancelled)
  await page.evaluate(() => {
    window.audioFixture.level = 0.12
  })
  await expect(room.getByRole('status')).toHaveText('正在收音')
  expect(await page.evaluate(() => window.audioFixture.cancelled)).toBeGreaterThan(cancels)
  await page.evaluate(() => {
    window.audioFixture.say('声音测试二')
    window.audioFixture.level = 0
  })
  await expect(tracks.locator('div')).toHaveCount(2)
  await expect(room.getByRole('status')).toContainText('正在朗读')
  await button(page, '打断回答').click()
  await expect(room.getByRole('status')).toHaveText('正在聆听')
  await button(page, '关闭麦克风').click()
  await expect(room.getByRole('status')).toHaveText('麦克风已关闭')
  expect(await page.evaluate(() => window.audioFixture.stopped)).toBe(1)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('log', { name: '对话消息' })).toContainText('声音测试二')
})
test('v0.6 · push to talk holds until release, and stops the microphone', async ({ page }) => {
  const room = await voice(page)
  const hold = room.getByRole('button', { name: '按住说话，松开发送' })
  await hold.focus()
  await page.keyboard.down('Space')
  await expect(room.getByRole('status')).toHaveText('正在收音')
  await page.evaluate(() => window.audioFixture.say('按住说话样本'))
  await expect(room.getByRole('log')).toContainText('转写中')
  await page.keyboard.up('Space')
  await expect(room.getByRole('log')).toContainText('助手')
  await expect.poll(() => page.evaluate(() => window.audioFixture.stopped)).toBe(1)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('log', { name: '对话消息' })).toContainText('按住说话样本')
})
test('v0.6 · microphone permission denial keeps an accessible text path', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  const room = await voice(page, true)
  await button(page, '免按键 VAD').click()
  await button(page, '开始免按键对话').click()
  await expect(room.getByRole('alert')).toContainText('麦克风不可用')
  await accessible(page, '语音拒绝授权')
  await room.getByLabel('语音对话文字输入').fill('使用文字继续')
  await button(page, '发送文字').click()
  await expect(room.getByRole('log')).toContainText('使用文字继续')
})
