# iOS readiness

Status: NOT IMPLEMENTED, and iOS build verification is BLOCKED (no macOS/Xcode on this machine). There is no `ios/` project. Do not claim iOS support.

## What is already platform-independent
The auth, vault, browser, redirect and CSV picker are Dart ports (`lib/features/auth/domain/auth_ports.dart`, `datasources/domain`), implemented over ONE method channel `app.nexus.nexus_mobile/auth`. PKCE, state, token exchange and refresh are plain Dart (`pkce.dart`, `oauth_http.dart`, `auth_controller.dart`). `test/platform_channel_contract_test.dart` pins the channel contract below, so an iOS implementation has an executable spec on the Dart side.

## The channel contract iOS must implement (Swift, in `AppDelegate`/`SceneDelegate`)
| Method | Arguments | Returns | iOS implementation |
|---|---|---|---|
| `vaultRead` | `slot: String` | `String?` | Keychain `kSecClassGenericPassword`, service = bundle id, account = slot |
| `vaultWrite` | `slot`, `value` | null | `SecItemAdd/Update` with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` (no iCloud sync, no backup migration) |
| `vaultClear` | `slot` | null | `SecItemDelete` |
| `open` | `url` (https only; Dart refuses others) | `bool` | `ASWebAuthenticationSession` or `SFSafariViewController`; never an embedded web view |
| `takeRedirect` | none | `String?` | the redirect URL received while Flutter was not listening, then cleared |
| `redirect` (native→Dart) | URL string | n/a | send when `app.nexus.mobile://oauth2redirect...` arrives (`application(_:open:options:)` / `scene(_:openURLContexts:)`) |
| `pickCsv` | none | `{name: String, bytes: Uint8List}` or error `too_large` (2 MB cap) | `UIDocumentPickerViewController` for CSV/text, read into memory, no copy kept |
Errors: an unreadable vault must surface as `PlatformException` (Dart treats it as signed out).

## Work list
1. `flutter create --platforms=ios .` on a Mac (generates `ios/`; review the diff; keep the existing Android app id).
2. Bundle identifier: choose and fix it (suggest `app.nexus.nexusMobile`; Android id is `app.nexus.nexus_mobile`, underscores are not allowed on iOS).
3. `Info.plist`: `CFBundleURLTypes` with scheme `app.nexus.mobile` (the redirect `app.nexus.mobile://oauth2redirect` must also be registered in Clerk). If universal links are preferred later, that is a different redirect and a Clerk change.
4. Swift implementation of the table above; no plugin is required.
5. Release build settings: signing team, provisioning, App Transport Security left at default (https only), no arbitrary loads.
6. Privacy manifest (`PrivacyInfo.xcprivacy`) and App Privacy answers (see backend `PRIVACY-DATA-INVENTORY.md`); account deletion in app (App Store 5.1.1(v)).
7. Verify on a device/simulator: sign-in with PKCE round trip; cold-start redirect (`takeRedirect`); token survives restart; vault cleared on sign-out; CSV pick; background/foreground; account switch.
8. Re-run `flutter analyze`, `flutter test`, then an iOS build; only then mark iOS as supported.

## Known Android-only assumptions to remove when iOS lands
`platform_ports.dart` header and comments name Android; `PlatformTokenVault` doc says Keystore; `theme.dart` sets page transitions only for Android (add iOS explicitly); network security config exists for debug Android only.
