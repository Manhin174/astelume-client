import { useLayoutEffect, useRef } from 'react'
import katex from 'katex'
import 'katex/dist/katex.min.css'

export default function Formula({ source, block }: { source: string; block: boolean }) {
  const target = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = target.current!
    try {
      katex.render(source, el, {
        displayMode: block,
        trust: false,
        strict: 'error',
        throwOnError: true,
        maxSize: 40,
        maxExpand: 500,
      })
    } catch {
      el.textContent = source
    }
  }, [source, block])
  return <span ref={target} className={block ? 'math-block' : 'math-inline'} />
}
