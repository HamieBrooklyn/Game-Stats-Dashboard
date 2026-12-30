import AppIntents

/// Works in Siri, Spotlight and Shortcuts as soon as the app is installed
struct Shortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: WhosPlaying(), phrases: ["Who's playing in \(.applicationName)", "How many are playing in \(.applicationName)"], shortTitle: "Who's playing", systemImageName: "person.2")
    }
}
