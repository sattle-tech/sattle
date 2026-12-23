# Native builds of the mobile app. `expo run:*` runs prebuild first if android/ or ios/
# is missing, then builds, installs and starts Metro. Pass extra flags through, e.g.
# `just android --device` or `just ios --device "My iPhone"`.

mobile := "apps/mobile"

default:
    @just --list

# Build and run on an Android emulator or connected device
android *args:
    cd {{mobile}} && npx expo run:android {{args}}

# Build and run on the iOS simulator or a connected device
ios *args: _xcode-27
    cd {{mobile}} && npx expo run:ios {{args}}

# Standalone install on a connected iPhone: a release build with the JS bundled in, so it
# runs without Metro, against the URLs in apps/mobile/.env. Metro's cache in the temp folder
# (metro-cache, metro-file-map-*) is cleared first, so a stale one can't ship old JS or old .env
# values. Asks which device unless one is named.
# Signed for the team in app.json (ios.appleTeamId), whose account Xcode must be signed in to.
# The Mac needs a development profile for the app and one for its widgets. Expo doesn't let xcodebuild
# make them: `just ios-release`, or a run on the iPhone from Xcode, does.
ios-install *args: _xcode-27
    rm -rf "${TMPDIR:-/tmp}"/metro-*
    cd {{mobile}} && npx expo run:ios --configuration Release --no-bundler --device {{args}}

# Signed release APK + AAB into dist-android/. KEYSTORE_BASE64="$(pbpaste)" just android-release
android-release:
    scripts/android-release.sh

# App Store build, uploaded to App Store Connect (TestFlight). UPLOAD=0 keeps the .ipa in dist-ios/;
# INTERNAL_ONLY=1 lets it reach internal TestFlight testers only, never external ones or the App Store.
# EXPO_PUBLIC_API_URL=https://… EXPO_PUBLIC_APP_URL=https://… just ios-release
ios-release:
    scripts/ios-release.sh

# iOS builds need Xcode 27 or later: Siri's App Intents (apps/mobile/app-intents) use the iOS 27
# SDK, and Expo 58's prebuilt modules are built with Xcode 27's Swift.
_xcode-27:
    #!/usr/bin/env bash
    found="$(xcodebuild -version 2>/dev/null | head -n1)"
    major="$(awk '{ split($2, v, "."); print v[1] }' <<< "$found")"
    [ "${major:-0}" -ge 27 ] || { echo "error: Xcode 27 or later is needed, found ${found:-no Xcode}" >&2; exit 1; }
