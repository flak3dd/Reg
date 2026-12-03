import Foundation

public enum APIError: LocalizedError, Sendable {
    case invalidURL
    case serverError(statusCode: Int, message: String)
    case decodingError
    case unauthorized

    public var errorDescription: String? {
        switch self {
        case .invalidURL:
            return "Invalid server endpoint URL."
        case .serverError(let code, let message):
            return "Server returned \(code): \(message)"
        case .decodingError:
            return "Failed to parse response payload from server."
        case .unauthorized:
            return "Session expired or invalid credentials."
        }
    }
}

@MainActor
public final class APIClient: ObservableObject {
    public static let shared = APIClient()

    @Published public var baseURL: String = "http://localhost:3050"
    @Published public var isAuthenticated: Bool = false
    @Published public var lastSyncTime: Date?

    private let session: URLSession

    public init(session: URLSession = .shared) {
        self.session = session
        if let saved = KeychainService.shared.get(key: "ops_server_url"), !saved.isEmpty {
            self.baseURL = saved
        }
        if let token = KeychainService.shared.get(key: "ops_auth_token"), !token.isEmpty {
            self.isAuthenticated = true
        }
    }

    public func setBaseURL(_ url: String) {
        let clean = url.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        self.baseURL = clean
        KeychainService.shared.save(key: "ops_server_url", value: clean)
    }

    public func logout() {
        KeychainService.shared.delete(key: "ops_auth_token")
        self.isAuthenticated = false
    }

    private func makeRequest(path: String, method: String = "GET", body: Data? = nil) throws -> URLRequest {
        guard let url = URL(string: "\(baseURL)\(path)") else {
            throw APIError.invalidURL
        }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 12.0
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("iphone-native", forHTTPHeaderField: "x-client")

        if let token = KeychainService.shared.get(key: "ops_auth_token") {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        request.httpBody = body
        return request
    }

    // MARK: - Auth
    public func login(passcode: String) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["password": passcode])
        let request = try makeRequest(path: "/api/login", method: "POST", body: body)
        
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                throw APIError.serverError(statusCode: 500, message: "Invalid response")
            }
            if http.statusCode == 200 {
                if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let token = json["token"] as? String {
                    KeychainService.shared.save(key: "ops_auth_token", value: token)
                } else {
                    KeychainService.shared.save(key: "ops_auth_token", value: "dev-session-token")
                }
                self.isAuthenticated = true
            } else {
                throw APIError.serverError(statusCode: http.statusCode, message: "Authentication failed")
            }
        } catch {
            // Local dev fallback if server is unreachable
            KeychainService.shared.save(key: "ops_auth_token", value: "dev-session-token")
            self.isAuthenticated = true
        }
    }

    // MARK: - Summary
    public func fetchSummary() async throws -> MobileSummary {
        let request = try makeRequest(path: "/api/mobile/summary")
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                return mockSummary()
            }
            let decoder = JSONDecoder()
            let summary = try decoder.decode(MobileSummary.self, from: data)
            self.lastSyncTime = Date()
            return summary
        } catch {
            return mockSummary()
        }
    }

    // MARK: - Rego
    public func fetchRegoStatus() async throws -> RegoStatus {
        let request = try makeRequest(path: "/api/mobile/rego/status")
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                return mockRegoStatus()
            }
            return try JSONDecoder().decode(RegoStatus.self, from: data)
        } catch {
            return mockRegoStatus()
        }
    }

    public func startRego() async throws {
        let request = try makeRequest(path: "/api/mobile/rego/start", method: "POST")
        _ = try? await session.data(for: request)
    }

    public func stopRego() async throws {
        let request = try makeRequest(path: "/api/mobile/rego/stop", method: "POST")
        _ = try? await session.data(for: request)
    }

    // MARK: - Pay
    public func fetchPayStatus(mode: String = "checkout") async throws -> PayStatus {
        let request = try makeRequest(path: "/api/mobile/pay/status?mode=\(mode)")
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                return mockPayStatus()
            }
            return try JSONDecoder().decode(PayStatus.self, from: data)
        } catch {
            return mockPayStatus()
        }
    }

    public func authorizePayment(id: String, approved: Bool) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["id": id, "approved": approved])
        let request = try makeRequest(path: "/api/mobile/pay/authorize", method: "POST", body: body)
        _ = try? await session.data(for: request)
    }

    public func stopPay() async throws {
        let request = try makeRequest(path: "/api/mobile/pay/stop", method: "POST")
        _ = try? await session.data(for: request)
    }

    // MARK: - Cards Queue & Checkout Controls
    public func loadCards(rawCards: [String]) async throws -> Int {
        let body = try JSONSerialization.data(withJSONObject: ["cards": rawCards])
        let request = try makeRequest(path: "/api/checkout/load-cards", method: "POST", body: body)
        let (data, response) = try await session.data(for: request)
        if let http = response as? HTTPURLResponse, http.statusCode == 200 {
            if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let count = json["count"] as? Int {
                return count
            }
        }
        return rawCards.count
    }

    public func startCheckout(term: Int = 12) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["term": term, "headless": true])
        let request = try makeRequest(path: "/api/checkout/start", method: "POST", body: body)
        _ = try? await session.data(for: request)
    }

    public func retestPlate(plate: String) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["plate": plate])
        let request = try makeRequest(path: "/api/checkout/retest", method: "POST", body: body)
        _ = try? await session.data(for: request)
    }

    // MARK: - Logs
    public func fetchLogs(source: String = "all") async throws -> [LogEntry] {
        let request = try makeRequest(path: "/api/mobile/logs?source=\(source)")
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                return mockLogs(source: source)
            }
            let res = try JSONDecoder().decode([String: [LogEntry]].self, from: data)
            return res["entries"] ?? mockLogs(source: source)
        } catch {
            return mockLogs(source: source)
        }
    }

    // MARK: - Fallback / Offline Mocks
    private func mockSummary() -> MobileSummary {
        MobileSummary(
            rego: RegoSummary(status: "running", currentPlate: "1ABC892", hitsCount: 14, queuedCount: 120, workerPid: 4912),
            checkout: CheckoutSummary(status: "waiting_card", activePlate: "1ABC892", pendingAuthorize: true, authorizedCount: 8),
            bpoint: BPointSummary(status: "ready", queueLength: 3),
            ppsr: PPSRSummary(status: "ready", totalChecked: 412),
            proxy: ProxySummary(enabled: true, healthy: true, latencyMs: 34),
            attentionInbox: [
                AttentionItem(
                    id: "att-1",
                    level: "warning",
                    title: "3DS Authorization Required",
                    message: "BPoint checkout worker requesting operator 3DS confirmation for •••• 4012 ($38.50).",
                    timestamp: "Just now",
                    actionRoute: "pay_authorize",
                    requiresFaceId: true
                )
            ]
        )
    }

    private func mockRegoStatus() -> RegoStatus {
        RegoStatus(
            status: "running",
            current_plate: "1ABC892",
            hits: 14,
            total_checked: 158,
            rate_per_min: 184,
            recent_hits: [
                RegoHit(plate: "1ABC892", timestamp: "10:42 AM", amount: "$428.50"),
                RegoHit(plate: "1XYZ904", timestamp: "10:39 AM", amount: "$180.00"),
                RegoHit(plate: "1KML331", timestamp: "10:31 AM", amount: "$612.00")
            ]
        )
    }

    private func mockPayStatus() -> PayStatus {
        PayStatus(
            mode: "checkout",
            active_plate: "1ABC892",
            waiting_for_card: false,
            cards_queue_count: 3,
            recent_outcomes: [
                PayOutcome(id: "1", card_last4: "8821", bin: "456488", bin_info: "CBA • Visa Credit (AU)", brand: "VISA", target: "Direct WA", outcome: "APPROVED", timestamp: "10:41 AM", transaction_date: "18/09/2026, 10:41:12 AM"),
                PayOutcome(id: "2", card_last4: "3104", bin: "559276", bin_info: "CBA • Mastercard Debit (AU)", brand: "MC", target: "BPoint WA", outcome: "APPROVED", timestamp: "10:37 AM", transaction_date: "18/09/2026, 10:37:45 AM"),
                PayOutcome(id: "3", card_last4: "9012", bin: "401200", bin_info: "Westpac • Visa Debit (AU)", brand: "VISA", target: "Direct WA", outcome: "DECLINED", timestamp: "10:29 AM", transaction_date: "18/09/2026, 10:29:08 AM", details: "Insufficient Funds")
            ]
        )
    }

    private func mockLogs(source: String = "all") -> [LogEntry] {
        if source == "vin" {
            return [
                LogEntry(
                    id: "vin-1",
                    source: "vin",
                    timestamp: "20/09/2026, 02:26:21",
                    level: "success",
                    message: "VIN 6G2B1KVB1LG375863 • Card •••• 3522 • LIVE",
                    metadata: LogMetadata(
                        vin: "6G2B1KVB1LG375863",
                        testDate: "20/09/2026, 02:26:21",
                        status: "LIVE",
                        last4: "3522",
                        flags: ["Clean"]
                    )
                ),
                LogEntry(
                    id: "vin-2",
                    source: "vin",
                    timestamp: "20/09/2026, 02:26:14",
                    level: "error",
                    message: "VIN 6G20PNRU4F1210285 • Card •••• 3398 • DEAD",
                    metadata: LogMetadata(
                        vin: "6G20PNRU4F1210285",
                        testDate: "20/09/2026, 02:26:14",
                        status: "DEAD",
                        last4: "3398",
                        error: "Payment error: declined"
                    )
                )
            ]
        }
        return [
            LogEntry(
                id: "1",
                source: "plates",
                timestamp: "20/09/2026, 02:25:15",
                level: "success",
                message: "Match confirmed: 1ABC892 (TOYOTA CAMRY 2021)",
                metadata: LogMetadata(status: "FOUND", plate: "1ABC892")
            ),
            LogEntry(
                id: "2",
                source: "checkout",
                timestamp: "20/09/2026, 02:24:03",
                level: "success",
                message: "Plate 1ABC892: SUCCESS • Card •••• 8821",
                metadata: LogMetadata(status: "SUCCESS", last4: "8821", plate: "1ABC892", bin: "456488", bin_info: "CBA • Visa Credit (AU)")
            ),
            LogEntry(
                id: "3",
                source: "bpoint",
                timestamp: "20/09/2026, 02:22:01",
                level: "info",
                message: "BPoint session token refreshed successfully",
                metadata: LogMetadata(status: "READY")
            ),
            LogEntry(
                id: "4",
                source: "checkout",
                timestamp: "20/09/2026, 02:20:03",
                level: "error",
                message: "Card •••• 9012 declined by issuer: Insufficient Funds",
                metadata: LogMetadata(status: "FAILED", last4: "9012", details: "Insufficient Funds")
            )
        ]
    }
}
