package com.torwatch.mobile.updates

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * App updates ("TorWatchUpdates", src/lib/app-updates.ts). Android lets an
 * app hand a downloaded APK to the system installer, which asks once for
 * permission ("Install unknown apps") and then shows Install. The APK comes
 * from the GitHub release named in apps.json and must match its SHA-256;
 * Android itself refuses an APK signed with a different key.
 */
@CapacitorPlugin(name = "TorWatchUpdates")
class TorWatchUpdatesPlugin : Plugin() {

    private val worker = Executors.newSingleThreadExecutor()

    @PluginMethod
    fun openURL(call: PluginCall) {
        val url = call.getString("url")
        if (url.isNullOrBlank()) return call.reject("No address to open.")
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            call.resolve()
        } catch (error: Exception) {
            call.reject("Could not open $url.")
        }
    }

    @PluginMethod
    fun install(call: PluginCall) {
        val url = call.getString("url")
        val expected = call.getString("sha256")?.lowercase()
        if (url == null || !url.startsWith("https://") || expected == null || !Regex("^[0-9a-f]{64}$").matches(expected)) {
            return call.reject("This update has no valid download.")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            // One-time switch: Settings › Install unknown apps › TorWatch.
            val settings = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(settings)
            return call.reject("Allow TorWatch to install apps, then tap Try again.")
        }
        worker.execute {
            try {
                val apk = download(url, expected)
                val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apk)
                val intent = Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(intent)
                call.resolve()
            } catch (error: Exception) {
                call.reject(error.message ?: "The update could not be downloaded.")
            }
        }
    }

    private fun download(address: String, expected: String): File {
        val folder = File(context.cacheDir, "updates").apply { mkdirs() }
        folder.listFiles()?.forEach { it.delete() }
        val target = File(folder, "TorWatch-update.apk")
        val connection = (URL(address).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = true
            connectTimeout = 20_000
            readTimeout = 60_000
        }
        try {
            if (connection.responseCode != 200) throw IllegalStateException("Download failed (${connection.responseCode}).")
            val total = connection.contentLengthLong
            val digest = MessageDigest.getInstance("SHA-256")
            var received = 0L
            var lastPercent = -1
            connection.inputStream.use { input ->
                target.outputStream().use { output ->
                    val buffer = ByteArray(256 * 1024)
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        output.write(buffer, 0, read)
                        digest.update(buffer, 0, read)
                        received += read
                        if (total > 0) {
                            val percent = (received * 100 / total).toInt()
                            if (percent != lastPercent) {
                                lastPercent = percent
                                notifyListeners("progress", JSObject().put("percent", percent))
                            }
                        }
                    }
                }
            }
            val actual = digest.digest().joinToString("") { "%02x".format(it) }
            if (actual != expected) {
                target.delete()
                throw IllegalStateException("The download was damaged. Try again.")
            }
            return target
        } finally {
            connection.disconnect()
        }
    }
}
