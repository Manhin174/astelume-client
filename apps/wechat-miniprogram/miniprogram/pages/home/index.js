const { CompanionClient } = require('../../lib/companion.generated.js')

Page({
  data: {
    live: false,
    balance: '—',
    spend: '—',
    models: [],
    approvals: [],
    query: '',
    model: '',
    message: '',
    result: '',
    busy: false,
  },

  onLoad() {
    // Inject a reviewed CompanionPort at this boundary. No credentials in the app package.
    this.client = new CompanionClient()
    this.display(this.client.overview)
  },

  display(view) {
    this.setData({
      live: view.source === 'live',
      balance: view.amount(view.balance),
      spend: view.amount(view.monthlySpend),
      models: this.client.search(this.data.query),
      approvals: view.approvals.map((a, index) => ({
        key: String(index),
        action: a.action,
        status: a.status,
        expires: new Date(a.expiresAt * 1000).toLocaleString(),
      })),
      model: '',
      result: '',
    })
  },

  async refresh() {
    if (this.data.busy) return
    this.setData({ busy: true })
    try {
      this.display(await this.client.refresh())
    } catch {
      this.setData({ result: '无法刷新只读概览，保留上次结果。' })
    } finally {
      this.setData({ busy: false })
    }
  },

  search(event) {
    const query = event.detail.value
    this.setData({ query, models: this.client.search(query) })
  },

  selectModel(event) {
    const model = event.currentTarget.dataset.model
    if (this.data.models.some((item) => item.id === model)) this.setData({ model, result: '' })
  },

  compose(event) {
    this.setData({ message: event.detail.value })
  },

  request() {
    if (this.data.busy) return
    const { model, message, live } = this.data
    if (!live) return this.submit(model, message, false)
    wx.showModal({
      title: '确认单次发送',
      content: model + ' 将接收本条消息，可能按量收费。',
      confirmText: '发送',
      success: ({ confirm }) => {
        if (confirm) this.submit(model, message, true)
      },
    })
  },

  async submit(model, message, confirmed) {
    if (this.data.busy) return
    this.setData({ busy: true, result: '' })
    try {
      const result = await this.client.submit(model, message, confirmed)
      this.setData({ result })
    } catch {
      this.setData({ result: '未获得结果。请检查消息、凭据内容与授权。不会自动重试。' })
    } finally {
      this.setData({ busy: false })
    }
  },
})
