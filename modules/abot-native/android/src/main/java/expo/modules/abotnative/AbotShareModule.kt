package expo.modules.abotnative

import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import androidx.core.content.IntentCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.FileInputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.channels.FileChannel

/**
 * Share-sheet target: hands files shared from other apps (ACTION_SEND /
 * ACTION_SEND_MULTIPLE) to JS, and reads them by byte range.
 *
 * expo-file-system can't open a handle on a plain content:// share URI (only
 * on picker/SAF documents), so reads go through ContentResolver here. Reads
 * use the file descriptor's channel at an absolute position when the provider
 * gives one, so several receivers can pull different chunks; providers that
 * only stream fall back to a forward-only stream reopened on a backwards seek.
 */
class AbotShareModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext) { "React context not ready" }

  private class Source(val pfd: ParcelFileDescriptor?, val channel: FileChannel?) {
    var stream: InputStream? = null
    var streamPos = 0L
  }

  private val sources = HashMap<String, Source>()

  override fun definition() = ModuleDefinition {
    Name("AbotShare")
    Events("onShare")

    /** Files from the intent that launched the app, once; later calls return []. */
    Function("takeSharedFiles") {
      val activity = appContext.currentActivity ?: return@Function emptyList<Map<String, Any>>()
      take(activity.intent)
    }

    OnNewIntent { intent ->
      val files = take(intent)
      if (files.isNotEmpty()) sendEvent("onShare", mapOf("files" to files))
    }

    AsyncFunction("read") { uri: String, offset: Double, length: Int ->
      read(uri, offset.toLong(), length)
    }

    Function("release") { uri: String ->
      synchronized(sources) { sources.remove(uri) }?.let(::closeSource)
      Unit
    }

    OnDestroy {
      synchronized(sources) {
        sources.values.forEach(::closeSource)
        sources.clear()
      }
    }
  }

  private fun take(intent: Intent?): List<Map<String, Any>> {
    if (intent == null) return emptyList()
    val uris: List<Uri> = when (intent.action) {
      Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
      Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java) ?: emptyList()
      else -> return emptyList()
    }
    // Consume it so a config change or JS reload doesn't add the same files again.
    intent.action = Intent.ACTION_MAIN
    intent.removeExtra(Intent.EXTRA_STREAM)
    return uris.mapNotNull(::describe)
  }

  private fun describe(uri: Uri): Map<String, Any>? = try {
    var name: String? = null
    var size = -1L
    context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
      if (c.moveToFirst()) {
        val ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        val si = c.getColumnIndex(OpenableColumns.SIZE)
        if (ni >= 0 && !c.isNull(ni)) name = c.getString(ni)
        if (si >= 0 && !c.isNull(si)) size = c.getLong(si)
      }
    }
    if (size < 0) {
      size = context.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } ?: -1L
    }
    if (size < 0) null // Can't send what we can't measure: the receiver needs the size up front.
    else mapOf(
      "uri" to uri.toString(),
      "name" to (name ?: uri.lastPathSegment ?: "file"),
      "size" to size.toDouble(),
      "type" to (context.contentResolver.getType(uri) ?: ""),
    )
  } catch (_: Exception) {
    null
  }

  private fun source(uri: String): Source = synchronized(sources) {
    sources.getOrPut(uri) {
      val pfd = try {
        context.contentResolver.openFileDescriptor(Uri.parse(uri), "r")
      } catch (_: Exception) {
        null
      }
      val channel = pfd?.let { FileInputStream(it.fileDescriptor).channel }
      Source(pfd, channel)
    }
  }

  private fun read(uri: String, offset: Long, length: Int): ByteArray {
    val src = source(uri)
    val out = ByteArray(length)
    var got = 0
    val channel = src.channel
    if (channel != null) {
      val buf = ByteBuffer.wrap(out)
      while (got < length) {
        val n = channel.read(buf, offset + got)
        if (n <= 0) break
        got += n
      }
    } else {
      synchronized(src) {
        if (src.stream == null || src.streamPos > offset) {
          src.stream?.close()
          src.stream = context.contentResolver.openInputStream(Uri.parse(uri))
            ?: throw IllegalStateException("Can't open $uri")
          src.streamPos = 0
        }
        val s = src.stream!!
        while (src.streamPos < offset) {
          val skipped = s.skip(offset - src.streamPos)
          if (skipped <= 0) break
          src.streamPos += skipped
        }
        while (got < length) {
          val n = s.read(out, got, length - got)
          if (n <= 0) break
          got += n
        }
        src.streamPos += got
      }
    }
    return if (got == length) out else out.copyOf(got)
  }

  private fun closeSource(s: Source) {
    try {
      s.stream?.close()
      s.channel?.close()
      s.pfd?.close()
    } catch (_: Exception) {
      // Already closed.
    }
  }
}
