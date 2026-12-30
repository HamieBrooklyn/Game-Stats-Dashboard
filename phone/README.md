# The phone apps

The dashboard on Android and iPhone, with widgets. Download: [the newest phone release](https://github.com/HamieBrooklyn/Game-Stats-Dashboard/releases?q=phone-v). Each is written in its phone's own language, with nothing but what's built into the phone: **Kotlin on Android, Swift on the iPhone**. No libraries, so there's nothing to start before the app, and iPhone widgets can only be written in Swift anyway.

## Why it's fast

- **The first screen is the phone's own**, drawn from the last saved numbers before anything is asked.
- **The pages are the website's, and they're on the phone.** They're loaded behind the first screen, so they're there when you press them. The app compares its copy with the collector's (`GET /app/site.json`) and fetches what changed: **a change to `site/` reaches the apps by itself**, without a new version.
- **The last numbers are saved.** A page is drawn from them at once and redrawn when there are newer ones. The phone's own network stack is used, with HTTP/3 where it has it (iPhone, Android 14 and up).

## Widgets

| | Android | iPhone |
|---|---|---|
| **Playing now**: players online and the last 24 hours as a line | any size | small, medium, Lock Screen |
| **Numbers**: the ones you pick | any size | small, medium |
| **Game list**: every game, most played first | any size | medium, large, extra large (iPad) |
| Who's playing in the quick controls | Quick Settings tile | Control Center, Action button (iOS 18), Siri |

Each widget has its own game, look (automatic, light, dark, the game's colour) and line. All of them ask one small thing, `GET /v1/glance`. Android updates them about every 15 minutes, an iPhone when it likes (mostly every 15 to 60 minutes); the arrow on a widget updates it at once, and so does opening the app.

## What's where

| Path | What it does |
|---|---|
| `page.js` | Served as `config.js` in both: tells the pages they're in the app (`../site/assets/native.js` is their side of it) |
| `version.xcconfig` | Both apps' version |
| `android/app/src/main/kotlin/…` | `MainActivity` (tabs, sign-in), `NowView` (first screen), `Web` (the pages), `Widgets`, `WidgetSetup` (making one), `Server` / `Saved` / `Site` (what's asked, kept and served) |
| `ios/App`, `ios/Widgets` | The app, and its widgets. `Tabs` is the phone's own tab bar (Liquid Glass from iOS 26): the page runs on under it, so what sits at the bottom of a page has to keep clear of `env(safe-area-inset-bottom)` (the end of `../site/assets/plan.css`) |
| `ios/Shared` | What both use: `Server`, `Saved`, `Site`, `Glance`, and how a widget looks (`Faces`) |
| `e2e/serve.mjs` | A demo collector with a stand-in for Roblox, for trying the apps |

`Server` does the same in both, and in the Mac and Windows app (`../app/src/server.rs`): change one, change all three.

**Signing in:** the phone's browser opens `/auth/app?to=phone`, Roblox sign-in goes as always, and the browser hands a single-use code to the app through `gamestats://signed-in`. Another app that catches it can't use it without this app's secret half (PKCE). The app's own token lasts 60 days, renews itself and never reaches the pages. Signing out, or being removed on People, deletes it and the saved numbers, and the widgets say so.

## Working on it

```sh
node phone/e2e/serve.mjs          # the demo (Node 24), at 127.0.0.1:8094; you're Sam there

cd phone/android                  # needs a JDK (21) and the Android SDK
./gradlew :app:testDebugUnitTest :app:lintRelease
./gradlew :app:installDebug -Phome=http://127.0.0.1:8094   # after: adb reverse tcp:8094 tcp:8094, and 8098

cd phone/ios                      # needs Xcode
xcodebuild test -project GameStats.xcodeproj -scheme GameStats -destination 'platform=iOS Simulator,name=iPhone 17' STATS_HOME=http://127.0.0.1:8094
```

`.github/workflows/phone.yml` does all of it for every push that touches `phone/`, and drives the iPhone app on a simulator (pictures of it are in the run's artifacts). **To put out a new version, raise `MARKETING_VERSION` in `version.xcconfig`**: it's released once everything passes.

**The Android key:** a phone only takes an update signed with the same key as the app it has. It's in `~/.config/game-stats/` on the Mac (`android.jks` and its password) and in the repo's secrets (`ANDROID_KEYSTORE`, `ANDROID_KEYSTORE_PASSWORD`). Lost, everybody has to remove the app and install it again: keep a copy somewhere else.

**On your own iPhone:** `phone/ios/install.sh` builds the app and puts it on the iPhone that's plugged in, with the Apple account in Xcode (Settings > Accounts; Developer Mode on in the phone's Privacy & Security). With a free account it opens for 7 days, and running it again gives it 7 more. The first time, an account doesn't have the App Group yet and the command says the profile "doesn't match the entitlements": only Xcode itself makes the group, when it opens a project with the team and the names filled in (Signing & Capabilities, both targets). After that the command does it all. A free account gets its own ID for the app (`STATS_ID`), so the real one stays free for TestFlight.

**The iPhone app isn't signed by Apple.** That takes the Apple Developer Program ($99 a year); with it, the same project goes to TestFlight or the App Store from Xcode. Both parts need the App Group `group.org.pokepon.stats`, which is how the widgets see who's signed in.
