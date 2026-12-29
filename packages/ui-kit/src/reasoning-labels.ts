const names: Record<string, [string, string]> = {
  off: ['关闭', 'Off'],
  default: ['默认', 'Default'],
  minimal: ['最低', 'Minimal'],
  low: ['低', 'Low'],
  medium: ['中', 'Medium'],
  high: ['高', 'High'],
  xhigh: ['极高', 'Extra High'],
  max: ['最高', 'Max'],
  ultra: ['Ultra', ''],
  budget: ['预算', 'Budget'],
}

export function reasoningLevelName(value: string, short = false) {
  if (!Object.hasOwn(names, value)) return value
  const [label, english] = names[value]!
  return short || !english ? label : label + ' ' + english
}
