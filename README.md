# Nexus mobile

The Flutter client for Nexus. This is the **foundation build**: it runs entirely on synthetic demo data,
is not signed in to anything, and makes no network requests.

## Layout

```
lib/app/        app root, navigation shell, service wiring (scope.dart)
lib/core/       load states and error types
lib/design/     tokens, theme, shared components
lib/nds/        typed NDS 2 models, validation, widget registry, renderer, charts
lib/features/   overview, dashboards, assistant, activity, integrations, account
packages/nds_contracts/  the NDS validator, copied from the original project (see SOURCE.md there)
assets/contracts/        NDS JSON schemas (copies)
assets/demo/             generated SYNTHETIC dashboards and their saved query results
tools/                   generate_fixtures.mjs
```

The renderer only sees `NdsDashboard` and `DashboardData`. A real backend replaces
`DemoDashboardRepository` by implementing `DashboardRepository`.

To add a widget type: add its model in `nds/model`, parse it in `nds/validation`, register its builder
in `nds/render/widgets`. A new schema version needs its own reader and an entry in `supportedNdsVersions`.

## Commands

```
flutter pub get
flutter analyze
flutter test
node tools/generate_fixtures.mjs        # rebuild demo data (reads ../nexus-poc, writes only assets/demo)
flutter build apk --debug
```

`flutter build apk` needs CMake 3.22.1 in the Android SDK. Without it, build with Gradle and skip
Flutter's empty placeholder native step:

```powershell
cd android
$skip = foreach ($abi in 'arm64-v8a','armeabi-v7a','x86_64') { foreach ($t in 'configureCMakeDebug','buildCMakeDebug') { '-x'; ":app:$t[$abi]" } }
.\gradlew.bat assembleDebug @skip
```

## Not implemented

Sign-in, backend connection, assistant, notifications, integrations, dashboard creation or editing,
widget actions, saved favorites and settings, offline cache, home-screen widgets, release signing, iOS.
