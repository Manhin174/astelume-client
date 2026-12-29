import { ApprovalView, CompanionClient, CompanionModel, CompanionOverview } from '../common/CompanionGenerated'

@Entry
@Component
struct Index {
  // Supply a reviewed CompanionPort here only after provisioning a scoped backend.
  private client: CompanionClient = new CompanionClient()
  @State private account: CompanionOverview = this.client.overview
  @State private query: string = ''
  @State private model: string = ''
  @State private message: string = ''
  @State private result: string = ''
  @State private busy: boolean = false

  private async refresh(): Promise<void> {
    this.busy = true
    try {
      this.account = await this.client.refresh()
      this.model = ''
      this.result = ''
    } catch {
      this.result = '读取失败，未更新页面。'
    } finally {
      this.busy = false
    }
  }

  private async send(model: string, text: string, confirmed: boolean): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      this.result = await this.client.submit(model, text, confirmed)
    } catch {
      this.result = '未获得结果。请检查消息、凭据内容与授权。不会自动重试。'
    } finally {
      this.busy = false
    }
  }

  private request(): void {
    const model = this.model
    const prompt = this.message
    if (this.account.source !== 'live') {
      this.send(model, prompt, false)
      return
    }
    AlertDialog.show({
      title: '确认单次发送',
      message: model + ' 将接收本条消息，可能按量收费。',
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: { value: '确认发送', action: () => { this.send(model, prompt, true) } }
    })
  }

  @Builder
  heading(title: string) {
    Text(title).fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.opt_ink')).width('100%')
  }

  build() {
    Scroll() {
      Column({ space: 16 }) {
        Column({ space: 10 }) {
          Text('Astelume').fontFamily('Lora, Georgia, serif').fontSize(26).fontColor($r('app.color.opt_ink'))
          Text(this.account.source === 'live' ? '已连接 · 只读概览' : '离线预览 · 未连接网关或远控')
            .fontColor($r('app.color.opt_measure_container_ink')).fontSize(13)
            .backgroundColor($r('app.color.opt_measure_container')).padding(8).borderRadius(18)
        }.width('100%').padding(18).backgroundColor($r('app.color.opt_glass'))
          .backdropBlur(24).border({ width: 1, color: $r('app.color.opt_rim') }).borderRadius(18)

        Column({ space: 12 }) {
          this.heading('余额与月用量')
          Text('余额    ' + this.account.amount(this.account.balance))
            .fontFamily('Geist Mono, monospace').fontColor($r('app.color.opt_ink')).width('100%')
          Text('本月消费    ' + this.account.amount(this.account.monthlySpend))
            .fontFamily('Geist Mono, monospace').fontColor($r('app.color.opt_ink')).width('100%')
          Button('刷新只读概览').backgroundColor($r('app.color.opt_action_container'))
            .fontColor($r('app.color.opt_action_container_ink')).height(46).width('100%')
            .enabled(!this.busy).onClick(() => { this.refresh() })
        }.width('100%').padding(18).backgroundColor($r('app.color.opt_ceramic')).borderRadius(18)

        Column({ space: 12 }) {
          this.heading('模型广场')
          TextInput({ placeholder: '按名称或厂商查询', text: this.query }).maxLength(80)
            .fontFamily('Geist, HarmonyOS Sans SC').backgroundColor($r('app.color.opt_inset'))
            .fontColor($r('app.color.opt_ink')).onChange((text: string) => { this.query = text })
          ForEach(this.account.models.filter((item: CompanionModel) =>
            (item.id + ' ' + item.provider).toLowerCase().includes(this.query.trim().toLowerCase())),
            (item: CompanionModel) => {
              Button(item.id + ' · ' + item.provider)
                .backgroundColor(this.model === item.id ? $r('app.color.opt_action') : $r('app.color.opt_inset'))
                .fontColor(this.model === item.id ? $r('app.color.opt_action_ink') : $r('app.color.opt_ink'))
                .width('100%').height(46).onClick(() => { this.model = item.id })
            }, (item: CompanionModel) => item.id)
          this.heading('轻量对话')
          Text(this.model || '请先选择模型').fontColor($r('app.color.opt_muted')).fontSize(13)
          TextArea({ text: this.message, placeholder: '仅发送当前消息，请勿粘贴密钥' })
            .maxLength(2000).height(100).backgroundColor($r('app.color.opt_inset'))
            .fontColor($r('app.color.opt_ink')).onChange((text: string) => { this.message = text })
          Button(this.account.source === 'live' ? '确认后发送' : '预览请求')
            .enabled(!this.busy && this.model.length > 0 && this.message.trim().length > 0)
            .height(46).width('100%').fontColor($r('app.color.opt_action_ink')).backgroundColor($r('app.color.opt_action'))
            .onClick(() => { this.request() })
          if (this.result.length > 0) {
            Text(this.result).fontColor($r('app.color.opt_ink')).fontSize(14).width('100%')
          }
        }.width('100%').padding(18).backgroundColor($r('app.color.opt_ceramic')).borderRadius(18)

        Column({ space: 12 }) {
          this.heading('BYO 远控审批 · 仅查看')
          if (this.account.approvals.length === 0) {
            Text('尚无可见审批').fontColor($r('app.color.opt_muted')).width('100%')
          }
          ForEach(this.account.approvals, (a: ApprovalView) => {
            Text(a.action + ' · ' + a.status + ' · ' + new Date(a.expiresAt * 1000).toLocaleString())
              .fontColor($r('app.color.opt_ink')).width('100%')
          })
        }.width('100%').padding(18).backgroundColor($r('app.color.opt_ceramic')).borderRadius(18)
      }.padding(16).width('100%')
    }.backgroundColor($r('app.color.opt_canvas')).width('100%').height('100%')
  }
}
