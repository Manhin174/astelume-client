import { useCallback, useEffect, useMemo, useState } from 'react'
import { redactSecrets, type PipelineTemplate, type Project } from '@astelume/core-sdk'
import { validPipeline } from '@astelume/platform-bridge'
import { useShell } from '../context'
import { readPreference, savePreference } from '../appearance'

function project(p: unknown): p is Project {
  const row = p as Project
  return (
    !!row &&
    typeof row.id === 'string' &&
    typeof row.name === 'string' &&
    typeof row.systemPrompt === 'string' &&
    Array.isArray(row.references) &&
    row.references.every((x) => typeof x === 'string')
  )
}
function list<T>(key: string, valid: (v: unknown) => v is T) {
  const data = readPreference<unknown>(key, [])
  return Array.isArray(data) ? data.filter(valid) : []
}
const name = (v: unknown): v is string => typeof v === 'string' && !!v

export function usePreferences() {
  const { gateway, notify } = useShell()
  const prefix =
    'astelume.workbench.v4.' +
    (gateway.demo ? 'demo' : gateway.historyScope + '#' + (gateway.account?.user.id ?? 'manual')) +
    '.'
  const [revision, update] = useState(0)
  useEffect(() => {
    const refresh = () => update((v) => v + 1)
    const storage = (event: StorageEvent) => {
      if (!event.key || event.key.startsWith(prefix)) refresh()
    }
    window.addEventListener('astelume:preferences', refresh)
    window.addEventListener('storage', storage)
    return () => {
      window.removeEventListener('astelume:preferences', refresh)
      window.removeEventListener('storage', storage)
    }
  }, [prefix])
  const { projects, templates, stars, groups } = useMemo(() => {
    const saved = readPreference<Record<string, string>>(prefix + 'groups', {})
    return {
      projects: list(prefix + 'projects', project),
      templates: list(prefix + 'templates', validPipeline),
      stars: list(prefix + 'stars', name),
      groups: saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {},
    }
  }, [prefix, revision])
  const save = useCallback(
    (key: string, value: unknown) => {
      const data = JSON.stringify(value)
      if (gateway.containsSecret(data) || redactSecrets(data) !== data) {
        notify('请移除设置中的凭据或敏感链接')
        return false
      }
      if (!savePreference(prefix + key, value)) {
        notify('本地偏好保存失败')
        return false
      }
      window.dispatchEvent(new Event('astelume:preferences'))
      return true
    },
    [gateway, notify, prefix],
  )
  const star = useCallback(
    (id: string) =>
      save('stars', stars.includes(id) ? stars.filter((v) => v !== id) : [id, ...stars]),
    [save, stars],
  )
  return {
    projects,
    templates,
    stars,
    saveProjects: (rows: Project[]) => save('projects', rows),
    saveTemplates: (rows: PipelineTemplate[]) => save('templates', rows),
    star,
    lastGroup: (id: string) =>
      Object.hasOwn(groups, id) && name(groups[id]) ? groups[id] : undefined,
    rememberGroup: (id: string, group: string) => save('groups', { ...groups, [id]: group }),
  }
}
