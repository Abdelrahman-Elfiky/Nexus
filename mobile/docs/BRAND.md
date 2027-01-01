# Nexus brand identity

**Symbol:** four data nodes joined into an N; the last node is lit (cyan) to stand for the insight. **Wordmark:** NEXUS drawn as geometric strokes (no font dependency). Everything is vector; the same geometry lives in `lib/design/brand.dart` and generates every file.

| Use | File |
|-----|------|
| Logo + wordmark, light / dark / mono | `assets/brand/nexus-logo-{light,dark,mono}.svg` |
| Symbol, light / dark / mono | `assets/brand/nexus-mark-{light,dark,mono}.svg` |
| App icon tile (vector) and 512 px PNG | `assets/brand/nexus-app-icon.svg`, `nexus-app-icon-512.png` |
| Android launcher (legacy, adaptive foreground, themed monochrome) | `android/app/src/main/res/mipmap-*/ic_launcher*.png`, `mipmap-anydpi-v26/ic_launcher.xml`, colour `ic_launcher_background` |
| Android splash | `drawable/launch_background.xml` (+ `drawable-v21`), `drawable-nodpi|night-nodpi/splash_mark.png`, `values*/colors.xml`, `values-v31|night-v31/styles.xml` |

Colours: indigo `#4F46E5` (deep `#3730A3`, icon background `#4338CA`), soft indigo `#8B8FFF` on dark, spark `#22D3EE` (`#0891B2` on light).
Regenerate the PNG/SVG files with `flutter test tools/brand_assets_gen_test.dart`. Package id, signing and SDK settings were not touched. There is no `ios/` folder in this project, so no iOS icon set exists to update.
