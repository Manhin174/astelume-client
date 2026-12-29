const petals = (count: number, d: string) =>
  Array.from({ length: count }, (_, i) => (
    <path key={i} d={d} transform={'rotate(' + (i * 360) / count + ' 18 18)'} />
  ))
// Construct the SVG set only in chunks that actually show providers.
const brands = /* @__PURE__ */ (() =>
  [
    [
      /openai|gpt|codex/i,
      '#34816e',
      <g fill="none" stroke="currentColor" strokeWidth="1.8">
        {petals(6, 'M13.2 20.8v-10a7.1 7.1 0 0 1 13.8-2.5l-13.8 7.2')}
      </g>,
    ],
    [
      /anthropic|claude/i,
      '#b4522c',
      <g stroke="currentColor" strokeWidth="2.65" strokeLinecap="round">
        {Array.from({ length: 13 }, (_, i) => (
          <path
            key={i}
            transform={'rotate(' + (i * 360) / 13 + ' 18 18)'}
            d={'M18 18L' + (16 + (i % 4)) + ' ' + (3 + ((i * 5) % 4))}
          />
        ))}
      </g>,
    ],
    [
      /google|gemini/i,
      '#2874b5',
      <path d="M18 1Q20 16 35 18Q20 20 18 35Q16 20 1 18Q16 16 18 1Z" />,
    ],
    [
      /deepseek/i,
      '#256bd8',
      <path
        fillRule="evenodd"
        d="M1 11Q7 2 15 12L25 21Q31 19 29 13L24 9Q31 6 33 12L35 8Q36 18 30 22Q27 31 14 29Q3 27 1 11ZM6 12Q8 24 21 24L12 14Q8 10 6 12ZM17 14a1.25 1.25 0 1 0 2.5 0a1.25 1.25 0 1 0-2.5 0"
      />,
    ],
    [
      /xai|grok|spacex/i,
      '#435465',
      <g>
        <path d="M7 26A14 14 0 0 1 25 6l-3 3A10 10 0 0 0 10 23ZM11 30A14 14 0 0 0 30 11l-3 3A10 10 0 0 1 14 27Z" />
        <path d="M33 2 21 20 3 34 16 16Z" />
      </g>,
    ],
    [/qwen|通义|alibaba/i, '#3966ac', <g>{petals(3, 'M18 1 27 14H21L18 9 10 23H4Z')}</g>],
    [
      /zhipu|glm|z\.?ai|智谱/i,
      '#316ba9',
      <path d="M4 7H32L26 13H1ZM25 15l-9 8h19l-6 6H3l16-14Z" />,
    ],
    [
      /moonshot|kimi/i,
      '#2866c1',
      <g>
        <path d="M3 5h6v13L22 5h8L18 17l14 14h-9L12 21l-3 3v7H3Z" />
        <circle cx="29" cy="17" r="3" />
      </g>,
    ],
    [
      /minimax/i,
      '#a84735',
      <g stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" fill="none">
        <path d="M3 24V13Q3 9 6 13L15 24Q18 28 18 23V12Q18 8 21 12L30 23Q33 27 33 22V11M10 25V13M26 25V13" />
      </g>,
    ],
    [
      /hunyuan|tencent|混元|腾讯/i,
      '#127694',
      <g fill="none" stroke="currentColor" strokeWidth="2.8">
        {petals(3, 'M18 18C2 28 1 8 13 5Q25 2 29 15Q26 8 18 18Z')}
      </g>,
    ],
    [
      /doubao|volcengine|豆包|字节/i,
      '#256fad',
      <g>
        <path d="M4 17Q4 3 18 3t14 14v12L25 26Q17 33 9 27Z" />
        <path d="M10 14q8-7 16 0v7Q18 28 10 21Z" fill="var(--panel)" />
        <circle cx="14" cy="17" r="1.5" />
        <circle cx="22" cy="17" r="1.5" />
      </g>,
    ],
    [
      /meta|llama/i,
      '#2262b0',
      <path
        d="M18 17C11 5 7 4 3 18S10 33 18 17 30 5 33 18 26 32 18 17Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="3.8"
      />,
    ],
    [
      /mistral/i,
      '#a25d12',
      <g>
        <path d="M3 6H10V12H16V18H20V12H26V6H33V30H26V21H22V26H14V21H10V30H3Z" />
        <path d="M3 6H10V12H3ZM26 6H33V12H26Z" fill="#d9901b" />
      </g>,
    ],
    [
      /cohere/i,
      '#147b74',
      <g>
        <path d="M5 9Q5 4 12 4H25Q32 4 32 11T25 18H10Q5 18 5 12Z" />
        <circle cx="10" cy="26" r="6" />
        <path opacity=".72" d="M19 21h12v3a8 8 0 0 1-8 8h-4Z" />
      </g>,
    ],
    [
      /perplexity/i,
      '#1b7378',
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        d="M18 2V34M3 11H33V26H28V33L18 24 8 33V26H3ZM8 11V3L18 11 28 3V11M8 26V20L18 11 28 20V26"
      />,
    ],
    [/stepfun|阶跃/i, '#267a98', <path d="M2 21H10V28H2ZM12 14H20V28H12ZM22 7H30V28H22Z" />],
    [
      /xiaomi|mimo/i,
      '#ac5815',
      <g>
        <rect x="2" y="2" width="32" height="32" rx="9" />
        <path
          d="M7 25V12H18Q22 12 22 17V25H19V17Q19 15 17 15H10V25ZM13 18H16V25H13ZM25 12H28V25H25Z"
          fill="var(--panel)"
        />
      </g>,
    ],
  ] as const)()
export function ProviderMark({
  provider,
  icon,
  size = 34,
}: {
  provider: string
  icon?: string
  size?: number
}) {
  const match =
    brands.find(([pattern]) => pattern.test(icon || '')) ??
    brands.find(([pattern]) => pattern.test(provider))
  const initials = Array.from(provider.trim() || '其他')
    .slice(0, 2)
    .join('')
    .toUpperCase()
  return (
    <svg
      aria-hidden="true"
      className="opt-provider"
      width={size}
      height={size}
      viewBox="-5 -5 46 46"
      fill="currentColor"
      style={{ color: match?.[1] ?? 'var(--action)' }}
    >
      <rect x="-5" y="-5" width="46" height="46" rx="14" fill="currentColor" opacity=".11" />
      {match?.[2] ?? (
        <text x="18" y="24" fontSize="17" fontWeight="650" textAnchor="middle">
          {initials}
        </text>
      )}
    </svg>
  )
}
