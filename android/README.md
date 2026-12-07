# Complant AI Android app

This folder contains the Android Trusted Web Activity project for Complant AI.

- Android application ID: `com.complant.ai`
- Minimum Android version: 7.0 (API 24)
- Target SDK: 36 (Android 16)
- Display name: Complant AI
- Start URL: https://mik-1-10yg.onrender.com/

## Build

The GitHub Actions workflow in `.github/workflows/android-play-store.yml` builds a debug APK. With the four upload-keystore secrets in the repository's Actions settings, it also creates a signed release Android App Bundle for Play Console.

See [PLAY_STORE_RELEASE.md](PLAY_STORE_RELEASE.md) for signing, Digital Asset Links and Play Console setup.
