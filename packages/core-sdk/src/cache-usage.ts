import { asRecord } from './health'

// Both SSE and the account log can contain totals and duration breakdowns.
// Keep missing data distinct from an explicit zero. Logs also accept digit strings.
export function cacheUsage(
  row: Record<string, unknown>,
  count: (...values: unknown[]) => number | null,
  extra: Record<string, unknown> = {},
) {
  const details = asRecord(
    row.prompt_tokens_details ??
      extra.prompt_tokens_details ??
      row.input_tokens_details ??
      extra.input_tokens_details,
  )
  const creation = asRecord(row.cache_creation ?? extra.cache_creation)
  const writes = (duration: string) => {
    const field = 'cache_creation_' + duration + '_tokens'
    return count(row[field], extra[field], creation['ephemeral_' + duration + '_input_tokens'])
  }
  const short = writes('5m')
  const hour = writes('1h')
  const long = writes('12h')
  const cacheWrite = count(
    row.cache_write_tokens,
    row.cache_creation_input_tokens,
    row.cache_creation_tokens,
    extra.cache_write_tokens,
    extra.cache_creation_input_tokens,
    extra.cache_creation_tokens,
    details.cache_write_tokens,
    short === null && hour === null && long === null
      ? null
      : (short ?? 0) + (hour ?? 0) + (long ?? 0),
  )
  const cacheRead = count(
    row.cache_read_tokens,
    row.cache_read_input_tokens,
    row.cache_tokens,
    row.cached_tokens,
    extra.cache_read_tokens,
    extra.cache_read_input_tokens,
    extra.cache_tokens,
    extra.cached_tokens,
    details.cached_tokens,
  )
  return { cacheRead, cacheWrite, hour, long }
}
