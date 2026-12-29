import { Component, Suspense, useDeferredValue, type ComponentProps, type ReactNode } from 'react'
import { ModalDrawer } from '@astelume/ui-kit'

/** Failure to fetch a deferred chunk must leave the draft and transcript alive. */
export class OptionalPanel extends Component<
  {
    children: ReactNode
    close?: () => void
    fallback?: ReactNode
    unavailable?: ReactNode
  },
  { failed: boolean }
> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    const { children, close, fallback, unavailable } = this.props
    if (!this.state.failed) return <Suspense fallback={fallback}>{children}</Suspense>
    if (unavailable !== undefined) return unavailable
    const message = (
      <p role="alert" className="padded">
        此功能暂未载入。请联网后重新载入工作台。
      </p>
    )
    return close ? (
      <ModalDrawer title="模块暂不可用" mode="modal" onClose={close}>
        {message}
      </ModalDrawer>
    ) : (
      message
    )
  }
}

/** Keep the loading UI responsive while a first-use chunk resolves. Rendering
 * the placeholder as ordinary content avoids delaying a fast menu reveal
 * behind the minimum display time of a Suspense fallback. */
export function DeferredPanel(props: ComponentProps<typeof OptionalPanel>) {
  const ready = useDeferredValue(true, false)
  return <OptionalPanel {...props}>{ready ? props.children : props.fallback}</OptionalPanel>
}
