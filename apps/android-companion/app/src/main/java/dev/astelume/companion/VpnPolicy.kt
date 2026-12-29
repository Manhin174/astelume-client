package dev.astelume.companion

enum class VpnState { IDLE, BLOCKED, AWAITING_CONSENT, READY, STARTING, RUNNING, REVOKED, FAILED }
enum class VpnProbe { CLEAR, OCCUPIED, UNKNOWN, REMOTE_ACTIVE, NO_ENGINE }
enum class VpnEvent { REQUEST, APPROVED, DENIED, ESTABLISH, ATTACHED, STOP, REVOKE, FAILURE }
enum class VpnAction { NONE, PREPARE, START_SERVICE, OPEN_TUNNEL, CLOSE }
enum class Reason { NONE, OCCUPIED, UNKNOWN, REMOTE_ACTIVE, NO_ENGINE, DENIED, REVOKED, FAILED }
data class Decision(val state: VpnState, val action: VpnAction = VpnAction.NONE, val reason: Reason = Reason.NONE)

// See packages/core-sdk/src/mobile.ts and the shared TSV cases. A stale activity
// result can never transition a stopped or revoked session directly to READY.
fun transition(state: VpnState, event: VpnEvent, probe: VpnProbe = VpnProbe.UNKNOWN): Decision {
    when (event) {
        VpnEvent.STOP -> return Decision(VpnState.IDLE, VpnAction.CLOSE)
        VpnEvent.REVOKE -> return Decision(VpnState.REVOKED, VpnAction.CLOSE, Reason.REVOKED)
        VpnEvent.FAILURE -> return Decision(VpnState.FAILED, VpnAction.CLOSE, Reason.FAILED)
        VpnEvent.DENIED -> if (state == VpnState.AWAITING_CONSENT) {
            return Decision(VpnState.BLOCKED, reason = Reason.DENIED)
        }
        VpnEvent.ATTACHED -> if (state == VpnState.STARTING) return Decision(VpnState.RUNNING)
        else -> Unit
    }
    val request = event == VpnEvent.REQUEST && state in setOf(
        VpnState.IDLE, VpnState.BLOCKED, VpnState.FAILED, VpnState.REVOKED
    )
    val approved = event == VpnEvent.APPROVED && state == VpnState.AWAITING_CONSENT
    val establish = event == VpnEvent.ESTABLISH && state == VpnState.READY
    if (!request && !approved && !establish) return Decision(state)
    if (probe != VpnProbe.CLEAR) return Decision(
        VpnState.BLOCKED, if (establish) VpnAction.CLOSE else VpnAction.NONE, Reason.valueOf(probe.name)
    )
    if (request) return Decision(VpnState.AWAITING_CONSENT, VpnAction.PREPARE)
    if (approved) return Decision(VpnState.READY, VpnAction.START_SERVICE)
    return Decision(VpnState.STARTING, VpnAction.OPEN_TUNNEL)
}
