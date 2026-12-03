import SwiftUI

public struct AddCardsSheet: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var client = APIClient.shared
    @State private var cardsInput: String = ""
    @State private var statusMessage: String? = nil
    @State private var isLoading: Bool = false
    public let onCardsLoaded: (() -> Void)?

    private let firstNames = [
        "James", "John", "Robert", "Michael", "William", "David", "Richard", "Joseph",
        "Thomas", "Charles", "Daniel", "Matthew", "Anthony", "Mark", "Donald", "Steven",
        "Andrew", "Paul", "Joshua", "Kenneth", "Kevin", "Brian", "George", "Timothy",
        "Mary", "Patricia", "Jennifer", "Linda", "Elizabeth", "Barbara", "Susan",
        "Jessica", "Sarah", "Karen", "Lisa", "Nancy", "Betty", "Margaret", "Sandra",
        "Ashley", "Kimberly", "Emily", "Donna", "Michelle", "Carol", "Amanda", "Melissa"
    ]

    private let lastNames = [
        "Smith", "Johnson", "Williams", "Brown", "Jones", "Garcia", "Miller", "Davis",
        "Rodriguez", "Martinez", "Hernandez", "Lopez", "Gonzalez", "Wilson", "Anderson",
        "Thomas", "Taylor", "Moore", "Jackson", "Martin", "Lee", "Perez", "Thompson",
        "White", "Harris", "Sanchez", "Clark", "Ramirez", "Lewis", "Robinson", "Walker"
    ]

    public init(onCardsLoaded: (() -> Void)? = nil) {
        self.onCardsLoaded = onCardsLoaded
    }

    public var body: some View {
        NavigationStack {
            ZStack {
                OpsTheme.surface.ignoresSafeArea()

                VStack(alignment: .leading, spacing: 16) {
                    // Header
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Load Card Queue")
                                .font(.title2)
                                .fontWeight(.bold)
                                .foregroundStyle(OpsTheme.textPrimary)

                            Text("Batch Card Upload & Auto-Piping")
                                .font(.footnote)
                                .foregroundStyle(OpsTheme.textSecondary)
                        }

                        Spacer()

                        Button("Cancel") {
                            dismiss()
                        }
                        .font(.subheadline)
                        .foregroundStyle(OpsTheme.textSecondary)
                    }
                    .padding(.top, 8)

                    // Helper / Action row
                    HStack {
                        Text("PASTE CARDS (ANY FORMAT)")
                            .font(.monoBadge)
                            .foregroundStyle(OpsTheme.textMuted)

                        Spacer()

                        Button(action: autoFormatAndName) {
                            Label("Auto-Pipe & Name", systemImage: "bolt.fill")
                                .font(.caption)
                                .fontWeight(.semibold)
                                .foregroundStyle(OpsTheme.emerald)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 4)
                                .background(OpsTheme.emeraldBg)
                                .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                        }
                        .buttonStyle(.plain)
                    }

                    // Input Text Area
                    TextEditor(text: $cardsInput)
                        .font(.monoCode)
                        .foregroundStyle(OpsTheme.textPrimary)
                        .scrollContentBackground(.hidden)
                        .padding(10)
                        .background(OpsTheme.surfaceSubtle)
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .stroke(OpsTheme.border, lineWidth: 1)
                        )
                        .frame(minHeight: 180)

                    if let msg = statusMessage {
                        Text(msg)
                            .font(.caption)
                            .foregroundStyle(msg.contains("Error") ? OpsTheme.rose : OpsTheme.emerald)
                            .transition(.opacity)
                    }

                    Text("🔒 Strict Invariant: CVV/secrets are dispatched directly to memory queue and never persisted locally on this device.")
                        .font(.caption2)
                        .foregroundStyle(OpsTheme.textMuted)

                    Spacer()

                    // Submit Button
                    Button(action: submitCards) {
                        HStack {
                            Spacer()
                            if isLoading {
                                ProgressView()
                                    .tint(OpsTheme.background)
                            } else {
                                Text("Queue Cards for Checkout")
                                    .font(.headline)
                                    .fontWeight(.bold)
                                    .foregroundStyle(OpsTheme.background)
                            }
                            Spacer()
                        }
                        .frame(height: 50)
                        .background(cardsInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? OpsTheme.textMuted : OpsTheme.emerald)
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .disabled(cardsInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isLoading)
                }
                .padding(18)
            }
        }
    }

    private func randomName() -> String {
        let first = firstNames.randomElement() ?? "Alex"
        let last = lastNames.randomElement() ?? "Taylor"
        return "\(first) \(last)"
    }

    private func autoFormatAndName() {
        let lines = cardsInput.components(separatedBy: .newlines).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        var formattedLines: [String] = []

        for line in lines {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            let parts = trimmed.components(separatedBy: CharacterSet(charactersIn: "|\t;,/ ")).filter { !$0.isEmpty }

            if parts.count >= 3 {
                var name = ""
                var pan = ""
                var mm = ""
                var yy = ""
                var cvv = ""

                // Check if first part is PAN or Name
                let firstClean = parts[0].replacingOccurrences(of: "-", with: "")
                if firstClean.count >= 13, Double(firstClean) != nil {
                    pan = firstClean
                    name = randomName()
                    if parts.count >= 4 {
                        mm = parts[1]
                        yy = parts[2]
                        cvv = parts[3]
                    } else if parts.count == 3 {
                        let exp = parts[1]
                        if exp.contains("/") {
                            let expParts = exp.components(separatedBy: "/")
                            mm = expParts.first ?? "12"
                            yy = expParts.last ?? "28"
                        } else {
                            mm = String(exp.prefix(2))
                            yy = String(exp.suffix(2))
                        }
                        cvv = parts[2]
                    }
                } else {
                    name = parts[0]
                    if parts.count >= 5 {
                        pan = parts[1]
                        mm = parts[2]
                        yy = parts[3]
                        cvv = parts[4]
                    }
                }

                if !pan.isEmpty && !mm.isEmpty && !yy.isEmpty && !cvv.isEmpty {
                    let cleanMm = mm.count == 1 ? "0\(mm)" : mm
                    let cleanYy = yy.count > 2 ? String(yy.suffix(2)) : yy
                    formattedLines.append("\(name)|\(pan)|\(cleanMm)|\(cleanYy)|\(cvv)")
                    continue
                }
            }
            formattedLines.append(trimmed)
        }

        cardsInput = formattedLines.joined(separator: "\n")
        statusMessage = "✓ Auto-piped \(formattedLines.count) card(s) with randomized cardholder names"
    }

    private func submitCards() {
        let lines = cardsInput.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        guard !lines.isEmpty else { return }

        isLoading = true
        statusMessage = nil

        Task {
            do {
                let count = try await client.loadCards(rawCards: lines)
                isLoading = false
                statusMessage = "Successfully queued \(count) cards!"
                onCardsLoaded?()
                try? await Task.sleep(nanoseconds: 800_000_000)
                dismiss()
            } catch {
                isLoading = false
                statusMessage = "Error queueing cards: \(error.localizedDescription)"
            }
        }
    }
}
