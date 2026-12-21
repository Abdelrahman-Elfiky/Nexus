package app.nexus.nexus_mobile

import io.flutter.embedding.android.FlutterActivity

class MainActivity : FlutterActivity() {
    // Back on Home leaves the app in the background, so reopening it keeps favorites and filters.
    override fun popSystemNavigator(): Boolean {
        moveTaskToBack(true)
        return true
    }
}
