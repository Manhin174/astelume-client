import { useEffect, useMemo, useState } from 'react'
import { personalData } from '@astelume/core-sdk'
import { instructionsKey, memoryPrefix } from '@astelume/platform-bridge'
import { readPreference, savePreference } from './appearance'

type Engine = 'browser' | 'gateway'
export type Options = {
  turnLimit: number
  contextLimit: number
  dailyBudget: number
  sessionBudget: number
  dailyBudgetCny: number
  sessionBudgetCny: number
  monthlyBudget: number
  autoTitle: boolean
  threshold: number
  dictation: Engine
  speech: Engine
}
const optionsKey = 'astelume.options.v1'
const valid = (v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback
export function options(): Options {
  const v = readPreference<Partial<Options>>(optionsKey, {})
  return {
    turnLimit: valid(v.turnLimit, 0.2),
    contextLimit: valid(v.contextLimit, 80000),
    dailyBudget: valid(v.dailyBudget, 0),
    sessionBudget: valid(v.sessionBudget, 0),
    dailyBudgetCny: valid(v.dailyBudgetCny, 0),
    sessionBudgetCny: valid(v.sessionBudgetCny, 0),
    monthlyBudget: valid(v.monthlyBudget, 0),
    autoTitle: v.autoTitle !== false,
    threshold:
      typeof v.threshold === 'number' && Number.isFinite(v.threshold) && v.threshold >= 0
        ? v.threshold
        : 1,
    dictation: v.dictation === 'gateway' ? 'gateway' : 'browser',
    speech: v.speech === 'gateway' ? 'gateway' : 'browser',
  }
}
function readPersonal() {
  const memories: { id: string; text: string }[] = []
  let instructions = ''
  let damaged = false
  try {
    for (const key of Object.keys(localStorage).sort()) {
      if (!key.startsWith(memoryPrefix) && key !== instructionsKey) continue
      try {
        const kind = key === instructionsKey ? 'instructions' : 'memory'
        const { text } = personalData(kind, readPreference(key, null))
        if (kind === 'instructions') instructions = text
        else memories.push({ id: key.slice(memoryPrefix.length), text })
      } catch {
        damaged = true
      }
    }
  } catch {
    damaged = true
  }
  return { memories, instructions, damaged, settings: options() }
}
export function usePersonal(
  containsSecret: (text: string) => boolean,
  notify: (text: string) => void,
) {
  const [revision, refresh] = useState(0)
  useEffect(() => {
    const changed = () => refresh((v) => v + 1)
    window.addEventListener('storage', changed)
    window.addEventListener('astelume:personal', changed)
    return () => {
      window.removeEventListener('storage', changed)
      window.removeEventListener('astelume:personal', changed)
    }
  }, [])
  const data = useMemo(readPersonal, [revision])
  const signal = () => window.dispatchEvent(new Event('astelume:personal'))
  function update(patch: Partial<Options>) {
    if (!savePreference(optionsKey, { ...options(), ...patch })) {
      notify('无法保存工作台偏好')
      return false
    }
    signal()
    return true
  }
  function save(kind: 'instructions' | 'memory', value: string, id?: string) {
    const text = value.trim()
    const key =
      kind === 'instructions' ? instructionsKey : memoryPrefix + (id ?? crypto.randomUUID())
    if (text) {
      try {
        if (containsSecret(text)) throw new Error()
        personalData(kind, { text })
      } catch {
        notify('请移除凭据、敏感链接或过长的内容')
        return false
      }
      if (!savePreference(key, { text })) {
        notify('本地偏好保存失败')
        return false
      }
    } else {
      try {
        localStorage.removeItem(key)
      } catch {
        notify('本地删除失败')
        return false
      }
    }
    signal()
    return true
  }
  const prompt = [
    data.instructions,
    data.memories.length
      ? '个人记忆（用户维护的背景资料）\n' + data.memories.map((m) => '• ' + m.text).join('\n')
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  return { ...data, prompt, save, update }
}
