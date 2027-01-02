# SGK Growth Partner — Android app

One app for BMS, PRM and IRM. It is a Trusted Web Activity: it opens `https://growthpartner.shrigurukeshavprojects.com/start`
full screen in the phone's own browser engine (Chrome). A website release reaches the app at once; a new app upload is
needed only when something in this folder changes.

| | |
|---|---|
| Package name | `com.shrigurukeshavprojects.growthpartner` (permanent once uploaded) |
| Android versions | 7.0 (API 24) and newer, targets Android 16 (API 36) |
| Permissions | Internet only. Camera and location are asked by the site, through Chrome, when a screen needs them |

## Build

Needs JDK 17+ and the Android SDK (`ANDROID_HOME`, platform 36).

1. Copy the upload key and `key.properties` into this folder (kept outside Git; both are ignored). `key.properties` has
   `storeFile`, `storePassword`, `keyAlias`, `keyPassword`.
2. For an update, raise `versionCode` (and `versionName`) in `app/build.gradle.kts`.
3. `./gradlew testDebugUnitTest` checks that the app starts and opens the right page
4. `./gradlew assembleRelease bundleRelease`
   - `app/build/outputs/bundle/release/app-release.aab` → upload to Google Play
   - `app/build/outputs/apk/release/app-release.apk` → install directly on a phone for testing

## The address bar and `assetlinks.json`

The app is full screen only when `apps/web/public/.well-known/assetlinks.json`, served by the live site, lists the key
the installed app is signed with. Otherwise it still works, but shows a browser address bar.

- The file lists the **upload key**, which signs the test APK built here.
- Google Play signs the store version with **its own key**. After the first upload, copy the SHA-256 fingerprint from
  Play Console (App integrity → App signing) and add it to `sha256_cert_fingerprints`, then deploy the website. Keep both.
