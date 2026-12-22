import Foundation
import Observation

enum EditorExit { case back, forget, failed }

@MainActor @Observable
final class ConnectionModel {
    enum Phase { case idle, updating, manual, automatic }

    private let store: any PairingStore
    private var started = false
    private var verification: Task<Void, Never>?
    private(set) var phase = Phase.updating
    private(set) var saved: Connection?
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
            if let pairing = try await store.load() {
                guard let link = Connection(pairing: pairing) else { throw Connection.Failure.invalidKey }
                saved = link
            }
        } catch {
            message = "저장한 연결을 읽을 수 없습니다. Mac의 QR 코드를 다시 스캔하세요."
        }
        phase = .idle
        if let saved, !Task.isCancelled { connect(saved) }
    }

    func connect(_ link: Connection) {
        guard phase == .idle, connection == nil else { return }
        message = nil
        offerSettings = false
        phase = link.pairing == nil ? .manual : .automatic
        verification = Task {
            var delay = 1
            while !Task.isCancelled {
                do {
                    let verified = try await link.verify()
                    try Task.checkCancellation()
                    if phase == .manual, let pairing = verified.pairing {
                        // 저장을 확정하는 동안에는 취소나 다른 연결이 끼어들지 않게 한다.
                        phase = .updating
                        do {
                            try await store.save(pairing)
                            saved = verified
                        } catch {
                            // 키체인을 쓸 수 없어도 이번 편집기는 연다.
                            message = "이 연결을 저장하지 못했습니다. 다음에는 QR 코드를 다시 스캔하세요."
                        }
                    } else {
                        message = nil
                    }
                    connection = verified
                } catch {
                    guard !Task.isCancelled else { return }
                    switch error {
                    case Connection.Failure.revoked:
                        phase = .updating
                        await clearSaved()
                        if saved == nil { message = "저장한 연결이 해제되었습니다. 새 QR 코드를 스캔하세요." }
                    case Connection.Failure.wrongServer:
                        message = phase == .automatic
                            ? "저장한 Mac을 확인할 수 없습니다. Mac에서 연결 주소를 확인하세요."
                            : "Mac에서 태블릿 연결용 주소를 확인하세요."
                    case _ where phase == .automatic:
                        message = "Mac에 연결할 수 없습니다. \(delay)초 후 다시 시도합니다."
                        offerSettings = true
                        try? await Task.sleep(for: .seconds(delay))
                        delay = min(30, delay * 2)
                        continue
                    case Connection.Failure.invalidKey:
                        message = "연결이 만료되었거나 키가 올바르지 않습니다. 새 QR 코드나 초대 링크를 사용하세요."
                    default:
                        message = "Mac에 연결할 수 없습니다. Mac 앱과 네트워크, 설정의 로컬 네트워크 권한을 확인하세요."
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
        let current = connection
        connection = nil
        offerSettings = false
        switch reason {
        case .back: break
        case .failed:
            message = "편집기를 열 수 없습니다. Mac의 연결 상태를 확인하고 다시 연결하세요."
        case .forget:
            // 초대 링크를 닫아도 기존 메인 Mac은 유지한다. 웹 편집기가 이미 DELETE를 보냈다.
            if let pairing = current?.pairing, pairing == saved?.pairing { forget(revoke: false) }
        }
    }

    @discardableResult
    func forget(revoke: Bool = true) -> Task<Void, Never>? {
        guard let saved, connection == nil, phase == .idle || phase == .automatic else { return nil }
        cancel()
        message = nil
        offerSettings = false
        phase = .updating
        return Task {
            await clearSaved()
            phase = .idle
            if revoke { try? await saved.revoke() }
        }
    }

    private func clearSaved() async {
        do {
            try await store.remove()
            saved = nil
        } catch {
            message = "저장한 연결을 삭제하지 못했습니다. 다시 시도하세요."
        }
    }
}
