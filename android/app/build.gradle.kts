import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

/** Configuración de la instalación: timbre.properties (fuera del repositorio), -P o variables de entorno. */
val local = Properties().apply {
    val file = rootProject.file("timbre.properties")
    if (file.exists()) file.inputStream().use(::load)
}
fun setting(name: String): String? =
    (findProperty("timbre.$name") as String?) ?: local.getProperty(name) ?: System.getenv("TIMBRE_" + name.uppercase().replace('.', '_'))

val appVersionCode = setting("versionCode")?.toInt() ?: 1
val appVersionName = setting("versionName") ?: "1.0.0"

android {
    namespace = "uy.timbre"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "uy.timbre"
        minSdk = 26
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersionName
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
        // Datos públicos del proyecto Firebase (los mismos de google-services.json).
        for (key in listOf("projectId", "appId", "apiKey", "senderId")) {
            buildConfigField("String", "FIREBASE_" + key.replace(Regex("([A-Z])"), "_$1").uppercase(), "\"${setting("firebase.$key").orEmpty()}\"")
        }
    }

    signingConfigs {
        create("release") {
            setting("keystore.file")?.let {
                storeFile = rootProject.file(it)
                storePassword = setting("keystore.password")
                keyAlias = setting("keystore.alias") ?: "timbre"
                keyPassword = setting("keystore.keyPassword") ?: setting("keystore.password")
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
            ndk { abiFilters += "x86_64" } // emulador
            buildConfigField("String", "BASE_URL", "\"${setting("url.debug") ?: "http://localhost:3000"}\"")
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName("release").takeIf { it.storeFile != null }
            buildConfigField("String", "BASE_URL", "\"${setting("url.release") ?: "https://timbre.invalid"}\"")
        }
        create("staging") {
            initWith(getByName("release"))
            applicationIdSuffix = ".staging"
            versionNameSuffix = "-staging"
            buildConfigField("String", "BASE_URL", "\"${setting("url.staging") ?: "https://timbre.invalid"}\"")
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    testOptions.unitTests.isIncludeAndroidResources = true
    packaging.resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    debugImplementation(libs.compose.ui.tooling)
    implementation(libs.activity.compose)
    implementation(libs.core.ktx)
    implementation(libs.core.telecom)
    implementation(libs.lifecycle.compose)
    implementation(libs.lifecycle.process)
    implementation(libs.work)
    implementation(libs.firebase.messaging)
    implementation(libs.play.location)
    implementation(libs.play.code.scanner)
    implementation(libs.okhttp)
    implementation(libs.serialization.json)
    implementation(libs.coroutines.android)
    implementation(libs.coroutines.play)
    implementation(libs.webrtc)
    implementation(libs.osmdroid)
    implementation(libs.zxing)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.coroutines.test)
    testImplementation(libs.okhttp.mockwebserver)
}
