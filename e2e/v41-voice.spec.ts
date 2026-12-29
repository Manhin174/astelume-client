import { readFile } from 'node:fs/promises'
import { choose } from './controls'
import { test, expect } from '@playwright/test'
import { accessible, button, composer, send, start, workspace } from './workspace'
import { navigate } from './navigation'

test.use({ serviceWorkers: 'block', trace: 'off' })

// Neither test is granted a microphone. The Web Speech, MediaRecorder and
// playback fixtures are installed before the application even starts.
function audioFixture() {
  const events: string[] = []
  Object.defineProperty(window, 'audioEvents', { value: events })
  class Recognition {
    onresult!: (value: unknown) => void
    onend!: () => void
    start() {
      events.push('recognize')
    }
    stop() {
      this.onresult({
        resultIndex: 0,
        results: [
          { 0: { transcript: '未确认' }, isFinal: false },
          { 0: { transcript: '浏览器听写内容' }, isFinal: true },
        ],
      })
      this.onend()
    }
    abort() {
      events.push('abort')
    }
  }
  class Recorder {
    mimeType = 'audio/webm;codecs=opus'
    state = 'inactive'
    ondataavailable!: (value: unknown) => void
    onstop!: () => void
    start() {
      this.state = 'recording'
      events.push('record')
    }
    stop() {
      this.state = 'inactive'
      this.ondataavailable({ data: new Blob(['fixture-audio'], { type: this.mimeType }) })
      queueMicrotask(() => this.onstop())
    }
  }
  class MockPlayer {
    src = ''
    async play() {
      if (this.src.startsWith('blob:')) events.push('play')
    }
    pause() {
      events.push('pause')
    }
    removeAttribute() {
      events.push('remove-source')
    }
  }
  const define = (obj: object, k: string, value: unknown) =>
    Object.defineProperty(obj, k, { value, configurable: true })
  define(window, 'SpeechRecognition', Recognition)
  define(window, 'webkitSpeechRecognition', undefined)
  define(
    window,
    'SpeechSynthesisUtterance',
    class {
      text: string
      constructor(text: string) {
        this.text = text
      }
    },
  )
  define(window, 'speechSynthesis', {
    speak: (u: { text: string }) => events.push('speak:' + u.text),
    cancel: () => events.push('stop'),
  })
  define(window, 'MediaRecorder', Recorder)
  define(window, 'Audio', MockPlayer)
  define(navigator, 'mediaDevices', {
    getUserMedia: async () => ({ getTracks: () => [{ stop: () => events.push('release') }] }),
  })
}

test('voice defaults to browser, records only on request, cancels tracks, transcribes via scoped multipart and stops read-aloud', async ({
  page,
}) => {
  await page.addInitScript(audioFixture)
  const { calls, external, errors } = await workspace(page, () => '浏览器朗读内容')
  const events = () => page.evaluate(() => Reflect.get(window, 'audioEvents') as string[])
  const audioCalls: string[] = []
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization,content-type,x-astelume-group',
    'Access-Control-Allow-Methods': 'POST,OPTIONS',
  }
  await page.route('https://workbench.test/v1/audio/*', async (route) => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const path = new URL(request.url()).pathname
    audioCalls.push(path)
    if (
      request.method() !== 'POST' ||
      request.headers()['authorization'] !== 'Bearer fixture-inference' ||
      (await request.allHeaders()).cookie
    )
      errors.push('voice credentials')
    if (path.endsWith('/transcriptions')) {
      const form = request.postDataBuffer()?.toString()
      if (
        !form?.includes('whisper-1') ||
        !form.includes('fixture-audio') ||
        !form.includes('recording.webm')
      )
        errors.push('voice multipart')
      return route.fulfill({ headers, json: { text: '网关听写内容' } })
    }
    expect(request.postDataJSON()).toEqual({
      model: 'tts-1',
      voice: 'alloy',
      response_format: 'mp3',
      input: '浏览器朗读内容',
    })
    return route.fulfill({ headers, contentType: 'audio/mpeg', body: Buffer.from('ID3fixture') })
  })
  expect(await events()).toEqual([])
  await composer(page).fill('原有文字')
  await button(page, '语音听写').click()
  await expect(page.getByText('录音中 · 停止听写')).toBeVisible()
  await expect(button(page, '发送消息')).toBeDisabled()
  await button(page, '停止听写').click()
  await expect(composer(page)).toHaveValue('原有文字 浏览器听写内容')
  expect(calls).toHaveLength(0)
  await send(page)
  await button(page, '朗读回答').click()
  await button(page, '停止朗读').click()
  expect(await events()).toEqual(['recognize', 'speak:浏览器朗读内容', 'stop'])
  expect(audioCalls).toHaveLength(0)
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '对话、语音与预算' }).click()
  await button(page, '网关 Whisper').click()
  await button(page, '网关 TTS').click()
  await navigate(page, 'workbench')
  await button(page, '网关语音听写').click()
  await expect(button(page, '停止并转写')).toHaveAttribute('aria-pressed', 'true')
  await accessible(page, '网关听写')
  await button(page, '取消听写').click()
  await expect(composer(page)).toHaveValue('')
  expect(audioCalls).toHaveLength(0)
  expect((await events()).slice(-2)).toEqual(['record', 'release'])
  await button(page, '网关语音听写').click()
  await button(page, '停止并转写').click()
  await expect(composer(page)).toHaveValue('网关听写内容')
  expect((await events()).filter((e) => e === 'release')).toHaveLength(2)
  await button(page, '朗读回答').click()
  await expect.poll(events).toContain('play')
  await button(page, '停止朗读').click()
  expect((await events()).slice(-2)).toEqual(['pause', 'remove-source'])
  expect(audioCalls).toEqual(['/v1/audio/transcriptions', '/v1/audio/speech'])
  await button(page, '网关语音听写').click()
  await expect(button(page, '停止并转写')).toBeVisible()
  await navigate(page, 'settings')
  expect((await events()).filter((e) => e === 'release')).toHaveLength(3)
  expect(audioCalls).toHaveLength(2)
  expect(calls).toHaveLength(1)
  expect(errors).toEqual([])
  expect(external).toEqual([])
})

test('voice failures never silently enable a paid engine or submit a transcript', async ({
  page,
}) => {
  await page.addInitScript(audioFixture)
  await start(page)
  await page.evaluate(() => {
    Object.defineProperty(window, 'SpeechRecognition', { value: undefined })
    Object.defineProperty(window, 'speechSynthesis', { value: undefined })
  })
  await button(page, '语音听写').click()
  await expect(page.locator('.opt-toasts')).toContainText('浏览器听写不可用')
  await send(page, '测试朗读')
  await button(page, '朗读回答').click()
  await expect(page.locator('.opt-toasts')).toContainText('浏览器朗读不可用')
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '对话、语音与预算' }).click()
  await button(page, '网关 Whisper').click()
  await navigate(page, 'workbench')
  await button(page, '网关语音听写').click()
  await expect(page.locator('.opt-toasts')).toContainText('需要实时推理密钥')
  await expect(composer(page)).toHaveValue('')
  expect(await page.evaluate(() => Reflect.get(window, 'audioEvents'))).toEqual([])
})

test('voice studio confirms exactly one POST, saves WAV and transfers text to an existing draft', async ({
  page,
}) => {
  await page.addInitScript(audioFixture)
  const { calls, external, errors } = await workspace(page, () => 'unexpected')
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST,OPTIONS',
    'Access-Control-Allow-Headers': 'authorization,content-type,x-astelume-group',
  }
  const requests: string[] = []
  const wav = Buffer.from(
    '524946462C00000057415645666D74201000000001000100401F0000401F00000100080064617461080000008080808080808080',
    'hex',
  )
  await page.route('https://workbench.test/v1/audio/*', async (r) => {
    const req = r.request()
    if (req.method() === 'OPTIONS') return r.fulfill({ headers, status: 204 })
    requests.push(new URL(req.url()).pathname)
    expect(req.method()).toBe('POST')
    expect(req.headers().authorization).toBe('Bearer fixture-inference')
    expect(req.headers()['x-astelume-group']).toBe('saving')
    if (req.url().endsWith('/speech')) {
      expect(req.postDataJSON()).toEqual({
        model: 'tts-custom',
        voice: 'nova',
        speed: 1.05,
        response_format: 'wav',
        input: '本地试听',
      })
      return r.fulfill({ headers, contentType: 'audio/wav', body: wav })
    }
    const form = req.postDataBuffer()?.toString()
    expect(form).toContain('whisper-1')
    if (requests.length === 2) {
      expect(form).toContain('recording.wav')
      expect(form).not.toContain('personal')
      return r.fulfill({ headers, status: 503, body: 'do not show backend diagnostics' })
    }
    expect(form).toContain('fixture-audio')
    return r.fulfill({ headers, json: { text: '整理本次会议' } })
  })
  await composer(page).fill('草稿保留')
  await navigate(page, 'studio')
  await button(page, '语音工坊').click()
  await page.getByLabel('模型 ID', { exact: true }).fill('tts-custom')
  await choose(page.getByLabel('请求分组'), 'saving')
  await choose(page.getByLabel('音色'), 'nova')
  await choose(page.getByLabel('输出格式'), 'wav')
  await page.getByRole('slider', { name: '语速' }).press('ArrowRight')
  await page.getByLabel('合成文本').fill('fixture-inference')
  await button(page, '核对语音合成').click()
  await expect(page.getByRole('alert')).toContainText('移除')
  await page.getByLabel('合成文本').fill('本地试听')
  await button(page, '核对语音合成').click()
  const confirm = button(page, '确认提交可能计费的语音请求')
  await expect(confirm).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(confirm).toHaveCount(0)
  expect(requests).toEqual([])
  await button(page, '核对语音合成').click()
  await confirm.evaluate((b: HTMLButtonElement) => {
    b.click()
    b.click()
  })
  await expect(page.getByLabel('合成语音试听')).toHaveAttribute('src', /^blob:/)
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: '下载 WAV' }).click()
  expect(await readFile(await (await download).path())).toEqual(wav)
  await button(page, '语音转写 STT').click()
  await choose(page.getByLabel('请求分组'), 'saving')
  await page
    .getByLabel('选择音频')
    .setInputFiles({ name: 'personal.wav', mimeType: 'audio/wav', buffer: wav })
  await button(page, '核对语音转写').click()
  expect(requests).toEqual(['/v1/audio/speech'])
  await confirm.click()
  await expect(page.getByRole('alert')).toContainText('503')
  await expect(page.getByText(/do not show backend/)).toHaveCount(0)
  await button(page, '开始录音').click()
  await button(page, '完成录音').click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByLabel('本地音频预览')).toHaveAttribute('src', /^blob:/)
  expect(requests).toHaveLength(2)
  await button(page, '核对语音转写').click()
  await confirm.click()
  await expect(page.getByRole('textbox', { name: '转写结果', exact: true })).toHaveValue(
    '整理本次会议',
  )
  await button(page, '发送到对话工作台').click()
  await expect(composer(page)).toHaveValue('草稿保留\n整理本次会议')
  expect(requests).toEqual([
    '/v1/audio/speech',
    '/v1/audio/transcriptions',
    '/v1/audio/transcriptions',
  ])
  expect({ calls, external, errors }).toEqual({ calls: [], external: [], errors: [] })
})

test('voice studio mobile never submits on capture, cancel or navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(audioFixture)
  const outgoing: string[] = []
  await page.route('https://**/*', (r) => {
    outgoing.push(r.request().url())
    return r.abort()
  })
  await start(page)
  await page.locator('.nav-studio').click()
  await button(page, '语音工坊').click()
  await accessible(page, 'mobile speech')
  await button(page, '语音转写 STT').click()
  await button(page, '开始录音').click()
  await button(page, '取消录音').click()
  await expect(page.locator('audio')).toHaveCount(0)
  await button(page, '开始录音').click()
  await expect(button(page, '完成录音')).toBeVisible()
  await page.locator('.nav-workbench').click()
  expect(await page.evaluate(() => Reflect.get(window, 'audioEvents'))).toEqual([
    'record',
    'release',
    'record',
    'release',
  ])
  expect(outgoing).toEqual([])
})
