// Executed only inside an isolated browser test context, after the demo
// database has been created. Reuse its schema and scope, not live messages.
export async function seedLongConversation(turns: number) {
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('astelume.client.v1')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction(['conversations', 'messages'], 'readwrite')
      const headers = tx.objectStore('conversations')
      const store = tx.objectStore('messages')
      const cursor = headers.openCursor()
      cursor.onsuccess = () => {
        const header = cursor.result?.value
        if (!header || header.source !== 'demo') return tx.abort()
        const id = 'bench-v47'
        const createdAt = new Date(Date.UTC(2030, 1, 1)).toISOString()
        headers.put({
          ...header,
          id,
          title: '长会话压测',
          revision: 2,
          updatedAt: createdAt,
          nextPosition: turns * 2,
        })
        for (let i = 0; i < turns * 2; i++) {
          const n = Math.floor(i / 2) + 1
          const label = String(n).padStart(3, '0')
          const prompt = i % 2 === 0
          const content = prompt
            ? '实验问题 ' + label
            : [
                '**实验结论 ' + label + '**　验证公式和代码渲染。',
                '',
                '令 $x_' + n + '=a+b$，验证平方展开与求和。',
                '',
                '$$',
                '\\sum_{i=1}^{' + n + '} i^2 = \\frac{n(n+1)(2n+1)}{6}',
                '$$',
                '',
                '~~~typescript',
                ...Array.from(
                  { length: 16 },
                  (_, j) => 'const value' + j + ' = values.map((item) => item * ' + (n + j) + ')',
                ),
                '~~~',
                '',
                '| 指标 | 结果 |',
                '| --- | --- |',
                '| 序号 | ' + label + ' |',
              ].join('\n')
          const payload = {
            id: 'row-' + i,
            role: prompt ? 'user' : 'assistant',
            content,
            source: 'demo',
            createdAt,
            ...(prompt ? {} : { model: header.model, state: 'complete' }),
          }
          store.put({ conversationId: id, position: i, id: payload.id, payload })
        }
      }
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onabort = () => {
        db.close()
        reject(tx.error ?? new Error('Missing demo header'))
      }
    }
  })
}
