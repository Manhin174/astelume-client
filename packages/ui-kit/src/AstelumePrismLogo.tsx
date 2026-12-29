// Derived from design/assets/star-prism.svg by scripts/brand.mjs.
import { useId } from 'react'
export function AstelumePrismLogo({ size = 36, label }: { size?: number; label?: string }) {
  const prefix = 'prism-' + useId().replace(/[^a-zA-Z0-9_-]/g, '') + '-'
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 520 520"
      fill="none"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={!label}
      className="astelume-prism"
    >
      <defs>
        <radialGradient id={prefix + 'pool'}>
          <stop stopColor="#74ACFF" stopOpacity=".6" />
          <stop offset=".5" stopColor="#4FD1C5" stopOpacity=".21" />
          <stop offset="1" stopColor="#1E63D5" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={prefix + 'edge'} x2=".85" y2="1">
          <stop stopColor="#fff" />
          <stop offset=".22" stopColor="#74ACFF" />
          <stop offset=".38" stopColor="#fff" />
          <stop offset=".53" stopColor="#0D7A7A" />
          <stop offset=".58" stopColor="#fff" />
          <stop offset=".82" stopColor="#1E63D5" />
          <stop offset="1" stopColor="#fff" />
        </linearGradient>
        <linearGradient id={prefix + 'ice'} x1="0" y1="1" x2="1" y2=".2">
          <stop stopColor="#1E63D5" />
          <stop offset=".24" stopColor="#74ACFF" stopOpacity=".72" />
          <stop offset=".46" stopColor="#fff" />
          <stop offset=".65" stopColor="#c6ebff" stopOpacity=".47" />
          <stop offset=".88" stopColor="#9cabde" />
          <stop offset="1" stopColor="#fff" />
        </linearGradient>
        <linearGradient id={prefix + 'glass'} x2=".25" y2="1">
          <stop stopColor="#fff" />
          <stop offset=".31" stopColor="#74ACFF" stopOpacity=".36" />
          <stop offset=".68" stopColor="#e2f9ff" />
          <stop offset=".82" stopColor="#4FD1C5" stopOpacity=".72" />
          <stop offset="1" stopColor="#1E63D5" />
        </linearGradient>
        <linearGradient id={prefix + 'flare'} x2="1" y2=".32">
          <stop stopColor="#B45309" stopOpacity=".38" />
          <stop offset=".2" stopColor="#F6B756" />
          <stop offset=".33" stopColor="#fff" />
          <stop offset=".7" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={prefix + 'core'}>
          <stop stopColor="white" />
          <stop offset=".4" stopColor="#fff" stopOpacity=".67" />
          <stop offset="1" stopColor="#c1e5ff" stopOpacity="0" />
        </radialGradient>
        <path
          id={prefix + 'cut'}
          d="M260 38C292 195 318 220 480 256Q488 260 480 264C318 300 292 325 264 480Q260 490 256 480C224 325 198 300 40 264Q30 260 40 256C198 220 224 195 256 38Q258 31 260 38Z"
        />
        <g id={prefix + 'pair'} stroke="#fff" strokeOpacity=".64" strokeLinejoin="round">
          <path
            fill={'url(#' + prefix + 'ice)'}
            d="M260 45C288 187 308 210 340 180L282 236 260 260Z"
          />
          <path
            fill={'url(#' + prefix + 'glass)'}
            d="M260 45Q283 160 326 194Q356 226 475 260L330 248 260 260 296 203Z"
          />
          <path fill={'url(#' + prefix + 'ice)'} d="M260 260 330 248 475 260Q361 224 330 202Z" />
          <path
            d="M261 67Q280 212 326 223L450 259 326 246 261 260Z"
            fill={'url(#' + prefix + 'core)'}
          />
        </g>
        <clipPath id={prefix + 'outline'}>
          <use href={'#' + prefix + 'cut'} />
        </clipPath>
      </defs>
      <ellipse cx="266" cy="435" rx="247" ry="59" fill={'url(#' + prefix + 'pool)'} />
      <ellipse cx="236" cy="434" rx="196" ry="14" fill={'url(#' + prefix + 'core)'} />
      <g transform="translate(0 6) rotate(11 260 260) scale(1 .96)">
        <use
          href={'#' + prefix + 'cut'}
          transform="translate(2 11)"
          fill={'url(#' + prefix + 'edge)'}
          stroke={'url(#' + prefix + 'glass)'}
          strokeWidth="6"
        />
        <use
          href={'#' + prefix + 'cut'}
          fill={'url(#' + prefix + 'glass)'}
          stroke={'url(#' + prefix + 'edge)'}
          strokeWidth="5"
        />
        <g clipPath={'url(#' + prefix + 'outline)'}>
          <use href={'#' + prefix + 'pair'} />
          <use href={'#' + prefix + 'pair'} transform="rotate(90 260 260)" />
          <use href={'#' + prefix + 'pair'} transform="rotate(180 260 260)" />
          <use href={'#' + prefix + 'pair'} transform="rotate(270 260 260)" />
          <path d="M40 261 207 292 261 257 240 339Z" fill={'url(#' + prefix + 'flare)'} />
          <circle cx="260" cy="260" r="90" fill={'url(#' + prefix + 'core)'} />
        </g>
        <use href={'#' + prefix + 'cut'} stroke="white" strokeWidth="2.4" />
        <use
          href={'#' + prefix + 'cut'}
          transform="translate(14 14) scale(.946)"
          stroke={'url(#' + prefix + 'edge)'}
          strokeWidth="3"
        />
      </g>
    </svg>
  )
}
