import { useState } from 'react'
import { OpticalButton, ModalDrawer } from '@astelume/ui-kit'
import { renderTemplate, variables } from './templateVars'
export function PromptFields({
  prompt,
  title,
  close,
  insert,
}: {
  prompt: string
  title?: string
  close: () => void
  insert: (value: string) => void
}) {
  const names = variables(prompt)
  const [values, setValues] = useState(() => new Map<string, string>())
  const complete = names.every((key) => values.get(key)?.trim())
  const preview = renderTemplate(prompt, values)
  return (
    <ModalDrawer
      mode="modal"
      title="填写预设参数"
      onClose={close}
      footer={
        <>
          <OpticalButton onClick={() => insert(prompt)}>跳过，插入原文</OpticalButton>
          <OpticalButton variant="primary" disabled={!complete} onClick={() => insert(preview)}>
            填入对话
          </OpticalButton>
        </>
      }
    >
      <div
        className="stack"
        onKeyDown={(e) => {
          if (
            complete &&
            (e.ctrlKey || e.metaKey) &&
            e.key === 'Enter' &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault()
            insert(preview)
          }
        }}
      >
        {title && <strong>{title}</strong>}
        <small>
          已填 {names.filter((name) => values.get(name)?.trim()).length} / {names.length} · Ctrl +
          Enter 填入草稿
        </small>
        <p className="subtle">填入后可继续编辑，发送前请检查敏感内容。</p>
        {names.map((name, index) => (
          <label className="field" key={name}>
            <span>{name}</span>
            <textarea
              data-autofocus={index === 0 ? 'true' : undefined}
              autoComplete="off"
              className="input"
              rows={2}
              value={values.get(name) ?? ''}
              onChange={(e) => setValues(new Map(values).set(name, e.currentTarget.value))}
            />
          </label>
        ))}
        <details>
          <summary style={{ minHeight: 44, lineHeight: '44px' }}>预览替换结果</summary>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{preview}</p>
        </details>
      </div>
    </ModalDrawer>
  )
}
