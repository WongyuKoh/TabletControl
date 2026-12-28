import Foundation
import Observation

enum EditorExit { case back, failed }

@MainActor @Observable
final class ConnectionModel {
    enum Phase { case idle, updating, manual, automatic }

    private let store: any PairingStore
    private var started = false
    private var verification: Task<Void, Never>?
    private(set) var phase = Phase.updating
    private(set) var saved: [Connection.Pairing] = []
    private(set) var connecting: Connection.Pairing?
    private var readable = false
    private(set) var connection: Connection?
    var message: String?
    var offerSettings = false

    init(store: any PairingStore = PairingKeychain()) {
        self.store = store
    }

    func start() async {
        // 편집기를 닫고 연결 화면으로 돌아왔을 때는 자동으로 다시 열지 않는다.
        guard !started else { return }
        started = true
        do {
            let entries = try await store.load()
            guard entries.allSatisfy({ Connection(pairing: $0) != nil }),
                  Set(entries.map(\.origin)).count == entries.count else { throw Connection.Failure.invalidKey }
            saved = entries
            readable = true
        } catch {
            message = "저장한 연결을 읽을 수 없습니다. 컴퓨터의 QR 코드를 다시 스캔하세요."
        }
        phase = .idle
        if let first = saved.first, !Task.isCancelled { select(first) }
    }

    func select(_ pairing: Connection.Pairing) {
        guard saved.contains(pairing), let link = Connection(pairing: pairing) else { return }
        cancel()
        connect(link)
    }

    // 첫 항목이 다음 실행에서 자동 연결할 컴퓨터다.
    private func remember(_ pairing: Connection.Pairing) async {
        let entries = [pairing] + saved.filter { $0.origin != pairing.origin }
        do {
            guard readable else { throw Connection.Failure.invalidKey }
            try await store.save(entries)
            saved = entries
        } catch {
            message = "연결 정보를 저장하지 못했습니다. 다음 실행 시 이전 목록이 표시됩니다."
        }
    }

    func connect(_ link: Connection) {
        guard phase == .idle, connection == nil else { return }
        message = nil
        offerSettings = false
        connecting = link.pairing
        phase = link.pairing == nil ? .manual : .automatic
        verification = Task {
            guard !Task.isCancelled else { return }
            if let pairing = link.pairing, saved.first != pairing {
                phase = .updating
                await remember(pairing)
                phase = .automatic
            }
            var delay = 1
            while !Task.isCancelled {
                do {
                    let verified = try await link.verify()
                    try Task.checkCancellation()
                    if phase == .manual, let pairing = verified.pairing {
                        // 저장을 확정하는 동안에는 취소나 다른 연결이 끼어들지 않게 한다.
                        phase = .updating
                        await remember(pairing)
                    } else if saved.first == verified.pairing {
                        message = nil
                    }
                    connection = verified
                } catch {
                    guard !Task.isCancelled else { return }
                    switch error {
                    case Connection.Failure.revoked:
                        phase = .updating
                        if let pairing = link.pairing {
                            message = "저장한 연결이 해제되었습니다. 새 QR 코드를 스캔하세요."
                            await remove(pairing)
                        }
                    case Connection.Failure.wrongServer:
                        message = phase == .automatic
                            ? "저장한 컴퓨터를 확인할 수 없습니다. 컴퓨터에서 연결 주소를 확인하세요."
                            : "컴퓨터에서 태블릿 연결용 주소를 확인하세요."
                    case _ where phase == .automatic:
                        message = "컴퓨터에 연결할 수 없습니다. \(delay)초 후 다시 시도합니다."
                        offerSettings = true
                        try? await Task.sleep(for: .seconds(delay))
                        delay = min(30, delay * 2)
                        continue
                    case Connection.Failure.invalidKey:
                        message = "연결이 만료되었거나 키가 올바르지 않습니다. 새 QR 코드나 초대 링크를 사용하세요."
                    default:
                        message = "컴퓨터에 연결할 수 없습니다. 컴퓨터 앱과 네트워크, 설정의 로컬 네트워크 권한을 확인하세요."
                        offerSettings = true
                    }
                }
                phase = .idle
                verification = nil
                return
            }
        }
    }

    func cancel() {
        guard phase == .manual || phase == .automatic else { return }
        verification?.cancel()
        verification = nil
        phase = .idle
        offerSettings = false
        message = nil
    }

    func close(_ reason: EditorExit) {
        connection = nil
        offerSettings = false
        switch reason {
        case .back: break
        case .failed:
            message = "편집기를 열 수 없습니다. 컴퓨터의 연결 상태를 확인하고 다시 연결하세요."
        }
    }

    @discardableResult
    func forget(_ pairing: Connection.Pairing) -> Task<Void, Never>? {
        guard saved.contains(pairing), let link = Connection(pairing: pairing),
              connection == nil, phase == .idle || phase == .automatic else { return nil }
        cancel()
        message = nil
        offerSettings = false
        phase = .updating
        return Task {
            await remove(pairing)
            phase = .idle
            if !saved.contains(pairing) { try? await link.revoke() }
        }
    }

    private func remove(_ pairing: Connection.Pairing) async {
        let entries = saved.filter { $0 != pairing }
        do {
            try await store.save(entries)
            saved = entries
        } catch {
            message = "저장한 연결을 삭제하지 못했습니다. 다시 시도하세요."
        }
    }
}
