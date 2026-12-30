// Nothing but Android itself: no libraries, so the app is small and there's nothing to start before it.
plugins { id("com.android.application") }

val version = rootDir.resolve("../version.xcconfig").readText().substringAfter("MARKETING_VERSION = ").trim() // 1.2.3, the iPhone app's too

android {
    namespace = "org.pokepon.stats"
    compileSdk = 37
    defaultConfig {
        applicationId = "org.pokepon.stats"
        minSdk = 26
        targetSdk = 37
        versionName = version
        versionCode = version.split(".").map(String::toInt).fold(0) { code, part -> code * 1000 + part }
        // Another collector: -Phome=http://127.0.0.1:8094
        buildConfigField("String", "HOME", "\"${providers.gradleProperty("home").getOrElse("https://stats.pokepon.org")}\"")
    }
    buildFeatures { buildConfig = true }
    // The same key every time, or a phone won't take an update. It's kept outside the repo (README).
    val keys = System.getenv("GAME_STATS_KEYSTORE")
    signingConfigs {
        if (keys != null) create("release") {
            storeFile = file(keys)
            storePassword = System.getenv("GAME_STATS_KEYSTORE_PASSWORD")
            keyAlias = "game-stats"
            keyPassword = System.getenv("GAME_STATS_KEYSTORE_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    lint { warningsAsErrors = true; disable += setOf("GradleDependency", "AndroidGradlePluginVersion", "OldTargetApi", "NewerVersionAvailable", "ObsoleteSdkInt") }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517") // (a computer has no Android to bring it)
}

/** The dashboard's own files (../../site), so the app opens before it has ever been online */
abstract class BundleSite : DefaultTask() {
    @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE) abstract val from: ConfigurableFileCollection
    @get:OutputDirectory abstract val out: DirectoryProperty
    @get:Inject abstract val files: FileSystemOperations

    @TaskAction fun copy() {
        files.sync {
            from(this@BundleSite.from.files.filter { it.name.substringAfterLast('.') == "html" || it.name == "page.js" }) { into("site") }
            from(this@BundleSite.from.files.filter { it.parentFile.name == "assets" }) { into("site/assets") }
            from(this@BundleSite.from.files.filter { it.name.endsWith(".ttf") }) { into("font") }
            into(out)
        }
    }
}
val bundleSite = tasks.register<BundleSite>("bundleSite") {
    from.from(rootDir.resolve("../../site/index.html"), rootDir.resolve("../page.js"), fileTree(rootDir.resolve("../../site/assets")), fileTree(rootDir.resolve("../font")) { include("*.ttf") })
}
androidComponents { onVariants { it.sources.assets?.addGeneratedSourceDirectory(bundleSite, BundleSite::out) } }
