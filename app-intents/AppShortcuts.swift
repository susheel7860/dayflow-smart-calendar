import AppIntents

/// Siri and Shortcuts phrases. Every phrase must include \(.applicationName); at most 10 shortcuts.
struct AppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: AddEventIntent(),
      phrases: [
        "Add an event in \(.applicationName)",
        "Schedule something in \(.applicationName)",
        "New \(.applicationName) event",
      ],
      shortTitle: "Add Event",
      systemImageName: "calendar.badge.plus"
    )
    AppShortcut(
      intent: ShowTodayIntent(),
      phrases: [
        "Show my day in \(.applicationName)",
        "What's on my \(.applicationName)",
      ],
      shortTitle: "Today",
      systemImageName: "sun.max"
    )
  }
}
