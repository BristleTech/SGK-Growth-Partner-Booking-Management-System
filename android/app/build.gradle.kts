import java.util.Properties

plugins {
    id("com.android.application")
}

// The live site this app opens. Google's "asset links" file on this same host must list the app's signing key.
val siteHost = "growthpartner.shrigurukeshavprojects.com"

// Upload key: android/key.properties (never in Git). Without it, release builds are left unsigned.
val keyFile = rootProject.file("key.properties")
val key = Properties().apply { if (keyFile.exists()) keyFile.inputStream().use { load(it) } }

android {
    namespace = "com.shrigurukeshavprojects.growthpartner"
    compileSdk = 36

    defaultConfig {
        // PERMANENT once uploaded to Google Play: never change it.
        applicationId = "com.shrigurukeshavprojects.growthpartner"
        minSdk = 24
        targetSdk = 36
        // Every upload to Google Play needs a higher versionCode.
        versionCode = 2
        versionName = "1.0.1"
        manifestPlaceholders["siteHost"] = siteHost
        resValue("string", "launch_url", "https://$siteHost/start")
        resValue(
            "string", "asset_statements",
            """[{\"relation\":[\"delegate_permission/common.handle_all_urls\"],\"target\":{\"namespace\":\"web\",\"site\":\"https://$siteHost\"}}]""",
        )
    }

    signingConfigs {
        if (keyFile.exists()) create("upload") {
            storeFile = rootProject.file(key.getProperty("storeFile"))
            storePassword = key.getProperty("storePassword")
            keyAlias = key.getProperty("keyAlias")
            keyPassword = key.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("upload")
        }
    }

    testOptions { unitTests.isIncludeAndroidResources = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.8.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.16")
}
