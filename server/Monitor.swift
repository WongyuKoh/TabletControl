import AppKit
import ImageIO

struct Bounds: Encodable {
    let x, y, width, height: CGFloat

    // AppKit은 주 화면 왼쪽 아래가 원점이다. 서비스는 왼쪽 위에서 아래로 센다.
    init(_ rect: CGRect, top: CGFloat) {
        x = rect.minX
        y = top - rect.maxY
        width = rect.width
        height = rect.height
    }
}

extension NSScreen {
    var displayID: CGDirectDisplayID? {
        deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID
    }
}

struct Display: Encodable {
    let id: CGDirectDisplayID
    let name: String
    let main: Bool
    let frame, visibleFrame: Bounds

    @MainActor static func list() -> [Display] {
        let screens = NSScreen.screens
        guard let primary = screens.first else { return [] }
        let top = primary.frame.maxY
        return screens.compactMap { screen in
            guard let id = screen.displayID else { return nil }
            return Display(id: id, name: screen.localizedName, main: screen === primary,
                           frame: Bounds(screen.frame, top: top), visibleFrame: Bounds(screen.visibleFrame, top: top))
        }
    }
}

struct Reply: Encodable {
    let op: String
    var displays: [Display]?
    var id: CGDirectDisplayID?
    var frame: Bounds?
    var error: String?

    func write() throws {
        var data = try JSONEncoder().encode(self)
        data.append(10)
        try FileHandle.standardOutput.write(contentsOf: data)
    }
}

// 매 프레임의 Base64 변환을 피한다. 4바이트 길이(빅 엔디언)가 0이면 대기 화면이다.
func readPacket(from input: FileHandle) throws -> Data? {
    func read(_ count: Int) throws -> Data? {
        var data = Data()
        while data.count < count {
            guard let chunk = try input.read(upToCount: count - data.count), !chunk.isEmpty else { return nil }
            data.append(chunk)
        }
        return data
    }
    guard let header = try read(4) else { return nil }
    let count = header.reduce(0) { ($0 << 8) | Int($1) }
    guard count <= 20 * 1024 * 1024 else { return nil }
    return try read(count)
}

func decode(_ data: Data) -> CGImage? {
    let options = [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let type = CGImageSourceGetType(source) as String?, type == "public.jpeg" || type == "public.png",
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = properties[kCGImagePropertyPixelWidth] as? Int,
          let height = properties[kCGImagePropertyPixelHeight] as? Int,
          width > 0, height > 0, width <= 16_777_216 / height,
          let image = CGImageSourceCreateImageAtIndex(source, 0, options),
          CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else { return nil }
    return image
}

func serve(_ display: @MainActor (CGImage?) -> Void) throws {
    while let data = try readPacket(from: .standardInput) {
        try autoreleasepool {
            let image = data.isEmpty ? nil : decode(data)
            if !data.isEmpty && image == nil {
                return try Reply(op: "show", error: "image").write()
            }
            DispatchQueue.main.sync { display(image) }
            try Reply(op: data.isEmpty ? "clear" : "show").write()
        }
    }
}

final class DisplayPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

final class CloseButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

final class MonitorView: NSView {
    private let imageView = NSImageView()
    private let message = NSStackView()
    private let closeButton = CloseButton()

    override init(frame: NSRect) {
        super.init(frame: frame)
        imageView.frame = bounds
        imageView.autoresizingMask = [.width, .height]
        imageView.imageAlignment = .alignCenter
        imageView.imageScaling = .scaleProportionallyUpOrDown
        addSubview(imageView)

        message.orientation = .vertical
        message.alignment = .centerX
        message.spacing = 12
        message.translatesAutoresizingMaskIntoConstraints = false
        addSubview(message)
        NSLayoutConstraint.activate([
            message.centerXAnchor.constraint(equalTo: centerXAnchor),
            message.centerYAnchor.constraint(equalTo: centerYAnchor),
            message.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, constant: -48),
        ])
        func label(_ text: String, _ size: CGFloat, _ weight: NSFont.Weight, _ color: NSColor) {
            let field = NSTextField(wrappingLabelWithString: text)
            field.alignment = .center
            field.font = .systemFont(ofSize: size, weight: weight)
            field.textColor = color
            message.addArrangedSubview(field)
        }
        label("TabletControl", 16, .semibold, NSColor(srgbRed: 0.71, green: 0.63, blue: 1, alpha: 1))
        label("태블릿 화면 대기 중", 28, .bold, .white)
        label("태블릿에서 화면을 조작하거나 펜으로 그리면 여기에 표시됩니다.", 16, .regular,
              NSColor(srgbRed: 0.71, green: 0.71, blue: 0.75, alpha: 1))

        // 창이 비활성 상태여도 왼쪽 위 모서리에 포인터를 올리면 닫기를 표시한다.
        let corner = NSView(frame: NSRect(x: 0, y: bounds.height - 80, width: 80, height: 80))
        corner.autoresizingMask = [.minYMargin, .maxXMargin]
        corner.addTrackingArea(NSTrackingArea(rect: .zero, options: [.inVisibleRect, .activeAlways, .mouseEnteredAndExited],
                                              owner: self, userInfo: nil))
        addSubview(corner)
        closeButton.frame = NSRect(x: 16, y: 28, width: 36, height: 36)
        closeButton.isBordered = false
        closeButton.imagePosition = .imageOnly
        closeButton.toolTip = "표시 창 닫기"
        closeButton.image = NSImage(systemSymbolName: "xmark", accessibilityDescription: "표시 창 닫기")
        closeButton.contentTintColor = .white
        closeButton.wantsLayer = true
        closeButton.layer?.cornerRadius = 18
        closeButton.layer?.backgroundColor = NSColor.black.withAlphaComponent(0.7).cgColor
        closeButton.target = self
        closeButton.action = #selector(closePanel)
        closeButton.isHidden = true
        corner.addSubview(closeButton)
    }

    required init?(coder: NSCoder) { nil }
    override func mouseEntered(with event: NSEvent) { closeButton.isHidden = false }
    override func mouseExited(with event: NSEvent) { closeButton.isHidden = true }
    @objc private func closePanel() { window?.close() }

    func display(_ image: CGImage?) {
        imageView.image = image.map { NSImage(cgImage: $0, size: .zero) }
        message.isHidden = image != nil
    }
}

#if !OFFLINE_TEST
@main
#endif
@MainActor
final class Monitor: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let id: CGDirectDisplayID
    private var panel: DisplayPanel?

    init(id: CGDirectDisplayID) { self.id = id }

    static func main() {
        // 외장 모니터의 메뉴 막대 높이는 AppKit 초기화 뒤에 visibleFrame에 반영된다.
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let args = CommandLine.arguments
        if args.count == 2, args[1] == "list" {
            try? Reply(op: "list", displays: Display.list()).write()
            return
        }
        guard args.count == 3, args[1] == "open", let id = CGDirectDisplayID(args[2]) else { return }
        let delegate = Monitor(id: id)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let screen = NSScreen.screens.first(where: { $0.displayID == id }) else {
            try? Reply(op: "open", error: "missing").write()
            return NSApp.terminate(nil)
        }
        let frame = screen.visibleFrame
        let window = DisplayPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                                  backing: .buffered, defer: false)
        panel = window
        window.delegate = self
        window.title = "TabletControl"
        window.isReleasedWhenClosed = false
        window.isFloatingPanel = false
        window.hidesOnDeactivate = false
        window.level = .normal
        window.hasShadow = false
        window.isMovable = false
        window.backgroundColor = NSColor(srgbRed: 0.098, green: 0.102, blue: 0.118, alpha: 1)
        let view = MonitorView(frame: CGRect(origin: .zero, size: frame.size))
        window.contentView = view
        window.setFrame(frame, display: true)
        window.orderFrontRegardless()
        guard window.isVisible, let actual = window.screen, actual.displayID == id,
              window.frame == actual.visibleFrame, let primary = NSScreen.screens.first else {
            try? Reply(op: "open", error: "changed").write()
            return window.close()
        }
        let bounds = Bounds(window.frame, top: primary.frame.maxY)
        do {
            try Reply(op: "open", id: actual.displayID, frame: bounds).write()
        } catch {
            return window.close()
        }
        DispatchQueue.global(qos: .userInitiated).async {
            try? serve { view.display($0) }
            DispatchQueue.main.async { window.close() }
        }
    }

    func applicationDidChangeScreenParameters(_ notification: Notification) {
        guard let panel else { return }
        guard let screen = NSScreen.screens.first(where: { $0.displayID == id }) else { return panel.close() }
        panel.setFrame(screen.visibleFrame, display: true)
    }

    func windowDidChangeScreen(_ notification: Notification) {
        guard let panel, panel.isVisible else { return }
        if panel.screen?.displayID != id { panel.close() }
    }

    func windowWillClose(_ notification: Notification) { NSApp.terminate(nil) }
}
