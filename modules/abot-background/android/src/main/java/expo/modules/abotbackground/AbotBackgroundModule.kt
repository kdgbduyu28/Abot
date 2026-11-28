package expo.modules.abotbackground

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** JS bridge: start/update the transfer notification service, and stop it. */
class AbotBackgroundModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext) { "React context not ready" }

  override fun definition() = ModuleDefinition {
    Name("AbotBackground")

    /** Starts the service if needed, or updates its notification. progress: 0-100, or -1 for indeterminate. */
    Function("update") { title: String, text: String, progress: Int ->
      if (TransferService.running) {
        // Already in the foreground: repost the notification instead of restarting the
        // service, which Android 12+ may refuse while the app is in the background.
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(TransferService.NOTIFICATION_ID, TransferService.buildNotification(context, title, text, progress))
        return@Function true
      }
      val intent = Intent(context, TransferService::class.java).apply {
        action = TransferService.ACTION_UPDATE
        putExtra(TransferService.EXTRA_TITLE, title)
        putExtra(TransferService.EXTRA_TEXT, text)
        putExtra(TransferService.EXTRA_PROGRESS, progress)
      }
      try {
        ContextCompat.startForegroundService(context, intent)
        true
      } catch (e: Exception) {
        // Android 12+ refuses to start a foreground service from the background; the
        // transfer still runs while the app stays visible.
        false
      }
    }

    Function("stop") {
      val intent = Intent(context, TransferService::class.java).apply { action = TransferService.ACTION_STOP }
      try {
        context.startService(intent)
      } catch (_: Exception) {
        context.stopService(Intent(context, TransferService::class.java))
      }
      Unit
    }
  }
}
