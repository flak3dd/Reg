import Foundation

// MARK: - Mobile Summary
public struct MobileSummary: Codable, Sendable {
    public let rego: RegoSummary
    public let checkout: CheckoutSummary
    public let bpoint: BPointSummary
    public let ppsr: PPSRSummary
    public let proxy: ProxySummary
    public let attentionInbox: [AttentionItem]

    public init(
        rego: RegoSummary = .init(),
        checkout: CheckoutSummary = .init(),
        bpoint: BPointSummary = .init(),
        ppsr: PPSRSummary = .init(),
        proxy: ProxySummary = .init(),
        attentionInbox: [AttentionItem] = []
    ) {
        self.rego = rego
        self.checkout = checkout
        self.bpoint = bpoint
        self.ppsr = ppsr
        self.proxy = proxy
        self.attentionInbox = attentionInbox
    }
}

public struct RegoSummary: Codable, Sendable {
    public let status: String
    public let currentPlate: String?
    public let hitsCount: Int
    public let queuedCount: Int
    public let workerPid: Int?

    public init(status: String = "idle", currentPlate: String? = nil, hitsCount: Int = 0, queuedCount: Int = 0, workerPid: Int? = nil) {
        self.status = status
        self.currentPlate = currentPlate
        self.hitsCount = hitsCount
        self.queuedCount = queuedCount
        self.workerPid = workerPid
    }
}

public struct CheckoutSummary: Codable, Sendable {
    public let status: String
    public let activePlate: String?
    public let pendingAuthorize: Bool
    public let authorizedCount: Int

    public init(status: String = "idle", activePlate: String? = nil, pendingAuthorize: Bool = false, authorizedCount: Int = 0) {
        self.status = status
        self.activePlate = activePlate
        self.pendingAuthorize = pendingAuthorize
        self.authorizedCount = authorizedCount
    }
}

public struct BPointSummary: Codable, Sendable {
    public let status: String
    public let queueLength: Int

    public init(status: String = "idle", queueLength: Int = 0) {
        self.status = status
        self.queueLength = queueLength
    }
}

public struct PPSRSummary: Codable, Sendable {
    public let status: String
    public let totalChecked: Int

    public init(status: String = "idle", totalChecked: Int = 0) {
        self.status = status
        self.totalChecked = totalChecked
    }
}

public struct ProxySummary: Codable, Sendable {
    public let enabled: Bool
    public let healthy: Bool
    public let latencyMs: Int?

    public init(enabled: Bool = true, healthy: Bool = true, latencyMs: Int? = 38) {
        self.enabled = enabled
        self.healthy = healthy
        self.latencyMs = latencyMs
    }
}

// MARK: - Attention Item
public struct AttentionItem: Codable, Identifiable, Sendable {
    public let id: String
    public let level: String // "info", "warning", "critical"
    public let title: String
    public let message: String
    public let timestamp: String
    public let actionRoute: String?
    public let requiresFaceId: Bool?

    public init(id: String, level: String, title: String, message: String, timestamp: String, actionRoute: String? = nil, requiresFaceId: Bool? = nil) {
        self.id = id
        self.level = level
        self.title = title
        self.message = message
        self.timestamp = timestamp
        self.actionRoute = actionRoute
        self.requiresFaceId = requiresFaceId
    }
}

// MARK: - Rego Status
public struct RegoStatus: Codable, Sendable {
    public let status: String
    public let current_plate: String
    public let hits: Int
    public let total_checked: Int
    public let rate_per_min: Int
    public let recent_hits: [RegoHit]

    public init(status: String = "idle", current_plate: String = "--- ---", hits: Int = 0, total_checked: Int = 0, rate_per_min: Int = 0, recent_hits: [RegoHit] = []) {
        self.status = status
        self.current_plate = current_plate
        self.hits = hits
        self.total_checked = total_checked
        self.rate_per_min = rate_per_min
        self.recent_hits = recent_hits
    }
}

public struct RegoHit: Codable, Identifiable, Sendable {
    public var id: String { plate + timestamp }
    public let plate: String
    public let timestamp: String
    public let amount: String?
    public let screenshotUrl: String?

    public init(plate: String, timestamp: String, amount: String? = nil, screenshotUrl: String? = nil) {
        self.plate = plate
        self.timestamp = timestamp
        self.amount = amount
        self.screenshotUrl = screenshotUrl
    }
}

// MARK: - Pay Status (STRICT INVARIANT: card_last4 only)
public struct PayStatus: Codable, Sendable {
    public let mode: String
    public let active_plate: String?
    public let waiting_for_card: Bool
    public let cards_queue_count: Int
    public let recent_outcomes: [PayOutcome]

    public init(mode: String = "checkout", active_plate: String? = nil, waiting_for_card: Bool = false, cards_queue_count: Int = 0, recent_outcomes: [PayOutcome] = []) {
        self.mode = mode
        self.active_plate = active_plate
        self.waiting_for_card = waiting_for_card
        self.cards_queue_count = cards_queue_count
        self.recent_outcomes = recent_outcomes
    }
}

public struct PayOutcome: Codable, Identifiable, Sendable {
    public let id: String
    public let card_last4: String   // Masked 4 digits only. Never full PAN.
    public let bin: String?         // 6-digit BIN (e.g. "401200")
    public let bin_info: String?    // e.g. "Visa Debit (AU)"
    public let brand: String?
    public let target: String
    public let outcome: String      // "APPROVED", "DECLINED", "TIMEOUT", "ERROR"
    public let timestamp: String
    public let transaction_date: String?
    public let details: String?

    public init(id: String, card_last4: String, bin: String? = nil, bin_info: String? = nil, brand: String? = nil, target: String, outcome: String, timestamp: String, transaction_date: String? = nil, details: String? = nil) {
        self.id = id
        self.card_last4 = card_last4
        self.bin = bin
        self.bin_info = bin_info
        self.brand = brand
        self.target = target
        self.outcome = outcome
        self.timestamp = timestamp
        self.transaction_date = transaction_date
        self.details = details
    }
}

// MARK: - Log Entry
public struct LogEntry: Codable, Identifiable, Sendable {
    public let id: String
    public let source: String       // "vin", "plates", "checkout", "bpoint"
    public let timestamp: String
    public let level: String        // "info", "success", "warning", "error"
    public let message: String
    public let metadata: LogMetadata?

    public init(id: String, source: String, timestamp: String, level: String, message: String, metadata: LogMetadata? = nil) {
        self.id = id
        self.source = source
        self.timestamp = timestamp
        self.level = level
        self.message = message
        self.metadata = metadata
    }
}

public struct LogMetadata: Codable, Sendable {
    public let vin: String?
    public let testDate: String?
    public let status: String?
    public let last4: String?
    public let plate: String?
    public let brand: String?
    public let bin: String?
    public let bin_info: String?
    public let transaction_date: String?
    public let interests: [String]?
    public let flags: [String]?
    public let error: String?
    public let details: String?
    public let screenshot: String?

    public init(
        vin: String? = nil,
        testDate: String? = nil,
        status: String? = nil,
        last4: String? = nil,
        plate: String? = nil,
        brand: String? = nil,
        bin: String? = nil,
        bin_info: String? = nil,
        transaction_date: String? = nil,
        interests: [String]? = nil,
        flags: [String]? = nil,
        error: String? = nil,
        details: String? = nil,
        screenshot: String? = nil
    ) {
        self.vin = vin
        self.testDate = testDate
        self.status = status
        self.last4 = last4
        self.plate = plate
        self.brand = brand
        self.bin = bin
        self.bin_info = bin_info
        self.transaction_date = transaction_date
        self.interests = interests
        self.flags = flags
        self.error = error
        self.details = details
        self.screenshot = screenshot
    }
}

// MARK: - Card Queue Item (device-safe, last4 only)
public struct CardQueueItem: Codable, Identifiable, Sendable {
    public var id: String { "\(card_last4)-\(expiry)" }
    public let cardholder_name: String?
    public let card_last4: String
    public let expiry: String
    public let brand: String?

    public init(cardholder_name: String? = nil, card_last4: String, expiry: String, brand: String? = nil) {
        self.cardholder_name = cardholder_name
        self.card_last4 = card_last4
        self.expiry = expiry
        self.brand = brand
    }
}
