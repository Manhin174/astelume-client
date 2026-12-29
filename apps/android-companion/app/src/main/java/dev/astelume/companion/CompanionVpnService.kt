package dev.astelume.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.net.VpnService
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor

class CompanionVpnService : VpnService() {
    private val runtime get() = application as CompanionApplication
    private var tun: ParcelFileDescriptor? = null
    private var engine: PacketEngine? = null
    private val main = Handler(Looper.getMainLooper())

    private fun showNotification() {
        val channel = "astelume-tunnel"
        val manager = requireNotNull(getSystemService(NotificationManager::class.java))
        manager.createNotificationChannel(NotificationChannel(
            channel, getString(R.string.channel), NotificationManager.IMPORTANCE_LOW
        ))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        startForeground(1, Notification.Builder(this, channel)
            .setSmallIcon(R.drawable.ic_tunnel).setContentTitle(getString(R.string.app_name))
            .setContentText(getString(R.string.notice)).setContentIntent(open).setOngoing(true).build())
    }

    @Synchronized override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (tun != null) return START_NOT_STICKY
        if (runtime.decision.state != VpnState.READY) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        try {
            showNotification()
            // Never launch a permission dialog from a service.
            check(VpnService.prepare(this) == null)
            val worker = requireNotNull(runtime.engineFactory).invoke()
            engine = worker
            if (runtime.dispatch(VpnEvent.ESTABLISH, runtime.probe()) != VpnAction.OPEN_TUNNEL) {
                closeResources()
                stopSelf(startId)
                return START_NOT_STICKY
            }
            // Test-only destination (TEST-NET-2). No default route or DNS takeover.
            val fd = requireNotNull(Builder().setSession(getString(R.string.app_name))
                .addAddress("192.0.2.1", 32)
                .addRoute("198.51.100.27", 32)
                .addAllowedApplication(packageName)
                .establish())
            tun = fd
            worker.attach(fd, { socket -> protect(socket) }) {
                main.post { if (engine === worker) finish(VpnEvent.FAILURE) }
            }
            runtime.dispatch(VpnEvent.ATTACHED)
        } catch (_: Exception) { finish(VpnEvent.FAILURE) }
        return START_NOT_STICKY
    }

    private fun closeResources() {
        val active = engine
        engine = null
        runCatching { active?.close() }
        runCatching { tun?.close() }
        tun = null
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    @Synchronized private fun finish(event: VpnEvent) {
        closeResources()
        runtime.dispatch(event)
        stopSelf()
    }

    override fun onRevoke() { finish(VpnEvent.REVOKE) }

    @Synchronized override fun onDestroy() {
        closeResources()
        if (runtime.decision.state == VpnState.RUNNING || runtime.decision.state == VpnState.STARTING)
            runtime.dispatch(VpnEvent.STOP)
        super.onDestroy()
    }
}
