import type { Ledger, ModelCatalog } from './types'
import type { Approval } from './remote'
import { ApprovalView, CompanionModel, CompanionOverview } from './companion-contract'
import { redactSecrets } from './security'
export * from './companion-contract'

/** Project on the trusted side. The companion never receives an account or host object. */
export function projectCompanion(
  ledger: Ledger,
  catalog: ModelCatalog,
  approvals: readonly Approval[],
): CompanionOverview {
  if (
    ledger.source !== 'live' ||
    catalog.source !== 'live' ||
    !['CNY', 'USD', 'quota'].includes(ledger.currency)
  )
    throw new Error('只读投影需要真实来源')
  const models: CompanionModel[] = []
  const seen = new Set<string>()
  for (const model of catalog.models) {
    if (model.source !== 'live' || !model.protocols.includes('openai-chat') || seen.has(model.id))
      continue
    if (
      !/^[\w][\w./:-]{0,159}$/.test(model.id) ||
      model.id.includes('://') ||
      redactSecrets(model.id) !== model.id ||
      !/^[-\w .\u4e00-\u9fff]{1,60}$/.test(model.provider) ||
      redactSecrets(model.provider) !== model.provider
    )
      continue
    seen.add(model.id)
    models.push(new CompanionModel(model.id, model.provider))
    if (models.length === 500) break
  }
  const view = approvals
    .filter(
      (a) =>
        ['apply_patch', 'run_agent', 'inspect'].includes(a.action) &&
        ['pending', 'approved_running', 'completed', 'rejected', 'expired'].includes(a.status) &&
        Number.isSafeInteger(a.expires_at) &&
        a.expires_at > 0,
    )
    .slice(0, 100)
    .map((a) => new ApprovalView(a.action, a.status, a.expires_at))
  const amount = (n: number | null) => (typeof n === 'number' && Number.isFinite(n) ? n : null)
  return new CompanionOverview(
    'live',
    amount(ledger.balance),
    amount(ledger.monthlySpend),
    ledger.currency,
    models,
    view,
  )
}
