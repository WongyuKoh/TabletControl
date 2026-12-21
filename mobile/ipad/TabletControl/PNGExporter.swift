import UIKit
import WebKit

@MainActor
final class PNGExporter: NSObject, WKDownloadDelegate, UIDocumentPickerDelegate {
    private weak var presenter: UIViewController?
    private var active: WKDownload?
    private var file: URL?

    init(presenter: UIViewController) {
        self.presenter = presenter
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String) async -> URL? {
        guard file == nil, response.mimeType == "image/png" else { return nil }
        let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        } catch {
            failed()
            return nil
        }
        let name = suggestedFilename.hasSuffix(".png") && suggestedFilename.utf8.count <= 200
            && !suggestedFilename.contains(where: { "/\\:".contains($0) }) ? suggestedFilename : "수정안.png"
        active = download
        file = directory.appending(component: name)
        return file
    }

    func download(_ download: WKDownload, decidedPolicyForHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest) async -> WKDownload.RedirectPolicy { .cancel }

    func downloadDidFinish(_ download: WKDownload) {
        guard download === active, let file else { return }
        active = nil
        guard let presenter, presenter.presentedViewController == nil else { return cancel() }
        let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
        picker.delegate = self
        presenter.present(picker, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if download === active { failed() }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { cancel() }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { cancel() }

    func cancel() {
        active?.cancel(nil)
        active = nil
        if let file { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        file = nil
    }

    private func failed() {
        cancel()
        let alert = UIAlertController(title: "PNG를 저장하지 못했습니다.", message: nil, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "확인", style: .default))
        presenter?.present(alert, animated: true)
    }
}
