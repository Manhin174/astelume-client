import { Channel, invoke } from '@tauri-apps/api/core'
import {
  SSEParser,
  type StreamEvent,
  type ChatProtocol,
  type ReasoningIntent,
} from '@astelume/core-sdk'

export interface QuickPrompt {
  id: string
  gateway: string | null
  question: string
  model: string
  protocol: ChatProtocol
  reasoning?: ReasoningIntent
}
export const quickBridge = {
  status: () => invoke<{ gateway: string | null }>('astelume_quick_status'),
  cancel: (id: string) => invoke<void>('astelume_quick_cancel', { id }),
  async stream(prompt: QuickPrompt, receive: (e: StreamEvent) => void) {
    const chunks = new Channel<number[]>()
    const parser = new SSEParser()
    chunks.onmessage = (bytes) => parser.feed(new Uint8Array(bytes)).forEach(receive)
    await invoke('astelume_quick_stream', { prompt, chunks })
    parser.finish().forEach(receive)
  },
  transfer: (prompt: QuickPrompt, answer: string, reasoning: string, stopped: boolean) =>
    invoke<void>('astelume_quick_transfer', { prompt, answer, reasoning, stopped }),
}
