package uy.timbre

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import uy.timbre.push.handlePush

/** adb shell am broadcast -n uy.timbre.debug/uy.timbre.DebugPushReceiver --es kind ring --es visit_id <id> … */
class DebugPushReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val extras = intent.extras ?: return
        val data = extras.keySet().mapNotNull { key -> extras.getString(key)?.let { key to it } }.toMap()
        val pending = goAsync()
        context.app.scope.launch {
            try {
                withTimeoutOrNull(9000) { context.app.handlePush(data) }
            } finally {
                pending.finish()
            }
        }
    }
}
