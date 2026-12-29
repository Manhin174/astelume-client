import { useShell } from '../context'

export function useTaskGateway() {
  return useShell().gateway.taskGateway
}
