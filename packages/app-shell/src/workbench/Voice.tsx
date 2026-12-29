import { useCallback, useEffect, useRef, useState } from 'react'
import { recordAudio } from './recorder'
import { Mic, Square, X } from 'lucide-react'
import { useShell } from '../context'
import { redactCredentials, type ChatMessage } from '@astelume/core-sdk'

type Recognition = {
  lang: string
  interimResults: boolean
  continuous: boolean
  start(): void
  stop(): void
  abort(): void
  onresult: (event: {
    results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>
    resultIndex: number
  }) => void
  onerror: () => void
  onend: () => void
}
type SpeechWindow = {
  SpeechRecognition?: new () => Recognition
  webkitSpeechRecognition?: new () => Recognition
}
type Recording = { stop: () => void; cancel: () => void }
export function Dictation({
  active,
  group,
  append,
  onBusy,
}: {
  active: boolean
  group?: string
  append: (text: string) => void
  onBusy: (v: boolean) => void
}) {
  const { gateway, personal, notify } = useShell()
  const [state, setState] = useState<'idle' | 'permission' | 'recording' | 'decoding'>('idle')
  const task = useRef<Recording | null>(null)
  const insert = useRef(append)
  insert.current = append
  const engine = personal.settings.dictation
  const remote = engine === 'gateway'
  const cancel = useCallback(() => {
    const current = task.current
    task.current = null
    current?.cancel()
    setState('idle')
    onBusy(false)
  }, [onBusy])
  useEffect(
    () => cancel,
    [active, engine, gateway.client, gateway.demo, gateway.account?.token?.id, group, cancel],
  )
  async function start() {
    if (!active || task.current) return
    if (remote && (gateway.demo || !gateway.hasKey))
      return notify('网关听写需要实时推理密钥，或在设置中切回浏览器。')
    const control: Recording = { stop: () => {}, cancel: () => {} }
    const current = () => task.current === control
    task.current = control
    setState('permission')
    onBusy(true)
    function failure() {
      if (!current()) return
      cancel()
      notify(
        remote
          ? '录音或转写失败，请检查麦克风、网关及 Whisper 权限。'
          : '浏览器听写不可用，请检查麦克风权限，或在设置中选择网关听写。',
      )
    }
    try {
      if (!remote) {
        const api = window as SpeechWindow
        const Engine = api.SpeechRecognition ?? api.webkitSpeechRecognition
        if (!Engine) return failure()
        const recognition = new Engine()
        recognition.lang = document.documentElement.lang || navigator.language || 'zh-CN'
        recognition.interimResults = false
        recognition.continuous = false
        recognition.onresult = (event) => {
          if (!current()) return
          const text = Array.from(event.results)
            .slice(event.resultIndex)
            .filter((row) => row.isFinal)
            .map((row) => row[0].transcript)
            .join('')
          if (text) insert.current(redactCredentials(gateway.redact(text)))
        }
        recognition.onerror = failure
        recognition.onend = () => {
          if (current()) {
            task.current = null
            setState('idle')
            onBusy(false)
          }
        }
        control.stop = () => recognition.stop()
        control.cancel = () => recognition.abort()
        setState('recording')
        recognition.start()
        return
      }
      const controller = new AbortController()
      const recording = recordAudio(
        () => {
          if (current()) setState('recording')
        },
        async (blob) => {
          if (!current()) return
          try {
            const result = await gateway.client.transcribe(blob, group, controller.signal)
            if (!current()) return
            insert.current(gateway.redact(result))
            cancel()
          } catch {
            failure()
          }
        },
        failure,
      )
      control.cancel = () => {
        controller.abort()
        recording.cancel()
      }
      control.stop = () => {
        setState('decoding')
        recording.stop()
      }
    } catch {
      failure()
    }
  }
  const label =
    state === 'idle'
      ? remote
        ? '网关语音听写'
        : '语音听写'
      : state === 'permission'
        ? '等待麦克风授权'
        : state === 'decoding'
          ? '正在转写'
          : remote
            ? '停止并转写'
            : '停止听写'
  return (
    <>
      <button
        className="feature-pill"
        type="button"
        disabled={!active || state === 'permission' || state === 'decoding'}
        aria-label={label}
        data-tooltip={remote ? 'Whisper · 停止后上传录音到推理网关，可能计费' : label}
        aria-pressed={state !== 'idle'}
        onClick={() => {
          try {
            if (task.current) task.current.stop()
            else void start()
          } catch {
            cancel()
            notify('录音已中断，请重试。')
          }
        }}
      >
        {state === 'idle' ? <Mic size={15} /> : <Square size={14} fill="currentColor" />}
      </button>
      {state !== 'idle' && (
        <div className="dictation-live" role="status">
          <i className="work-dot pulsing" />
          {state === 'recording' ? '录音中 · ' + label : label}
          <button type="button" aria-label="取消听写" onClick={cancel}>
            <X size={16} />
          </button>
        </div>
      )}
    </>
  )
}

export function useReadAloud(active: boolean, thread: string) {
  const { personal, gateway, notify } = useShell()
  const [playing, setPlaying] = useState<string>()
  const current = useRef<AbortController | null>(null)
  const stop = useCallback(() => {
    current.current?.abort()
    current.current = null
    setPlaying(undefined)
  }, [])
  const engine = personal.settings.speech
  useEffect(
    () => stop,
    [active, thread, engine, gateway.client, gateway.demo, gateway.account?.token?.id, stop],
  )
  async function speak(message: ChatMessage) {
    stop()
    if (playing === message.id || !active) return
    const text = redactCredentials(gateway.redact(message.content)).trim()
    if (!text) return
    const control = new AbortController()
    const { signal } = control
    current.current = control
    setPlaying(message.id)
    function fail() {
      if (signal.aborted) return
      stop()
      notify(
        engine === 'browser'
          ? '浏览器朗读不可用，请检查系统语音或在设置中切换引擎。'
          : '网关朗读失败，请检查实时密钥、TTS 权限和音频播放设置。',
      )
    }
    try {
      if (engine === 'browser') {
        const synth = window.speechSynthesis
        if (!synth || !window.SpeechSynthesisUtterance) return fail()
        signal.addEventListener('abort', () => synth.cancel(), { once: true })
        const chunks = Array.from(text)
        let start = 0
        function next() {
          if (signal.aborted) return
          if (start >= chunks.length) return stop()
          const utterance = new SpeechSynthesisUtterance(chunks.slice(start, start + 220).join(''))
          start += 220
          utterance.onend = next
          utterance.onerror = fail
          synth.speak(utterance)
        }
        next()
        return
      }
      if (gateway.demo || !gateway.hasKey) return fail()
      if (Array.from(text).length > 4096) {
        stop()
        return notify('网关朗读最多 4096 字符，可在设置中切换为浏览器朗读。')
      }
      const bytes = await gateway.client.speech(text, message.route?.group, signal)
      if (signal.aborted) return
      const audio = new Audio()
      const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }))
      signal.addEventListener(
        'abort',
        () => {
          audio.pause()
          audio.removeAttribute('src')
          URL.revokeObjectURL(url)
        },
        { once: true },
      )
      audio.onended = () => {
        if (!signal.aborted) stop()
      }
      audio.onerror = fail
      audio.src = url
      await audio.play()
    } catch {
      fail()
    }
  }
  return { playing, speak, stop }
}
