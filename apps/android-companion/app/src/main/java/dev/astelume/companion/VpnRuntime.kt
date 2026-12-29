package dev.astelume.companion

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.ParcelFileDescriptor
import java.io.Closeable
import java.util.concurrent.ConcurrentHashMap

/** Inject only a tested, non-blocking local engine. The service owns the TUN
 * descriptor. Protect each egress socket before connect and stop on false.
 * close() must be idempotent and signal the worker to stop without waiting. */
interface PacketEngine : Closeable {
    fun attach(tun: ParcelFileDescriptor, protectSocket: (Int) -> Boolean, onFailure: () -> Unit)
}

class CompanionApplication : Application() {
    var engineFactory: (() -> PacketEngine)? = null
    var remoteInUse: () -> Boolean = { false }
    private val vpns = ConcurrentHashMap.newKeySet<Network>()
    private val networks by lazy { requireNotNull(getSystemService(ConnectivityManager::class.java)) }
    private var observing = false
    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { vpns.add(network) }
        override fun onLost(network: Network) { vpns.remove(network) }
    }

    override fun onCreate() {
        super.onCreate()
        observing = runCatching {
            val request = NetworkRequest.Builder().removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                .addTransportType(NetworkCapabilities.TRANSPORT_VPN).build()
            networks.registerNetworkCallback(request, callback)
        }.isSuccess
    }

    // The one-time snapshot supplements callback delivery at decision boundaries.
    // A network can disappear while enumerating. Treat uncertainty as a veto.
    @Suppress("DEPRECATION")
    fun probe(): VpnProbe {
        if (!observing) return VpnProbe.UNKNOWN
        return try {
            if (vpns.isNotEmpty()) return VpnProbe.OCCUPIED
            val visible = networks.allNetworks.toSet() + (networks.activeNetwork ?: return VpnProbe.UNKNOWN)
            for (network in visible) {
                val caps = networks.getNetworkCapabilities(network) ?: return VpnProbe.UNKNOWN
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return VpnProbe.OCCUPIED
            }
            when {
                remoteInUse() -> VpnProbe.REMOTE_ACTIVE
                engineFactory == null -> VpnProbe.NO_ENGINE
                else -> VpnProbe.CLEAR
            }
        } catch (_: RuntimeException) { VpnProbe.UNKNOWN }
    }

    @Volatile var decision = Decision(VpnState.IDLE)
        private set
    @Volatile var onChange: (() -> Unit)? = null

    @Synchronized fun dispatch(event: VpnEvent, probe: VpnProbe = VpnProbe.UNKNOWN): VpnAction {
        val next = transition(decision.state, event, probe)
        if (next.state != decision.state || next.reason != Reason.NONE) {
            decision = next
            onChange?.invoke()
        }
        return next.action
    }
}
