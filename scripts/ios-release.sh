#!/usr/bin/env bash
# Build the iOS app for the App Store and upload it to App Store Connect, where it shows up in
# TestFlight and can be sent for review. Runs on a Mac with Xcode and CocoaPods; the iOS release
# workflow runs it too.
#
#   EXPO_PUBLIC_API_URL=https://… EXPO_PUBLIC_APP_URL=https://… scripts/ios-release.sh
#
# Inputs:
#
#   EXPO_PUBLIC_API_URL / EXPO_PUBLIC_APP_URL                required, as https://<host>, no path
#   VERSION_NAME          shown on the App Store   (default: the newest vX.Y.Z tag, else package.json)
#   BUILD_NUMBER          must rise with every upload                (default: minutes since 1970)
#   UPLOAD                0 exports the .ipa into dist-ios/ instead of uploading     (default: 1)
#   INTERNAL_ONLY         1 marks the build for internal TestFlight testers only: App Store Connect
#                         won't let it reach external testers or the App Store          (default: 0)
#   PROVISIONING_PROFILE  name or UUID of an installed App Store profile. Signs by hand as Apple
#                         Distribution with it. Unset, Xcode signs by itself through the account
#                         signed in under Xcode > Settings > Accounts, making what it needs.
#   WIDGETS_PROVISIONING_PROFILE
#                         the same for the Home Screen widgets, which iOS wants signed with a
#                         profile of their own. Given PROVISIONING_PROFILE and not this, the app is
#                         built without them.
#   ASC_KEY_ID / ASC_ISSUER_ID / ASC_KEY_PATH
#                         an App Store Connect API key (.p8). Used for signing and uploading in
#                         place of the Xcode account; a machine with none, like CI, needs one.
#
# Output lands in dist-ios/: the archive always, which Xcode's Organizer can open to upload by
# hand if the upload fails, and the .ipa with UPLOAD=0.
#
# It deletes and regenerates apps/mobile/ios, so build nothing else from there while it runs:
# Xcode or `just ios` working in the same folder pulls files out from under the archive.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"
OUT="$ROOT/dist-ios"

die() { echo "error: $*" >&2; exit 1; }

# --- inputs -------------------------------------------------------------------------------

command -v xcodebuild > /dev/null || die 'xcodebuild not found: install Xcode'
command -v pod > /dev/null || die 'CocoaPods not found: brew install cocoapods'
# Siri's App Intents (apps/mobile/app-intents) use the iOS 27 SDK, and Expo 58's prebuilt modules
# are built with Xcode 27's Swift.
XCODE_MAJOR="$(xcodebuild -version | awk 'NR == 1 { split($2, v, "."); print v[1] }')"
[ "${XCODE_MAJOR:-0}" -ge 27 ] || die "Xcode 27 or later is needed, found $(xcodebuild -version | head -n1)"

# As in the Android release: nothing here names a host.
for name in EXPO_PUBLIC_API_URL EXPO_PUBLIC_APP_URL; do
  [ -n "${!name:-}" ] || die "set $name to https://<host>"
  [[ "${!name}" =~ ^https://[^/[:space:]]+$ ]] || die "$name must be https://<host>, with no path, no trailing slash and no whitespace, got '${!name}'"
done
export EXPO_PUBLIC_API_URL EXPO_PUBLIC_APP_URL

# Expanded as ${ASC_KEY[@]+"${ASC_KEY[@]}"}: macOS's own bash 3.2 calls an empty array unbound under set -u.
ASC_KEY=()
if [ -n "${ASC_KEY_ID:-}${ASC_ISSUER_ID:-}${ASC_KEY_PATH:-}" ]; then
  [ -n "${ASC_KEY_ID:-}" ] && [ -n "${ASC_ISSUER_ID:-}" ] && [ -n "${ASC_KEY_PATH:-}" ] \
    || die 'an App Store Connect key needs all three of ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH'
  [ -f "$ASC_KEY_PATH" ] || die "no key file at ASC_KEY_PATH ($ASC_KEY_PATH)"
  ASC_KEY=(-authenticationKeyPath "$ASC_KEY_PATH" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
fi

# Releases are tags only (see android-release.yml), so the newest tag is the current version.
LATEST_TAG="$(git -C "$ROOT" tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | head -n1)"
VERSION_NAME="${VERSION_NAME:-${LATEST_TAG#v}}"
VERSION_NAME="${VERSION_NAME:-$(node -p "require('$MOBILE/package.json').version")}"
[[ "$VERSION_NAME" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "VERSION_NAME must be X.Y.Z, got '$VERSION_NAME'"
# App Store Connect turns away a build number it has had for this version. Minutes since 1970 keep
# rising, and the Android release uses the same clock for its version code.
BUILD_NUMBER="${BUILD_NUMBER:-$(( $(date +%s) / 60 ))}"
[[ "$BUILD_NUMBER" =~ ^[0-9]+$ ]] || die "BUILD_NUMBER must be a number, got '$BUILD_NUMBER'"
UPLOAD="${UPLOAD:-1}"
INTERNAL_ONLY="${INTERNAL_ONLY:-0}"
[[ "$INTERNAL_ONLY" =~ ^[01]$ ]] || die "INTERNAL_ONLY must be 0 or 1, got '$INTERNAL_ONLY'"
BUNDLE_ID="$(node -p "require('$MOBILE/app.json').expo.ios.bundleIdentifier")"
# prebuild signs the project for this team too.
TEAM_ID="$(node -p "require('$MOBILE/app.json').expo.ios.appleTeamId")"

# Signed by hand, the widgets need their own profile. With only the app's they would stop the
# archive, so they are left out of the project (plugins/withIosWidgets) and the app goes out as it is.
WIDGETS=1
if [ -n "${WIDGETS_PROVISIONING_PROFILE:-}" ]; then
  [ -n "${PROVISIONING_PROFILE:-}" ] || die 'WIDGETS_PROVISIONING_PROFILE needs PROVISIONING_PROFILE too: the app and its widgets are signed the same way'
elif [ -n "${PROVISIONING_PROFILE:-}" ]; then
  WIDGETS=0
fi
export SATTLE_IOS_WIDGETS="$WIDGETS"

export EXPO_PUBLIC_USE_MOCK=false
# What the app says it is when it reports how it's used (apps/mobile/src/analytics).
export EXPO_PUBLIC_APP_VERSION="$VERSION_NAME"

# --- project ------------------------------------------------------------------------------

WORK="$(mktemp -d -t sattle-ios)"
# prebuild rewrites the android/ios scripts in package.json; put them back afterwards.
cp "$MOBILE/package.json" "$WORK/package.json"
trap 'mv -f "$WORK/package.json" "$MOBILE/package.json"; rm -rf "$WORK"' EXIT

echo "Building v$VERSION_NAME ($BUILD_NUMBER) against $EXPO_PUBLIC_API_URL$([ "$INTERNAL_ONLY" = 1 ] && echo ', for internal testers only')"
[ "$WIDGETS" = 1 ] || echo "It won't have the Home Screen widgets: there is no WIDGETS_PROVISIONING_PROFILE to sign them with"

# --clean regenerates ios/ from app.json and the plugins, so stale native files from an older
# config can't end up in a release. It installs the pods too.
(cd "$MOBILE" && CI=1 npx expo prebuild --platform ios --clean)

WORKSPACE="$(ls -d "$MOBILE"/ios/*.xcworkspace | head -n1)"
SCHEME="$(basename "$WORKSPACE" .xcworkspace)"
# prebuild writes app.json's version into Info.plist as plain values, so they are set here. The
# widgets have an Info.plist of their own, and App Store Connect wants the same version in both.
PLISTS=("$MOBILE/ios/$SCHEME/Info.plist")
[ "$WIDGETS" = 0 ] || PLISTS+=("$MOBILE/ios/SattleWidgets/Info.plist")
for plist in "${PLISTS[@]}"; do
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION_NAME" -c "Set :CFBundleVersion $BUILD_NUMBER" "$plist"
done

# --- archive ------------------------------------------------------------------------------

if [ -n "${PROVISIONING_PROFILE:-}" ]; then
  # Read by the app and widget targets alone (plugins/withIosReleaseSigning and withIosWidgets).
  SIGN_ARCHIVE=(SATTLE_CODE_SIGN_STYLE=Manual 'SATTLE_CODE_SIGN_IDENTITY=Apple Distribution' "SATTLE_PROVISIONING_PROFILE=$PROVISIONING_PROFILE")
  PROFILES="<key>$BUNDLE_ID</key><string>$PROVISIONING_PROFILE</string>"
  if [ "$WIDGETS" = 1 ]; then
    SIGN_ARCHIVE+=("SATTLE_WIDGETS_PROVISIONING_PROFILE=$WIDGETS_PROVISIONING_PROFILE")
    PROFILES+="<key>$BUNDLE_ID.widgets</key><string>$WIDGETS_PROVISIONING_PROFILE</string>"
  fi
  SIGN_EXPORT=(${ASC_KEY[@]+"${ASC_KEY[@]}"})
  EXPORT_SIGNING="<key>signingStyle</key><string>manual</string>
  <key>signingCertificate</key><string>Apple Distribution</string>
  <key>provisioningProfiles</key><dict>$PROFILES</dict>"
else
  SIGN_ARCHIVE=(-allowProvisioningUpdates ${ASC_KEY[@]+"${ASC_KEY[@]}"})
  SIGN_EXPORT=(-allowProvisioningUpdates ${ASC_KEY[@]+"${ASC_KEY[@]}"})
  EXPORT_SIGNING="<key>signingStyle</key><string>automatic</string>"
fi

mkdir -p "$OUT"
NAME="sattle-$VERSION_NAME-$BUILD_NUMBER"
ARCHIVE="$OUT/$NAME.xcarchive"
rm -rf "$ARCHIVE"

# DerivedData of its own, shared with no dev build or open Xcode: the shared one remembers the
# ios/ that prebuild just replaced, and fails with "failed to find blueprint corresponding to PIF
# GUID" on the new project's ids. It goes with $WORK at the end.
xcodebuild archive -quiet \
  -workspace "$WORKSPACE" -scheme "$SCHEME" -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$ARCHIVE" -derivedDataPath "$WORK/DerivedData" \
  "${SIGN_ARCHIVE[@]}"

# An app without its widgets, or with ones of another version, archives just as well.
if [ "$WIDGETS" = 1 ]; then
  APP="$(ls -d "$ARCHIVE"/Products/Applications/*.app | head -n1)"
  APPEX="$APP/PlugIns/SattleWidgets.appex"
  [ -d "$APPEX" ] || die "the archive has no widgets in it: $APPEX is missing"
  for key in CFBundleShortVersionString CFBundleVersion; do
    app="$(plutil -extract "$key" raw "$APP/Info.plist")"
    widgets="$(plutil -extract "$key" raw "$APPEX/Info.plist")"
    [ "$widgets" = "$app" ] || die "$key is $app in the app and $widgets in its widgets"
  done
fi

# --- export -------------------------------------------------------------------------------

[ "$UPLOAD" = 1 ] && DESTINATION=upload || DESTINATION=export
[ "$INTERNAL_ONLY" = 1 ] && INTERNAL_ONLY_KEY="<key>testFlightInternalTestingOnly</key><true/>" || INTERNAL_ONLY_KEY=""
cat > "$WORK/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$DESTINATION</string>
  <key>teamID</key><string>$TEAM_ID</string>
  $EXPORT_SIGNING
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
  $INTERNAL_ONLY_KEY
</dict>
</plist>
PLIST

xcodebuild -exportArchive \
  -archivePath "$ARCHIVE" -exportOptionsPlist "$WORK/ExportOptions.plist" -exportPath "$WORK/export" \
  ${SIGN_EXPORT[@]+"${SIGN_EXPORT[@]}"}

echo
echo "Archive: $ARCHIVE"
if [ "$UPLOAD" = 1 ]; then
  echo "Uploaded v$VERSION_NAME ($BUILD_NUMBER) to App Store Connect. It shows in TestFlight once Apple has processed it."
else
  mv "$WORK"/export/*.ipa "$OUT/$NAME.ipa"
  echo "IPA: $OUT/$NAME.ipa"
fi
