import { readFile, writeFile, copyFile } from 'node:fs/promises'
import { Resvg } from '@resvg/resvg-js'
import { format, resolveConfig } from 'prettier'
const source = 'design/assets/star-prism.svg'
const svg = await readFile(source, 'utf8')
const body = svg
  .slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>'))
  .replace(/(stop|stroke|clip)-([a-z])/g, (_, part, letter) => part + letter.toUpperCase())
  .replace(/id="(\w+)"/g, 'id={prefix+"$1"}')
  .replace(/href="#(\w+)"/g, 'href={"#"+prefix+"$1"}')
  .replace(/"url\(#(\w+)\)"/g, '{"url(#"+prefix+"$1)"}')
const component = `// Derived from design/assets/star-prism.svg by scripts/brand.mjs.
import { useId } from 'react'
export function AstelumePrismLogo({ size = 36, label }: { size?:number;label?:string }) {
  const prefix = 'prism-'+useId().replace(/[^a-zA-Z0-9_-]/g,'')+'-'
  return <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size}
    viewBox="0 0 520 520" fill="none" role={label?'img':undefined}
    aria-label={label} aria-hidden={!label} className="astelume-prism">
    ${body}
  </svg>
}
`
const filepath = 'packages/ui-kit/src/AstelumePrismLogo.tsx'
await writeFile(filepath, await format(component, { ...(await resolveConfig(filepath)), filepath }))
await copyFile(source, 'apps/web-pwa/public/favicon.svg')
for (const size of [192, 512]) {
  const icon = new Resvg(svg, { fitTo: { mode: 'width', value: size }, background: '#F4F7FC' })
  await writeFile('apps/web-pwa/public/prism-' + size + '.png', icon.render().asPng())
}
