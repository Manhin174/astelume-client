// Portable, intentionally limited to the ArkTS-compatible TypeScript subset.
// SDK source for both generated mobile clients. No storage or network imports.
export class CompanionModel {
  id: string
  provider: string
  constructor(id: string, provider: string) {
    this.id = id
    this.provider = provider
  }
}

export class ApprovalView {
  action: string
  status: string
  expiresAt: number
  constructor(action: string, status: string, expiresAt: number) {
    this.action = action
    this.status = status
    this.expiresAt = expiresAt
  }
}

export class CompanionOverview {
  source: string
  balance: number | null
  monthlySpend: number | null
  currency: string
  models: CompanionModel[]
  approvals: ApprovalView[]

  constructor(
    source: string,
    balance: number | null,
    monthlySpend: number | null,
    currency: string,
    models: CompanionModel[],
    approvals: ApprovalView[],
  ) {
    this.source = source
    this.balance = balance
    this.monthlySpend = monthlySpend
    this.currency = currency
    this.models = models
    this.approvals = approvals
  }

  amount(value: number | null): string {
    return value === null || !Number.isFinite(value) ? '—' : value.toFixed(2) + ' ' + this.currency
  }
}

export class CompanionMessage {
  role: string = 'user'
  content: string
  constructor(content: string) {
    this.content = content
  }
}

export class CompanionChat {
  model: string
  messages: CompanionMessage[]
  stream: boolean = false
  constructor(model: string, prompt: string) {
    this.model = model
    this.messages = [new CompanionMessage(prompt)]
  }
}

export interface CompanionPort {
  read(): Promise<CompanionOverview>
  chat(request: CompanionChat): Promise<string>
}

export class CompanionClient {
  private port: CompanionPort | null
  overview: CompanionOverview = new CompanionOverview(
    'demo',
    null,
    null,
    'CNY',
    [new CompanionModel('gpt-5.2', 'OpenAI'), new CompanionModel('claude-sonnet-4-5', 'Anthropic')],
    [],
  )
  private sending: boolean = false

  constructor(port: CompanionPort | null = null) {
    this.port = port
  }

  async refresh(): Promise<CompanionOverview> {
    if (this.port !== null) {
      const value = await this.port.read()
      if (value.source !== 'live') throw new Error('无法确认数据来源')
      this.overview = value
    }
    return this.overview
  }

  search(query: string): CompanionModel[] {
    const key = query.trim().toLowerCase()
    return this.overview.models.filter((item: CompanionModel) =>
      (item.id + ' ' + item.provider).toLowerCase().includes(key),
    )
  }

  async submit(model: string, text: string, confirmed: boolean): Promise<string> {
    const prompt = text.trim()
    if (
      this.sending ||
      !prompt ||
      prompt.length > 2000 ||
      !/^[\w][\w./:-]{0,159}$/.test(model) ||
      model.includes('://') ||
      !this.overview.models.some((item: CompanionModel) => item.id === model)
    ) {
      throw new Error('请检查模型和消息')
    }
    if (
      /sk-[\w-]{6,}|bearer\s+|-----BEGIN [^\n]*PRIVATE KEY-----|(?:token|password|api[_-]?key)\s*[:=]/i.test(
        prompt,
      )
    ) {
      throw new Error('请移除消息中的凭据')
    }
    const body = new CompanionChat(model, prompt)
    if (this.port === null || this.overview.source !== 'live') {
      return '本地预览 · POST /v1/chat/completions\n' + JSON.stringify(body)
    }
    if (confirmed !== true) throw new Error('请先确认可能产生的费用')
    this.sending = true
    try {
      return (await this.port.chat(body)).slice(0, 16000)
    } finally {
      this.sending = false
    }
  }
}
