import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// Release signing: credentials come ONLY from the untracked android/key.properties (see docs/ANDROID-RELEASE.md). Nothing here is a secret, and a release
// build never falls back to the debug key: without a complete key.properties and an existing keystore the build stops with an explanation (see the task graph check below).
val keyPropertiesFile = rootProject.file("key.properties")
val keyProperties = Properties().apply { if (keyPropertiesFile.isFile) keyPropertiesFile.inputStream().use { load(it) } }
val requiredSigningKeys = listOf("storeFile", "storePassword", "keyAlias", "keyPassword")
val missingSigningKeys = requiredSigningKeys.filter { keyProperties.getProperty(it).isNullOrBlank() }
val releaseKeystore: File? = keyProperties.getProperty("storeFile")?.takeIf { it.isNotBlank() }?.let { name -> file(name) }

android {
    namespace = "app.nexus.nexus_mobile"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "app.nexus.nexus_mobile"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        create("release") {
            if (missingSigningKeys.isEmpty() && releaseKeystore != null) {
                storeFile = releaseKeystore
                storePassword = keyProperties.getProperty("storePassword")
                keyAlias = keyProperties.getProperty("keyAlias")
                keyPassword = keyProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName("release")
        }
    }
}

// A release build needs real signing credentials. This runs only when a release artifact is requested, so debug builds, tests and `flutter analyze` are unaffected.
gradle.taskGraph.whenReady {
    val wantsRelease = allTasks.any { Regex("^(assemble|bundle|package|sign|validateSigning)Release$").matches(it.name) }
    if (wantsRelease) {
        val problem = when {
            !keyPropertiesFile.isFile -> "android/key.properties was not found."
            missingSigningKeys.isNotEmpty() -> "android/key.properties is missing: " + missingSigningKeys.joinToString(", ") + "."
            releaseKeystore == null || !releaseKeystore.isFile -> "the keystore named by storeFile in android/key.properties does not exist."
            else -> null
        }
        if (problem != null) {
            throw GradleException(
                "Release signing is not configured: " + problem + " A release build never uses the debug key. " +
                    "Create your own keystore and android/key.properties as described in docs/ANDROID-RELEASE.md (the file is git-ignored), then build again.",
            )
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
