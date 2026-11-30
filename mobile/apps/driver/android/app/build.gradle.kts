import java.util.Properties
import org.gradle.api.GradleException

plugins {
    id("com.android.application")
    id("kotlin-android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
    id("com.google.gms.google-services")
}

val keystoreProperties = Properties()
val keystorePropertiesFile = rootProject.file("key.properties")
if (keystorePropertiesFile.exists()) {
    keystorePropertiesFile.inputStream().use { keystoreProperties.load(it) }
}
val hasReleaseKeystore =
    keystorePropertiesFile.exists() &&
        !keystoreProperties.getProperty("storeFile").isNullOrBlank() &&
        !keystoreProperties.getProperty("storePassword").isNullOrBlank() &&
        !keystoreProperties.getProperty("keyAlias").isNullOrBlank() &&
        !keystoreProperties.getProperty("keyPassword").isNullOrBlank()

android {
    namespace = "com.canride.driver"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = "28.2.13676358"

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }



    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.canride.driver"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = maxOf(flutter.minSdkVersion, 23)
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
        // Maps SDK for Android — set GOOGLE_MAPS_API_KEY in android/maps.properties
        // (gitignored; Flutter overwrites local.properties) or the environment.
        // Enable "Maps SDK for Android" on the key; restrict by package
        // com.canride.driver + SHA-1. Server/IP or browser/referrer-only
        // keys will not paint map tiles.
        fun loadProps(fileName: String): Properties {
            val props = Properties()
            val file = rootProject.file(fileName)
            if (file.exists()) {
                file.inputStream().use { props.load(it) }
            }
            return props
        }
        val mapsProps = loadProps("maps.properties")
        val localProps = loadProps("local.properties")
        val defaultMapsKey = "AIzaSyA5c2U6QUncB6IHt4Qmuem8fLdN4AgfYBE"
        val resolvedMapsKey =
            mapsProps.getProperty("GOOGLE_MAPS_API_KEY_ANDROID")
                ?: mapsProps.getProperty("GOOGLE_MAPS_API_KEY")
                ?: localProps.getProperty("GOOGLE_MAPS_API_KEY_ANDROID")
                ?: localProps.getProperty("GOOGLE_MAPS_API_KEY")
                ?: (project.findProperty("GOOGLE_MAPS_API_KEY_ANDROID") as String?)
                ?: (project.findProperty("GOOGLE_MAPS_API_KEY") as String?)
                ?: System.getenv("GOOGLE_MAPS_API_KEY_ANDROID")
                ?: System.getenv("GOOGLE_MAPS_API_KEY")
                ?: defaultMapsKey
        manifestPlaceholders["GOOGLE_MAPS_API_KEY"] =
            if (resolvedMapsKey.trim().isNotEmpty()) resolvedMapsKey.trim() else defaultMapsKey
    }

    signingConfigs {
        if (hasReleaseKeystore) {
            create("release") {
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
                storeFile = rootProject.file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("storePassword")
            }
        }
    }

    buildTypes {
        release {
            if (hasReleaseKeystore) {
                signingConfig = signingConfigs.getByName("release")
            } else if (gradle.startParameter.taskNames.any { it.contains("bundleRelease", ignoreCase = true) }) {
                throw GradleException("Missing android/key.properties for Play Store bundleRelease signing.")
            } else {
                signingConfig = signingConfigs.getByName("debug")
            }
        }
    }

    lint {
        checkReleaseBuilds = false
        abortOnError = false
    }
}

flutter {
    source = "../.."
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_11)
    }
}

