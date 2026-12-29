import { maxRecordingBytes } from '@astelume/core-sdk'

export function rms(samples: Float32Array) {
  let squares = 0
  for (const sample of samples) squares += sample * sample
  return samples.length ? Math.sqrt(squares / samples.length) : 0
}

/** Hysteresis avoids repeatedly opening the gate on noise near the threshold. */
export function voiceGate(threshold: number, silence: number) {
  let hot = false,
    last = 0
  return (level: number, ms: number) => {
    if (level >= threshold * (hot ? 0.65 : 1)) {
      last = ms
      if (!hot) {
        hot = true
        return 'start'
      }
    } else if (hot && ms - last >= silence) {
      hot = false
      return 'commit'
    }
  }
}

type Engine = {
  lang: string
  continuous: boolean
  interimResults: boolean
  start(): void
  stop(): void
  abort(): void
  onerror: (event: { error?: string }) => void
  onend: () => void
  onresult: (event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void
}
type RecognitionAPI = {
  SpeechRecognition?: new () => Engine
  webkitSpeechRecognition?: new () => Engine
}
export type VoiceInput = {
  auto: boolean
  threshold: number
  silence: number
  decode?: (clip: Blob, signal: AbortSignal) => Promise<string>
  level: (value: number) => void
  status: (phase: 'listening' | 'speaking' | 'decoding' | 'idle') => void
  onSpeech: () => void
  interim: (text: string) => void
  commit: (text: string) => void
  fail: (error: string) => void
}
export function captureVoice(options: VoiceInput) {
  const controller = new AbortController()
  const { signal } = controller
  const gate = voiceGate(options.threshold, options.silence)
  let stream: MediaStream | undefined, context: AudioContext | undefined, timer: number | undefined
  let recorder: MediaRecorder | undefined, recognition: Engine | undefined
  let segment = false,
    finishing = false,
    released = false,
    text = ''
  let deadline: number | undefined, sessionLimit: number | undefined
  const clearCapture = () => {
    clearTimeout(deadline)
    clearTimeout(sessionLimit)
    clearInterval(timer)
    try {
      recognition?.abort()
    } catch {
      /* Device disconnected. */
    }
    try {
      if (recorder?.state === 'recording') recorder.stop()
    } catch {
      /* Already stopped. */
    }
    stream?.getTracks().forEach((t) => t.stop())
    void context?.close().catch(() => undefined)
    options.level(0)
  }
  function cancel() {
    if (signal.aborted) return
    controller.abort()
    clearCapture()
    options.status('idle')
  }
  function fail(message = '麦克风不可用。请检查权限，或改用文字输入。') {
    if (signal.aborted) return
    cancel()
    options.fail(message)
  }
  function complete(value: string) {
    if (signal.aborted) return
    clearTimeout(deadline)
    const submitted = segment && value.trim()
    text = ''
    finishing = false
    segment = false
    options.interim('')
    if (submitted) options.commit(submitted)
    else if (!options.auto) options.fail('没有听清，请重新按住说话或改用文字。')
    if (signal.aborted) return
    if (!options.auto) return cancel()
    options.status('listening')
    if (!options.decode) listen()
  }
  function listen() {
    const api = window as RecognitionAPI
    const Recognition = api.SpeechRecognition ?? api.webkitSpeechRecognition
    if (!Recognition) return fail('浏览器不支持语音识别。可在设置中选择网关听写，或使用文字输入。')
    const engine = new Recognition()
    recognition = engine
    engine.continuous = true
    engine.interimResults = true
    engine.lang = document.documentElement.lang || 'zh-CN'
    engine.onresult = (e) => {
      if (signal.aborted || engine !== recognition) return
      text = Array.from(e.results, (r) => r[0].transcript)
        .join('')
        .trim()
      if (segment) options.interim(text)
    }
    engine.onerror = (e) => {
      if (e.error === 'no-speech' && options.auto) return
      if (engine === recognition) fail('听写中断。请检查麦克风或浏览器识别服务。')
    }
    engine.onend = () => {
      if (signal.aborted || engine !== recognition) return
      recognition = undefined
      if (finishing) complete(text)
      else if (segment) fail('浏览器提前停止听写，请重试。')
      else if (options.auto) {
        clearTimeout(deadline)
        deadline = window.setTimeout(() => {
          if (!signal.aborted) listen()
        }, 250)
      }
    }
    try {
      engine.start()
    } catch {
      fail('浏览器语音识别暂不可用。')
    }
  }
  function begin() {
    if (signal.aborted || finishing || segment) return
    segment = true
    options.onSpeech()
    options.status('speaking')
    clearTimeout(deadline)
    deadline = window.setTimeout(finish, 180000)
    if (!options.decode) {
      if (!recognition) listen()
      return
    }
    try {
      const chunks: Blob[] = []
      let size = 0
      const device = new MediaRecorder(stream!)
      recorder = device
      device.ondataavailable = ({ data }) => {
        if (signal.aborted) return
        size += data.size
        if (size > maxRecordingBytes) return fail('录音超过 20 MB，已停止。')
        if (data.size) chunks.push(data)
      }
      device.onerror = () => fail()
      device.onstop = async () => {
        if (signal.aborted) return
        if (!finishing || !size) return fail()
        recorder = undefined
        try {
          const clip = new Blob(chunks, {
            type: device.mimeType || chunks[0]?.type || 'audio/webm',
          })
          complete(await options.decode!(clip, signal))
        } catch {
          fail('网关转写失败，请检查密钥和语音权限。')
        }
      }
      device.start(500)
    } catch {
      fail('当前设备不支持录音，请使用浏览器听写或文字。')
    }
  }
  function finish() {
    released = true
    if (signal.aborted || !segment || finishing) return
    finishing = true
    options.status('decoding')
    clearTimeout(deadline)
    deadline = window.setTimeout(() => fail('转写超时，已停止录音。'), 30000)
    try {
      if (recorder) recorder.stop()
      else if (recognition) recognition.stop()
      else complete(text)
    } catch {
      fail()
    }
  }
  async function open() {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    })
    if (signal.aborted || (released && !options.auto)) {
      stream.getTracks().forEach((t) => t.stop())
      cancel()
      return
    }
    sessionLimit = window.setTimeout(() => fail('连续收音已满 30 分钟，麦克风已关闭。'), 1800000)
    for (const track of stream.getTracks()) track.onended = () => fail()
    try {
      context = new AudioContext()
      const analyser = context.createAnalyser()
      analyser.fftSize = 1024
      context.createMediaStreamSource(stream).connect(analyser)
      if (context.state === 'suspended') await context.resume()
      if (signal.aborted) return
      const buffer = new Float32Array(analyser.fftSize)
      timer = window.setInterval(() => {
        if (signal.aborted) return
        analyser.getFloatTimeDomainData(buffer)
        const power = rms(buffer)
        options.level(power)
        if (!options.auto || finishing) return
        const action = gate(power, performance.now())
        if (action === 'start') begin()
        if (action === 'commit') finish()
      }, 32)
    } catch {
      if (options.auto) return fail('当前设备不支持自动检测，请改用按住说话。')
    }
    if (signal.aborted) return
    if (!options.auto) {
      if (released) return cancel()
      begin()
    } else {
      options.status('listening')
      if (!options.decode) listen()
    }
  }
  void open().catch(() => fail())
  return { cancel, finish }
}

export type SpeakSentence = (value: string, signal: AbortSignal) => Promise<void>
/** One player per reply. The next sentence cannot start before the previous
 * one finishes. Aborting also invalidates audio that is still downloading. */
export function sentencePlayer(
  speak: SpeakSentence,
  busy: (value: boolean) => void,
  fail: () => void,
) {
  const controller = new AbortController()
  const { signal } = controller
  const queue: string[] = []
  let buffer = '',
    running = false,
    previous = ''
  function cancel() {
    if (signal.aborted) return
    controller.abort()
    queue.length = 0
    buffer = ''
    busy(false)
  }
  async function play() {
    if (running || !queue.length || signal.aborted) return
    running = true
    busy(true)
    try {
      while (queue.length && !signal.aborted) await speak(queue.shift()!, signal)
    } catch {
      if (!signal.aborted) {
        cancel()
        fail()
      }
    } finally {
      running = false
      if (!signal.aborted) busy(false)
    }
  }
  function update(text: string, final: boolean) {
    if (signal.aborted) return
    // A late redaction/revision must never cause a replay of earlier text.
    if (!text.startsWith(previous)) return cancel()
    buffer += text.slice(previous.length)
    previous = text
    while (buffer.length) {
      const match = /[。！？!?；\n]|\.(?=\s)/u.exec(buffer)
      const end =
        match && match.index < 200
          ? match.index + 1
          : buffer.length > 200
            ? 200
            : final
              ? buffer.length
              : 0
      if (!end) break
      const sentence = buffer.slice(0, end).trim()
      buffer = buffer.slice(end)
      if (sentence) queue.push(sentence)
    }
    void play()
  }
  return { cancel, update }
}

export const browserSentence: SpeakSentence = (text, signal) =>
  new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const speech = window.speechSynthesis
    const utterance = new SpeechSynthesisUtterance(text)
    const cancel = () => {
      speech.cancel()
      resolve()
    }
    signal.addEventListener('abort', cancel, { once: true })
    const done = (error = false) => {
      signal.removeEventListener('abort', cancel)
      if (error) reject(new Error('朗读失败'))
      else resolve()
    }
    utterance.onend = () => done()
    utterance.onerror = () => done(true)
    speech.speak(utterance)
  })
export function playSentenceAudio(bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const audio = new Audio()
    const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }))
    const cancel = () => done()
    function done(error = false) {
      signal.removeEventListener('abort', cancel)
      audio.onended = audio.onerror = null
      audio.pause()
      audio.removeAttribute('src')
      URL.revokeObjectURL(url)
      if (error) reject(new Error('无法播放音频'))
      else resolve()
    }
    signal.addEventListener('abort', cancel, { once: true })
    audio.onended = cancel
    audio.onerror = () => done(true)
    audio.src = url
    void audio.play().catch(() => done(true))
  })
}
