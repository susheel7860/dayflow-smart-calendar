import AppIntents
internal import ExpoAppIntents

/// "Add an event in DayFlow" → Siri asks what to add, then opens the app on the voice review
/// screen with that text. Nothing is saved until the user confirms inside the app.
struct AddEventIntent: AppIntent {
  static let title: LocalizedStringResource = "Add Event"
  static let description = IntentDescription("Opens DayFlow with your request ready to review.")
  static let openAppWhenRun: Bool = true

  @Parameter(title: "Event", requestValueDialog: "What should I add?")
  var request: String

  static var parameterSummary: some ParameterSummary {
    Summary("Add \(\.$request) to DayFlow")
  }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    await AppIntentDispatcher.shared.dispatch(name: "addEvent", params: ["text": .string(request)])
    return .result(dialog: "Check the details in DayFlow, then confirm.")
  }
}

/// "Show my day in DayFlow" → opens the Today screen.
struct ShowTodayIntent: AppIntent {
  static let title: LocalizedStringResource = "Show Today"
  static let description = IntentDescription("Opens today's schedule in DayFlow.")
  static let openAppWhenRun: Bool = true

  @MainActor
  func perform() async throws -> some IntentResult {
    await AppIntentDispatcher.shared.dispatch(name: "showToday")
    return .result()
  }
}
