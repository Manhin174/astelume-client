import { useEffect, useRef, useState } from 'react'
import { Copy, Download, Mic, Square, MessageSquare, Upload } from 'lucide-react'
import {
  ModalDrawer,
  OpticalButton,
  OpticalSelect,
  OpticalSlider,
  SegmentedPill,
} from '@astelume/ui-kit'
import { maxRecordingBytes, speechMimes, type SpeechFormat } from '@astelume/core-sdk'
import { useShell } from '../context'
import { recordAudio } from '../workbench/recorder'
import { MediaSelector, useMediaModel, type MediaChoice } from './MediaSelector'

const voices = [
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'fable',
  'nova',
  'onyx',
  'sage',
  'shimmer',
  'verse',
]
const inputTypes = new Map([
  ['mp3', 'audio/mpeg'],
  ['m4a', 'audio/mp4'],
  ['wav', 'audio/wav'],
  ['webm', 'audio/webm'],
  ['ogg', 'audio/ogg'],
])
type VoiceMode = 'tts' | 'stt'

function Player({ audio, format }: { audio: Blob; format?: SpeechFormat }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const next = URL.createObjectURL(audio)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [audio])
  return url ? (
    <div className="stack studio-player">
      <audio
        aria-label={format ? '合成语音试听' : '本地音频预览'}
        controls
        preload="metadata"
        src={url}
      />
      {format && (
        <a className="row link" href={url} download={'astelume-speech.' + format}>
          <Download size={16} />
          下载 {format.toUpperCase()}
        </a>
      )}
    </div>
  ) : null
}

export function VoiceStudio({ initial }: { initial?: MediaChoice & { kind: VoiceMode } }) {
  const { gateway, notify, copy, openDestination } = useShell()
  const [mode, setMode] = useState<VoiceMode>(initial?.kind ?? 'tts')
  const route = useMediaModel(mode)
  const { model, group, permitted, fallbacks } = route
  const synth = mode === 'tts'
  const [voice, setVoice] = useState(voices[0]!)
  const [speed, setSpeed] = useState(1)
  const [format, setFormat] = useState<SpeechFormat>('mp3')
  const [input, setInput] = useState('')
  const [clip, setClip] = useState<Blob>()
  const [recording, setRecording] = useState<'idle' | 'permission' | 'recording'>('idle')
  const microphone = useRef<ReturnType<typeof recordAudio> | undefined>(undefined)
  const [output, setOutput] = useState<{ audio: Blob; format: SpeechFormat }>()
  const [transcript, setTranscript] = useState('')
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | undefined>(undefined)
  const available = !gateway.loading && !gateway.demo && gateway.hasKey
  const endpoint = synth ? '/v1/audio/speech' : '/v1/audio/transcriptions'
  const ready =
    available &&
    permitted &&
    !busy &&
    recording === 'idle' &&
    !!(synth ? input.trim() : clip) &&
    !!model
  const warn = (value: string) => {
    setError(value)
    setReview(false)
  }
  useEffect(() => {
    if (initial) {
      setMode(initial.kind)
      route.choose(initial, initial.kind)
    }
  }, [initial])
  function reset() {
    pending.current?.abort()
    pending.current = undefined
    microphone.current?.cancel()
    microphone.current = undefined
  }
  useEffect(() => {
    setReview(false)
    setBusy(false)
    setError('')
    setRecording('idle')
    setTranscript('')
    setOutput(undefined)
    setInput('')
    setClip(undefined)
    return reset
  }, [gateway.client, gateway.account?.token?.id, gateway.demo])
  useEffect(() => {
    setReview(false)
  }, [model, group, permitted, gateway.catalog])
  function select(blob: Blob) {
    if (!blob.size || blob.size > maxRecordingBytes)
      return warn('请选择非空且不超过 20 MB 的音频。')
    setClip(blob)
    setTranscript('')
    setError('')
  }
  function pick(file?: File) {
    if (!file) return
    const mime = inputTypes.get(file.name.split('.').at(-1)?.toLowerCase() ?? '')
    if (
      !mime ||
      (file.type && !file.type.startsWith('audio/') && file.type !== 'application/octet-stream')
    )
      return warn('请选择 MP3、WAV、M4A、WebM 或 Ogg 音频。')
    if (gateway.containsSecret(file.name)) return warn('文件名含凭据，请清理后再试。')
    select(file.slice(0, file.size, mime))
  }
  function record() {
    if (microphone.current || busy) return
    setError('')
    setRecording('permission')
    const done = () => {
      microphone.current = undefined
      setRecording('idle')
    }
    microphone.current = recordAudio(
      () => setRecording('recording'),
      (blob) => {
        done()
        select(blob)
      },
      () => {
        done()
        warn('录音失败，请检查麦克风权限、录音时长与大小。')
      },
    )
  }
  async function submit() {
    if (!ready || pending.current) return
    if (gateway.containsSecret(JSON.stringify({ model, group, voice, input: synth ? input : '' })))
      return warn('请先移除文本或参数中的凭据。')
    if (!review) {
      setReview(true)
      return
    }
    setReview(false)
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      if (synth) {
        const bytes = await gateway.client.speech(input.trim(), group, controller.signal, {
          model,
          voice,
          speed,
          format,
          fallbacks,
        })
        if (!controller.signal.aborted)
          setOutput({ audio: new Blob([bytes], { type: speechMimes[format] }), format })
      } else if (clip) {
        const result = await gateway.client.transcribe(clip, group, controller.signal, {
          model,
          fallbacks,
        })
        if (!controller.signal.aborted) setTranscript(gateway.redact(result))
      }
    } catch (error) {
      if (!controller.signal.aborted)
        warn(
          (error instanceof Error ? gateway.redact(error.message) : '语音请求失败') +
            '。未自动重试，请先核对调用明细。',
        )
    } finally {
      if (pending.current === controller) {
        pending.current = undefined
        setBusy(false)
      }
    }
  }
  return (
    <>
      <OpticalButton
        variant="tint"
        disabled={busy || recording !== 'idle'}
        onClick={() => openDestination({ page: 'workbench', draft: '', voice: true })}
      >
        <Mic size={16} />
        实时语音对话 · 按住说话 / 免按键 VAD
      </OpticalButton>
      <SegmentedPill<VoiceMode>
        label="语音方式"
        value={mode}
        onChange={(value) => {
          setMode(value)
          setError('')
        }}
        options={[
          { value: 'tts', label: '语音合成 TTS', disabled: busy || recording !== 'idle' },
          { value: 'stt', label: '语音转写 STT', disabled: busy },
        ]}
      />
      <MediaSelector route={route} disabled={busy} />
      {synth ? (
        <>
          <div className="utility-pair">
            <div className="field">
              音色
              <OpticalSelect
                label="音色"
                value={voice}
                options={voices.map((value) => ({ value, label: value }))}
                disabled={busy}
                onChange={setVoice}
              />
            </div>
            <div className="field">
              输出格式
              <OpticalSelect<SpeechFormat>
                label="输出格式"
                value={format}
                disabled={busy}
                onChange={setFormat}
                options={[
                  { value: 'mp3', label: 'MP3' },
                  { value: 'wav', label: 'WAV' },
                  { value: 'opus', label: 'Opus' },
                ]}
              />
            </div>
          </div>
          <div className="field">
            <span>语速 · {speed}×</span>
            <OpticalSlider
              aria-label="语速"
              unit="×"
              min={0.25}
              max={4}
              step={0.05}
              value={speed}
              disabled={busy}
              onChange={setSpeed}
            />
          </div>
          <label className="field">
            合成文本
            <textarea
              className="input"
              rows={5}
              autoComplete="off"
              maxLength={4096}
              value={input}
              disabled={busy}
              onChange={(e) => setInput(e.target.value)}
              placeholder="输入要朗读的文字，最多 4096 字符"
            />
          </label>
        </>
      ) : (
        <>
          <div className="row wrap">
            <label className="file-choose">
              <Upload size={16} />
              选择音频
              <input
                type="file"
                aria-label="选择音频"
                disabled={recording !== 'idle' || busy}
                accept=".mp3,.wav,.m4a,.webm,.ogg"
                onChange={(e) => {
                  pick(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
            </label>
            {recording === 'idle' ? (
              <OpticalButton disabled={busy} onClick={record}>
                <Mic size={16} />
                开始录音
              </OpticalButton>
            ) : (
              <>
                {recording === 'recording' ? (
                  <OpticalButton onClick={() => microphone.current?.stop()}>
                    <Square size={16} />
                    完成录音
                  </OpticalButton>
                ) : (
                  <span role="status">等待麦克风授权</span>
                )}
                <OpticalButton
                  onClick={() => {
                    microphone.current?.cancel()
                    microphone.current = undefined
                    setRecording('idle')
                  }}
                >
                  取消录音
                </OpticalButton>
              </>
            )}
          </div>
          <small>
            MP3、WAV、M4A、WebM、Ogg，最多 20 MB。录音限 3
            分钟，确认前仅在本机试听。请确保音频中没有凭据或隐私内容。
          </small>
          {clip && (
            <>
              <Player audio={clip} />
              <OpticalButton
                disabled={busy}
                variant="ghost"
                onClick={() => {
                  setClip(undefined)
                  setTranscript('')
                }}
              >
                移除音频
              </OpticalButton>
            </>
          )}
        </>
      )}
      <small>POST {endpoint} · 可能计费，仅确认后发送一次。</small>
      {!available && (
        <OpticalButton
          variant="tint"
          onClick={() => openDestination({ page: 'settings', section: 'gateway' })}
        >
          前往网关设置并启用实时密钥
        </OpticalButton>
      )}
      {error && (
        <p role="alert" className="signal">
          {error}
        </p>
      )}
      {busy ? (
        <OpticalButton
          onClick={() => {
            reset()
            setBusy(false)
            notify('已停止等待，远端可能仍在计费')
          }}
        >
          停止等待语音结果
        </OpticalButton>
      ) : (
        <OpticalButton variant="primary" onClick={() => void submit()} disabled={!ready}>
          {synth ? '核对语音合成' : '核对语音转写'}
        </OpticalButton>
      )}
      {synth && output && (
        <>
          <h3>上次合成</h3>
          <Player {...output} />
        </>
      )}
      {!synth && transcript && (
        <>
          <label className="field">
            转写结果
            <textarea readOnly className="input" value={transcript} />
          </label>
          <div className="row wrap">
            <OpticalButton onClick={() => void copy(transcript, '已复制转写结果')}>
              <Copy size={16} />
              复制转写结果
            </OpticalButton>
            <OpticalButton
              variant="tint"
              onClick={() => openDestination({ page: 'workbench', draft: transcript })}
            >
              <MessageSquare size={16} />
              发送到对话工作台
            </OpticalButton>
          </div>
          <small>仅追加到当前草稿，发送前可以继续编辑。</small>
        </>
      )}
      {review && (
        <ModalDrawer
          title={synth ? '确认语音合成' : '确认语音转写'}
          mode="modal"
          onClose={() => setReview(false)}
        >
          <div className="stack">
            <p className="signal">确认后将向网关提交一次请求，可能产生费用。请检查内容和分组。</p>
            <code className="async-prompt">
              {gateway.client.baseUrl}
              {endpoint}
            </code>
            <p>
              {model} · {group === 'auto' ? '自动优选' : group}
            </p>
            {synth ? (
              <>
                <p>
                  {voice} · {speed}× · {format}
                </p>
                <pre className="async-prompt">{input}</pre>
              </>
            ) : (
              <p>
                音频 · {clip?.type} · {Math.ceil((clip?.size ?? 0) / 1024)} KB
              </p>
            )}
            <OpticalButton disabled={!ready} variant="primary" onClick={() => void submit()}>
              确认提交可能计费的语音请求
            </OpticalButton>
          </div>
        </ModalDrawer>
      )}
    </>
  )
}
