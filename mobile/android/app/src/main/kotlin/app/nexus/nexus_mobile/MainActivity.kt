package app.nexus.nexus_mobile

import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.provider.OpenableColumns
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Platform side of the sign-in: the system browser, the redirect back into the app, and a vault whose key lives in the Android Keystore
 * (hardware-backed where the device has it) and never leaves it. No plugin, no dependency.
 */
class MainActivity : FlutterActivity() {
    private var channel: MethodChannel? = null
    private var pendingRedirect: String? = null
    private var pendingPick: MethodChannel.Result? = null

    // Back on Home leaves the app in the background, so reopening it keeps favorites and filters.
    override fun popSystemNavigator(): Boolean {
        moveTaskToBack(true)
        return true
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val ch = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CHANNEL)
        channel = ch
        remember(intent)
        ch.setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "pickCsv" -> pickCsv(result)
                    "open" -> result.success(openBrowser(call.argument<String>("url")))
                    "takeRedirect" -> { result.success(pendingRedirect); pendingRedirect = null }
                    "vaultRead" -> result.success(vaultRead(slot(call.argument<String>("slot"))))
                    "vaultWrite" -> { vaultWrite(slot(call.argument<String>("slot")), call.argument<String>("value") ?: ""); result.success(null) }
                    "vaultClear" -> { prefs().edit().remove(slot(call.argument<String>("slot"))).commit(); result.success(null) }
                    else -> result.notImplemented()
                }
            } catch (e: Exception) {
                result.error("auth_platform", "The secure store or browser is not available.", null)
            }
        }
    }

    /** The person chooses a file in the system picker; the app only gets what they pick, read once into memory (capped) and never copied. */
    private fun pickCsv(result: MethodChannel.Result) {
        if (pendingPick != null) { result.error("busy", "A file is already being chosen.", null); return }
        pendingPick = result
        val i = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("text/csv", "text/comma-separated-values", "text/plain", "application/csv", "application/vnd.ms-excel"))
        startActivityForResult(i, PICK_CODE)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != PICK_CODE) return
        val r = pendingPick ?: return
        pendingPick = null
        val uri = data?.data
        if (resultCode != RESULT_OK || uri == null) { r.success(null); return }
        try {
            var name = "data.csv"
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) name = c.getString(0) ?: name }
            val out = java.io.ByteArrayOutputStream()
            contentResolver.openInputStream(uri)?.use { s ->
                val buf = ByteArray(8192)
                while (true) {
                    val n = s.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    if (out.size() > MAX_PICK_BYTES) { r.error("too_large", "too large", null); return }
                }
            } ?: run { r.error("pick_failed", "unreadable", null); return }
            r.success(mapOf("name" to name, "bytes" to out.toByteArray()))
        } catch (e: Exception) {
            r.error("pick_failed", "unreadable", null)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        remember(intent)
        // Push it if Dart is listening; it also stays pending until Dart takes it, so a cold start never loses it.
        pendingRedirect?.let { channel?.invokeMethod("redirect", it) }
    }

    private fun remember(intent: Intent?) {
        val data: Uri? = intent?.data
        if (intent?.action == Intent.ACTION_VIEW && data != null && data.scheme == REDIRECT_SCHEME && data.host == REDIRECT_HOST) {
            pendingRedirect = data.toString()
        }
    }

    /** Only https pages, and only in the person's own browser, never a WebView: the app cannot see what is typed there. */
    private fun openBrowser(url: String?): Boolean {
        val uri = url?.let { Uri.parse(it) } ?: return false
        if (uri.scheme != "https") return false
        startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return true
    }

    private fun prefs(): SharedPreferences = getSharedPreferences("nexus_auth_vault", MODE_PRIVATE)
    private fun slot(s: String?): String = if (s != null && Regex("^[A-Za-z0-9._]{1,48}$").matches(s)) s else throw IllegalArgumentException("slot")

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    private fun vaultWrite(slot: String, value: String) {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        c.updateAAD(slot.toByteArray())
        val ct = c.doFinal(value.toByteArray(Charsets.UTF_8))
        val packed = Base64.encodeToString(c.iv + ct, Base64.NO_WRAP)
        // commit(): the credentials are on disk before the app says "signed in", so killing the app a moment later cannot lose them.
        if (!prefs().edit().putString(slot, packed).commit()) throw IllegalStateException("vault write failed")
    }

    private fun vaultRead(slot: String): String? {
        val packed = prefs().getString(slot, null) ?: return null
        return try {
            val raw = Base64.decode(packed, Base64.NO_WRAP)
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, 12))
            c.updateAAD(slot.toByteArray())
            String(c.doFinal(raw, 12, raw.size - 12), Charsets.UTF_8)
        } catch (e: Exception) {
            prefs().edit().remove(slot).apply() // undecryptable (key lost or data altered): gone, as if never stored
            null
        }
    }

    companion object {
        const val CHANNEL = "app.nexus.nexus_mobile/auth"
        const val REDIRECT_SCHEME = "app.nexus.mobile"
        const val REDIRECT_HOST = "oauth2redirect"
        const val KEY_ALIAS = "nexus_auth_vault_v1"
        const val PICK_CODE = 7301
        const val MAX_PICK_BYTES = 2 * 1024 * 1024
    }
}
