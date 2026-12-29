import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { redactPrivate, redactSecrets, type Conversation } from '@astelume/core-sdk'
import './print.css'

// Render only the selected conversation. No hidden composer, other tabs,
// reasoning, controls, inactive versions, or shortened code blocks.
export async function printConversation(c: Conversation) {
  if (document.querySelector('.print-sheet')) return
  const page = document.createElement('div')
  page.className = 'print-sheet'
  document.body.append(page)
  const root = createRoot(page)
  let cleaned = false
  let timer: number | undefined
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    window.removeEventListener('afterprint', cleanup)
    window.clearTimeout(timer)
    root.unmount()
    page.remove()
  }
  try {
    flushSync(() =>
      root.render(
        <>
          <h1>{redactSecrets(redactPrivate(c.title))}</h1>
          <small>Astelume · {new Date(c.updatedAt).toLocaleDateString()}</small>
          {c.messages
            .filter((m) => m.role !== 'system')
            .map((m) => (
              <section key={m.id}>
                <h2>
                  {m.role === 'user' ? '我' : redactSecrets(m.model ?? c.model)} ·{' '}
                  {new Date(m.createdAt).toLocaleString()}
                </h2>
                {m.attachments?.map((a, i) => (
                  <p key={i}>附件 · {redactSecrets(redactPrivate(a.name))}</p>
                ))}
                <Markdown
                  skipHtml
                  remarkPlugins={[remarkGfm]}
                  components={{
                    img: ({ alt }) => <span>{alt}</span>,
                    a: ({ children }) => <span>{children}</span>,
                    input: ({ checked }) => <span>{checked ? '✓' : '○'}</span>,
                  }}
                >
                  {redactSecrets(redactPrivate(m.content))}
                </Markdown>
              </section>
            ))}
        </>,
      ),
    )
    await document.fonts?.ready
    window.addEventListener('afterprint', cleanup)
    timer = window.setTimeout(cleanup, 60000)
    window.print()
  } catch (error) {
    cleanup()
    throw error
  }
}
