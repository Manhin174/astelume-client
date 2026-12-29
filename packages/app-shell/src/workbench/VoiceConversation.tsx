import { useEffect, useRef, useState } from 'react'
import { AudioLines, Mic, Square, Volume2 } from 'lucide-react'
import { redactPrivate } from '@astelume/core-sdk'
import { ModalDrawer, OpticalButton, OpticalSlider, SegmentedPill } from '@astelume/ui-kit'
import { useShell } from '../context'
import type { Chat } from './useConversations'
import {
  browserSentence,
  captureVoice,
  playSentenceAudio,
  sentencePlayer,
  type VoiceInput,
} from './voiceSession'
import ReviewBar from './ReviewBar'
import './voice-conversation.css'

const phases = {
  idle: '麦克风已关闭',
  permission: '等待麦克风授权',
  listening: '正在聆听',
  speaking: '正在收音',
  decoding: '正在转写',
}
type Mode = 'ptt' | 'vad'

export default function VoiceConversation({ chat, close }: { chat: Chat; close: () => void }) {
  const { personal, gateway } = useShell()
  const latest = useRef(chat)
  latest.current = chat
  const [mode, change] = useState<Mode>('ptt')
  const [phase, setPhase] = useState<keyof typeof phases>('idle')
  const [power, level] = useState(0)
  const [silence, setSilence] = useState(900)
  const [threshold, setThreshold] = useState(0.035)
  const [partial, interim] = useState('')
  const [typed, type] = useState('')
  const [error, warn] = useState('')
  const [playing, busy] = useState(false)
  const [turns, setTurns] = useState<string[]>([])
  const input = useRef<ReturnType<typeof captureVoice>>(undefined)
  const player = useRef<ReturnType<typeof sentencePlayer>>(undefined)
  const reply = useRef('')
  const pending = useRef('')
  const holding = useRef(false)
  const remoteInput = personal.settings.dictation === 'gateway'
  const remoteSpeech = personal.settings.speech === 'gateway'
  const ready =
    chat.ready &&
    chat.mode === 'single' &&
    !chat.conflict &&
    !chat.switching &&
    (gateway.demo || gateway.hasKey)
  const auto = mode === 'vad'
  const disabled = !ready || !!chat.review || (chat.busy && !reply.current)
  const transcript = useRef<HTMLDivElement>(null)

  function interrupt() {
    const current = latest.current
    current.voice.stop()
    player.current?.cancel()
    player.current = undefined
    const own = current.active.current.get(current.current.id)
    if (own?.targets.includes(reply.current)) own.controller.abort()
    reply.current = ''
  }
  function stop() {
    holding.current = false
    pending.current = ''
    input.current?.cancel()
    input.current = undefined
    interim('')
    setPhase('idle')
  }
  function end() {
    stop()
    interrupt()
    if (latest.current.review?.canvas) latest.current.cancelReview()
  }
  useEffect(() => {
    chat.voice.stop()
    const hide = () => {
      if (document.hidden) end()
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      end()
    }
  }, [chat.current.id, gateway.client, gateway.account?.token?.id, remoteInput, remoteSpeech])
  function send(raw: string) {
    const current = latest.current
    const text = gateway.redact(raw).trim()
    if (
      !text ||
      !current.ready ||
      current.conflict ||
      current.switching ||
      current.mode !== 'single'
    )
      return
    if (current.review) {
      type(text)
      stop()
      return
    }
    if (current.active.current.has(current.current.id)) {
      pending.current = text
      return
    }
    const group = current.current.group
    const sent = current.send(
      text,
      [],
      current.current,
      [],
      'send',
      (id) => {
        reply.current = id
        setTurns((old) => [...old.slice(-19), id])
        type('')
        warn('')
        player.current = sentencePlayer(
          remoteSpeech && !gateway.demo
            ? async (value, signal) => {
                const audio = await gateway.client.speech(value, group, signal)
                if (!signal.aborted) await playSentenceAudio(audio, signal)
              }
            : browserSentence,
          busy,
          () => warn('语音播放不可用，可继续阅读实时字幕。'),
        )
      },
      false,
    )
    if (!sent) {
      type(text)
      stop()
    }
  }
  useEffect(() => {
    if (!chat.busy && pending.current) {
      const next = pending.current
      pending.current = ''
      send(next)
    }
    const m = chat.current.messages.find((m) => m.id === reply.current)
    if (!m) return
    if (m.state === 'error' || m.state === 'stopped') {
      player.current?.cancel()
      reply.current = ''
      return
    }
    player.current?.update(gateway.redact(redactPrivate(m.content)), m.state === 'complete')
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight
  }, [chat.current.messages, chat.busy])
  function start() {
    if (input.current || disabled) return
    interrupt()
    if (remoteInput && gateway.demo) {
      warn('网关听写需要实时密钥。可使用文字或在设置中切回浏览器听写。')
      return
    }
    warn('')
    setPhase('permission')
    const status: VoiceInput['status'] = (next) => {
      setPhase(next)
      if (next === 'idle') input.current = undefined
    }
    input.current = captureVoice({
      auto,
      silence,
      threshold,
      level,
      status,
      decode: remoteInput
        ? (blob, signal) => gateway.client.transcribe(blob, latest.current.current.group, signal)
        : undefined,
      onSpeech: interrupt,
      interim: (text) => interim(gateway.redact(text)),
      commit: send,
      fail: (message) => {
        warn(message)
        interim('')
        input.current = undefined
      },
    })
  }
  function release() {
    if (!holding.current) return
    holding.current = false
    input.current?.finish()
  }
  const live = phase !== 'idle'
  const active = playing || (!!reply.current && chat.busy)
  return (
    <ModalDrawer
      title="实时语音对话"
      onClose={() => {
        end()
        close()
      }}
    >
      <div className="voice-room">
        <SegmentedPill<Mode>
          label="收音方式"
          value={mode}
          onChange={(next) => {
            stop()
            change(next)
          }}
          options={[
            { value: 'ptt', label: '按住说话' },
            { value: 'vad', label: '免按键 VAD' },
          ]}
        />
        <div className="voice-meter" data-phase={phase}>
          <strong role="status">{playing ? '正在朗读 · 可打断' : phases[phase]}</strong>
          <div
            role="meter"
            aria-label="实时麦克风电平"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.min(100, Math.round(power * 100))}
          >
            {Array.from({ length: 28 }, (_, i) => (
              <i
                key={i}
                data-on={power > i / 100}
                style={{
                  height: 12 + ((i * 13) % 27),
                  transform: 'scaleY(' + (0.28 + 0.72 * Math.min(1, (power * 100) / (1 + i))) + ')',
                }}
              />
            ))}
          </div>
          <small>
            {chat.current.model} · {gateway.demo ? '本地演示回答' : '使用当前会话上下文'} ·
            不调用工具
          </small>
        </div>
        {auto && (
          <>
            <label>启动阈值 · RMS {threshold.toFixed(3)}</label>
            <OpticalSlider
              aria-label="启动阈值"
              value={threshold}
              min={0.01}
              max={0.15}
              step={0.005}
              disabled={live}
              onChange={setThreshold}
            />
            <label>静音后发送 · {silence} ms</label>
            <OpticalSlider
              aria-label="静音时长"
              value={silence}
              min={400}
              max={2500}
              step={100}
              disabled={live}
              onChange={setSilence}
            />
          </>
        )}
        <small>
          {remoteInput
            ? '语音片段会发往网关转写，可能计费。'
            : '浏览器听写可能使用系统在线语音服务。'}
          {remoteSpeech && !gateway.demo ? '每句朗读将调用网关并可能计费。' : '使用系统朗读。'}
          {auto ? '开始后自动发送每次停顿前的转写内容，直到关闭。' : '松开即发送转写内容。'}
          {!gateway.demo && '对话按当前模型计费。'}建议佩戴耳机。
        </small>
        {chat.mode !== 'single' && (
          <OpticalButton onClick={() => chat.setMode('single')}>切换为单模型语音对话</OpticalButton>
        )}
        {auto ? (
          <OpticalButton
            variant={live ? 'danger' : 'primary'}
            disabled={!live && disabled}
            onClick={live ? stop : start}
          >
            {live ? <Square size={18} /> : <AudioLines size={18} />}
            {live ? '关闭麦克风' : '开始免按键对话'}
          </OpticalButton>
        ) : (
          <button
            type="button"
            className="voice-hold"
            disabled={disabled || phase === 'decoding'}
            aria-pressed={live}
            onPointerDown={(e) => {
              if (e.button || holding.current) return
              e.currentTarget.setPointerCapture(e.pointerId)
              holding.current = true
              start()
            }}
            onPointerUp={release}
            onPointerCancel={stop}
            onLostPointerCapture={release}
            onKeyDown={(e) => {
              if (!e.repeat && (e.key === ' ' || e.key === 'Enter')) {
                e.preventDefault()
                holding.current = true
                start()
              }
            }}
            onKeyUp={(e) => {
              if (e.key === ' ' || e.key === 'Enter') {
                e.preventDefault()
                release()
              }
            }}
            onClick={(e) => {
              if (!e.detail) {
                if (input.current) input.current.finish()
                else start()
              }
            }}
            onContextMenu={(e) => e.preventDefault()}
          >
            <Mic size={19} />
            {live ? '松开发送' : '按住说话，松开发送'}
          </button>
        )}
        {active && (
          <OpticalButton
            onClick={() => {
              interrupt()
              if (auto && !live) start()
            }}
          >
            <Volume2 size={17} />
            打断回答
          </OpticalButton>
        )}
        {error && <p role="alert">{error}</p>}
        <div
          className="voice-tracks"
          ref={transcript}
          role="log"
          aria-label="双轨实时字幕"
          aria-live="off"
        >
          {turns.map((id) => {
            const index = chat.current.messages.findIndex((m) => m.id === id)
            const answer = chat.current.messages[index]
            return (
              answer && (
                <div key={id}>
                  <p>
                    <strong>我</strong>
                    {chat.current.messages[index - 1]?.content}
                  </p>
                  <p>
                    <strong>助手</strong>
                    {answer.content || (answer.state === 'stopped' ? '已打断' : '…')}
                  </p>
                </div>
              )
            )
          })}
          {partial && (
            <p>
              <strong>我 · 转写中</strong>
              {partial}
            </p>
          )}
        </div>
        {chat.review?.canvas && (
          <ReviewBar
            chat={chat}
            onDone={() => {}}
            compact={() => {
              chat.compact()
              close()
            }}
          />
        )}
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault()
            interrupt()
            send(typed)
          }}
        >
          <input
            className="input"
            value={typed}
            maxLength={8000}
            aria-label="语音对话文字输入"
            placeholder="也可直接输入文字"
            onChange={(e) => type(e.target.value)}
          />
          <OpticalButton type="submit" disabled={!typed.trim() || disabled}>
            发送文字
          </OpticalButton>
        </form>
      </div>
    </ModalDrawer>
  )
}
