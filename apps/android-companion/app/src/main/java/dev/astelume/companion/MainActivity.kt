package dev.astelume.companion

import android.app.Activity
import android.content.Intent
import android.net.VpnService
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts

class MainActivity : ComponentActivity() {
    private val runtime get() = application as CompanionApplication
    private val serviceIntent get() = Intent(this, CompanionVpnService::class.java)
    private lateinit var status: TextView
    private lateinit var start: Button
    private lateinit var stop: Button
    private val consent = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (it.resultCode == Activity.RESULT_OK) approved() else runtime.dispatch(VpnEvent.DENIED)
    }

    private fun approved() {
        if (runtime.dispatch(VpnEvent.APPROVED, runtime.probe()) != VpnAction.START_SERVICE) return
        try {
            if (startForegroundService(serviceIntent) == null) runtime.dispatch(VpnEvent.FAILURE)
        } catch (_: RuntimeException) { runtime.dispatch(VpnEvent.FAILURE) }
    }

    private fun request() {
        if (runtime.dispatch(VpnEvent.REQUEST, runtime.probe()) != VpnAction.PREPARE) return
        try {
            val intent = VpnService.prepare(this)
            if (intent == null) approved() else consent.launch(intent)
        } catch (_: RuntimeException) { runtime.dispatch(VpnEvent.FAILURE) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = (24 * resources.displayMetrics.density).toInt()
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad * 3, pad, pad * 2)
        }
        fun label(res: Int, size: Float) = TextView(this).apply {
            setText(res)
            textSize = size
            setTextColor(getColor(R.color.opt_ink))
            setPadding(0, 0, 0, pad)
            body.addView(this)
        }
        label(R.string.intro, 22f)
        label(R.string.description, 15f)
        status = label(R.string.idle, 16f)
        start = Button(this).apply {
            setText(R.string.check)
            setOnClickListener { request() }
            body.addView(this)
        }
        stop = Button(this).apply {
            setText(R.string.stop)
            setOnClickListener { stopService(serviceIntent) }
            body.addView(this)
        }
        setContentView(ScrollView(this).apply { addView(body) })
    }

    override fun onStart() {
        super.onStart()
        runtime.onChange = { runOnUiThread { render() } }
        render()
    }

    override fun onStop() {
        runtime.onChange = null
        super.onStop()
    }

    private fun render() {
        val current = runtime.decision
        val state = current.state
        start.isEnabled = state in setOf(VpnState.IDLE, VpnState.BLOCKED, VpnState.FAILED, VpnState.REVOKED)
        stop.isEnabled = state == VpnState.RUNNING
        status.setText(when (current.reason) {
            Reason.OCCUPIED -> R.string.occupied
            Reason.UNKNOWN -> R.string.unknown
            Reason.REMOTE_ACTIVE -> R.string.remote
            Reason.NO_ENGINE -> R.string.missing
            Reason.DENIED -> R.string.denied
            Reason.FAILED -> R.string.failed
            Reason.REVOKED -> R.string.revoked
            Reason.NONE -> when (state) {
                VpnState.RUNNING -> R.string.running
                VpnState.IDLE -> R.string.idle
                else -> R.string.busy
            }
        })
    }
}
