@preconcurrency import AVFoundation
import SwiftUI

struct QRScanner: UIViewRepresentable {
    let result: (String?) -> Void

    func makeUIView(context: Context) -> Preview {
        let preview = Preview()
        preview.start(result)
        return preview
    }

    func updateUIView(_ view: Preview, context: Context) {}

    static func dismantleUIView(_ view: Preview, coordinator: ()) {
        view.stop()
    }

    final class Preview: UIView, @preconcurrency AVCaptureMetadataOutputObjectsDelegate {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        private var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
        private let session = AVCaptureSession()
        private let queue = DispatchQueue(label: "TabletControl.camera", qos: .userInitiated)
        private var rotation: AVCaptureDevice.RotationCoordinator?
        private var observation: NSKeyValueObservation?
        private var result: ((String?) -> Void)?

        func start(_ result: @escaping (String?) -> Void) {
            self.result = result
            guard let camera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
                  let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input)
            else { return unavailable() }
            session.addInput(input)
            let output = AVCaptureMetadataOutput()
            guard session.canAddOutput(output) else { return unavailable() }
            session.addOutput(output)
            guard output.availableMetadataObjectTypes.contains(.qr) else { return unavailable() }
            output.metadataObjectTypes = [.qr]
            output.setMetadataObjectsDelegate(self, queue: .main)

            preview.session = session
            preview.videoGravity = .resizeAspectFill
            rotation = AVCaptureDevice.RotationCoordinator(device: camera, previewLayer: preview)
            observation = rotation?.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) {
                [weak self] _, change in
                guard let angle = change.newValue else { return }
                Task { @MainActor in
                    guard let connection = self?.preview.connection,
                          connection.isVideoRotationAngleSupported(angle) else { return }
                    connection.videoRotationAngle = angle
                }
            }

            for name in [AVCaptureSession.runtimeErrorNotification, AVCaptureSession.wasInterruptedNotification] {
                NotificationCenter.default.addObserver(self, selector: #selector(interrupted(_:)), name: name, object: session)
            }
            // 준비가 끝난 뒤부터 실행과 중지는 같은 직렬 큐에서만 처리한다.
            queue.async { [session] in session.startRunning() }
        }

        func stop() {
            result = nil
            observation = nil
            NotificationCenter.default.removeObserver(self)
            queue.async { [session] in session.stopRunning() }
        }

        @objc private nonisolated func interrupted(_ notification: Notification) {
            unavailable()
        }

        private nonisolated func unavailable() {
            Task { @MainActor [weak self] in self?.finish(nil) }
        }

        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject],
                            from connection: AVCaptureConnection) {
            let codes = metadataObjects.compactMap { ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }
            if let code = codes.first(where: { $0.contains("#key=") }) ?? codes.first { finish(code) }
        }

        private func finish(_ value: String?) {
            let callback = result
            result = nil
            callback?(value)
        }
    }
}
