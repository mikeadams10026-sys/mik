# Complant AI — Google Play release setup

## Android project

- Display name: Complant AI
- Developer/brand: Complant Technologies
- Android package ID: `com.complant.ai`
- Version: 1.0.0 (version code 1)
- Target and compile SDK: 36 (Android 16); minimum supported Android version: Android 7.0 / API 24
- App URL: https://mik-1-10yg.onrender.com/
- Privacy policy URL: https://mik-1-10yg.onrender.com/privacy.html

The Android project is a Trusted Web Activity (TWA) using Google's Android Browser Helper 2.8.0. It opens the existing Complant AI progressive web app. The Android app declares its relationship to the website; the website-side Digital Asset Links statement still needs the Play App Signing certificate after Play Console creates it. The app website must remain available over HTTPS. The Android launcher icon and brand colors are included in this repository.

## Build automation

The GitHub Actions workflow `.github/workflows/android-play-store.yml` builds a debug APK on each Android project change and on manual runs. It also builds a signed release Android App Bundle (.aab) when all four signing secrets are configured:

- `ANDROID_KEYSTORE_BASE64`: base64-encoded upload keystore file
- `ANDROID_KEYSTORE_PASSWORD`: keystore password
- `ANDROID_KEY_ALIAS`: upload key alias
- `ANDROID_KEY_PASSWORD`: upload key password

Create and keep the upload keystore in a safe place. Never commit the keystore or its passwords to the repository. Add the four values in GitHub: repository Settings → Secrets and variables → Actions → New repository secret. The workflow reads them only during the release build and deletes its temporary keystore file after the job.

For an upload keystore, use a secure computer and run:

```bash
keytool -genkeypair -v -keystore complant-ai-upload.jks -keyalg RSA -keysize 2048 -validity 10000 -alias complant-ai-upload
base64 -w 0 complant-ai-upload.jks
```

Keep the original `.jks` file and all passwords backed up securely. The base64 output is the value for `ANDROID_KEYSTORE_BASE64`.

## Trusted Web Activity verification

For the app to open in the full-screen Trusted Web Activity experience, publish a Digital Asset Links file at:

`https://mik-1-10yg.onrender.com/.well-known/assetlinks.json`

It must contain the Android package name `com.complant.ai` and the SHA-256 fingerprint of the **Play App Signing certificate** shown by Play Console under App integrity. Do not use a guessed fingerprint or the upload-key fingerprint if Play App Signing shows a different certificate. Add the verified JSON file under `public/.well-known/assetlinks.json` and redeploy the web service. Until the domain and app signing certificate are associated, Android may open the site in a browser custom tab instead of trusted full-screen mode.

## Google Play Console tasks

1. Register a Google Play developer account and complete identity/contact verification.
2. Create the app named **Complant AI** and use package ID `com.complant.ai`.
3. Upload the signed `.aab` artifact from the GitHub Actions run.
4. Enroll in Play App Signing and copy its SHA-256 certificate fingerprint into the Digital Asset Links file described above.
5. Complete the store listing, app icon, feature graphic, phone screenshots, support contact, privacy policy, Data safety form, content rating, target audience and app access declarations.
6. For a new personal developer account created after November 13, 2023, complete the required closed test with at least 12 opted-in testers continuously for 14 days and apply for production access. Organization accounts have different verification steps; follow the requirements displayed in Play Console.
7. Complete all required declarations and testing, then submit the app for review.

## Listing draft

**Short description:** Your AI assistant for chat, creativity, files and everyday work.

**Full description:**

Complant AI by Complant Technologies is an AI assistant for asking questions, exploring ideas and getting practical help. Use it to chat, work with supported files, create images and video clips where the relevant services are enabled, and access productivity tools.

Complant AI is designed around a simple, mobile-friendly experience with a chat workspace, voice features and creative tools. Some features depend on internet access and may use third-party AI or payment providers. Media generation and paid features may incur charges displayed in the app.

**Suggested category:** Productivity.

## Release status

This repository contains the Android project and automated build workflow. A Play Store listing is not live until a developer account, signing key, store listing assets, required declarations and Google review are completed.
