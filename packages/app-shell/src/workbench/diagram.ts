import mermaid from 'mermaid'

// No chart may override application configuration or add link handlers.
export async function renderDiagram(source: string) {
  if (source.length > 50000 || /%%\s*\{|^\s*---|^\s*click\s/im.test(source))
    throw new Error('不支持外部指令')
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    fontFamily: 'system-ui',
    maxTextSize: 50_000,
  })
  return (await mermaid.render('chart' + crypto.randomUUID().replaceAll('-', ''), source)).svg
}
