// @vitest-environment jsdom
import { afterEach, it, expect, vi } from 'vitest'
import {
  rms,
  voiceGate,
  captureVoice,
  sentencePlayer,
  playSentenceAudio,
  browserSentence,
  type VoiceInput,
} from '../src/workbench/voiceSession'
afterEach(() => vi.useRealTimers())
it('detects RMS, uses hysteresis and commits only once after configured silence', () => {
  expect(rms(new Float32Array([0.5, -0.5]))).toBe(0.5)
  const tick = voiceGate(0.1, 600)
  expect(tick(0.01, 0)).toBeUndefined()
  expect(tick(0.11, 1)).toBe('start')
  expect(tick(0.08, 500)).toBeUndefined()
  expect(tick(0, 1099)).toBeUndefined()
  expect(tick(0, 1100)).toBe('commit')
  expect(tick(0, 1200)).toBeUndefined()
  expect(tick(0.12, 1300)).toBe('start')
})
const options = (): VoiceInput => ({
  auto: true,
  threshold: 0.02,
  silence: 400,
  level: vi.fn(),
  status: vi.fn(),
  onSpeech: vi.fn(),
  commit: vi.fn(),
  interim: vi.fn(),
  fail: vi.fn(),
})
it('releases a late microphone grant and surfaces unavailable devices without uploading', async () => {
  const stop = vi.fn()
  const request = vi
    .fn()
    .mockResolvedValueOnce({ getTracks: () => [{ stop }] })
    .mockRejectedValueOnce(new Error('denied'))
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: request } })
  const opts = options()
  captureVoice(opts).cancel()
  await Promise.resolve()
  expect(stop).toHaveBeenCalledOnce()
  captureVoice(opts)
  await vi.waitFor(() => expect(opts.fail).toHaveBeenCalledOnce())
  expect(opts.commit).not.toHaveBeenCalled()
})
it('submits a dual-track browser turn on silence, stays open for barge-in and releases tracks', async () => {
  vi.useFakeTimers()
  let power = 0.2
  const stop = vi.fn(),
    close = vi.fn(async () => {}),
    abort = vi.fn()
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) },
  })
  vi.stubGlobal(
    'AudioContext',
    class {
      close = close
      createMediaStreamSource() {
        return { connect: vi.fn() }
      }
      createAnalyser() {
        return { getFloatTimeDomainData: (a: Float32Array) => a.fill(power) }
      }
    },
  )
  let engine: Recognizer
  class Recognizer {
    abort = abort
    start() {
      engine = this
    }
    onend!: () => void
    onresult!: (e: unknown) => void
    stop() {
      this.onend()
    }
  }
  vi.stubGlobal('SpeechRecognition', Recognizer)
  const opts = options()
  const mic = captureVoice(opts)
  await vi.advanceTimersByTimeAsync(70)
  engine!.onresult({ results: [[{ transcript: 'hello' }]] })
  expect(opts.interim).toHaveBeenCalledWith('hello')
  power = 0
  await vi.advanceTimersByTimeAsync(600)
  expect(opts.commit).toHaveBeenCalledWith('hello')
  power = 0.12
  await vi.advanceTimersByTimeAsync(100)
  expect(opts.onSpeech).toHaveBeenCalledTimes(2)
  mic.cancel()
  expect(stop).toHaveBeenCalledOnce()
  expect(abort).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
})
it('queues complete sentences in order, flushes a tail and cancels pending playback', async () => {
  const logs: string[] = []
  let finish!: () => void
  const player = sentencePlayer(
    async (text, signal) => {
      logs.push(text)
      await new Promise<void>((resolve) => {
        finish = resolve
        signal.addEventListener('abort', () => resolve())
      })
    },
    vi.fn(),
    vi.fn(),
  )
  player.update('一句。二', false)
  player.update('一句。二句！三', false)
  expect(logs).toEqual(['一句。'])
  finish()
  await vi.waitFor(() => expect(logs).toEqual(['一句。', '二句！']))
  player.update('一句。二句！三', true)
  finish()
  await vi.waitFor(() => expect(logs.at(-1)).toBe('三'))
  player.update('一句。二句！三四。', true)
  player.cancel()
  finish()
  await Promise.resolve()
  expect(logs).toHaveLength(3)
})
it('immediately aborts the browser voice and the gateway audio player', async () => {
  const cancel = vi.fn(),
    pause = vi.fn(),
    revokeObjectURL = vi.fn()
  vi.stubGlobal('speechSynthesis', { cancel, speak: vi.fn() })
  vi.stubGlobal('SpeechSynthesisUtterance', class {})
  vi.stubGlobal(
    'Audio',
    class {
      play = vi.fn(async () => {})
      pause = pause
      removeAttribute = vi.fn()
    },
  )
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:local', revokeObjectURL })
  const controller = new AbortController()
  const utterance = browserSentence('a', controller.signal)
  const audio = playSentenceAudio(new Uint8Array([1]), controller.signal)
  controller.abort()
  expect(cancel).toHaveBeenCalledOnce()
  expect(pause).toHaveBeenCalledOnce()
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:local')
  await Promise.all([utterance, audio])
})
