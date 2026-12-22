import AVFoundation
import SwiftUI

@main
struct TabletControlApp: App {
    var body: some Scene {
        WindowGroup {
            ConnectionView()
                .preferredColorScheme(.dark)
        }
    }
}

private enum Palette {
    static let panel = Color(rgb: 0x24252b)
    static let field = Color(rgb: 0x191a20)
    static let rule = Color(rgb: 0x383940)
    static let primary = Color(rgb: 0x7657ec)
    static let focus = Color(rgb: 0xb6a1ff)
    static let text = Color(rgb: 0xf5f5fa)
    static let muted = Color(rgb: 0xb4b4c0)
}

private extension Color {
    init(rgb: Int) {
        self.init(red: Double(rgb >> 16) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
    }
}

private struct ConnectionView: View {
    @State private var address = ""
    @State private var model = ConnectionModel()
    @State private var scanning = false
    @State private var confirmingForget = false
    @FocusState private var editing: Bool

    var body: some View {
        if let connection = model.connection {
            Editor(connection: connection, close: model.close)
                .ignoresSafeArea(.container)
                .onAppear { address = "" }
        } else {
            GeometryReader { proxy in
                ScrollView {
                    VStack(spacing: 20) {
                        card
                        Label("편집기 왼쪽 가장자리에서 오른쪽으로 쓸면 연결을 바꿀 수 있어요.",
                              systemImage: "hand.draw")
                            .font(.footnote)
                            .foregroundStyle(Palette.muted)
                    }
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 480)
                    .padding(20)
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height)
                }
                .scrollBounceBehavior(.basedOnSize)
                .scrollDismissesKeyboard(.interactively)
            }
            .background {
                Canvas { context, size in
                    var dots = Path()
                    for y in stride(from: 10.0, to: size.height, by: 20) {
                        for x in stride(from: 10.0, to: size.width, by: 20) {
                            dots.addEllipse(in: CGRect(x: x, y: y, width: 1.5, height: 1.5))
                        }
                    }
                    context.fill(dots, with: .color(Palette.rule))
                }
                .background(Color("Background"))
                .ignoresSafeArea()
            }
            .foregroundStyle(Palette.text)
            .tint(Palette.focus)
            .sheet(isPresented: $scanning) { scanner }
            .task { await model.start() }
            .onDisappear { model.cancel() }
        }
    }

    private var card: some View {
        VStack(spacing: 24) {
            VStack(spacing: 12) {
                HStack(spacing: 9) {
                    Image("icon-512").resizable().frame(width: 36, height: 36)
                    Text("TabletControl").font(.headline.bold())
                }
                .accessibilityElement(children: .combine)
                Text("Mac에 연결")
                    .font(.largeTitle.bold())
                    .accessibilityAddTraits(.isHeader)
                if model.phase == .idle || model.phase == .manual {
                    Text("Mac의 QR 코드를 스캔하거나\n연결 주소 또는 초대 링크를 붙여넣으세요.")
                        .font(.body)
                        .foregroundStyle(Palette.muted)
                        .lineSpacing(3)
                        .frame(maxWidth: 300)
                }
            }
            if let saved = model.saved, model.phase == .automatic || model.phase == .idle {
                savedMac(saved)
            }
            if model.phase == .updating {
                ProgressView()
            } else if model.phase != .automatic {
                Button(action: scan) {
                    Label("QR 코드 스캔", systemImage: "qrcode.viewfinder")
                }
                .buttonStyle(ActionStyle())
                .disabled(model.phase != .idle)

                HStack(spacing: 14) {
                    Rectangle().fill(Palette.rule).frame(height: 1)
                    Text("또는").font(.subheadline).foregroundStyle(Palette.muted).fixedSize()
                    Rectangle().fill(Palette.rule).frame(height: 1)
                }

                VStack(spacing: 14) {
                    Text("연결 주소").font(.subheadline.bold()).frame(maxWidth: .infinity, alignment: .leading)
                    addressField.disabled(model.phase != .idle)
                    if model.phase == .manual {
                        HStack {
                            ProgressView().controlSize(.small)
                            Text("연결 확인 중…")
                            Spacer()
                            Button("취소", action: model.cancel)
                        }
                        .frame(minHeight: 50)
                    } else {
                        Button("연결하기") { connect(address) }
                            .buttonStyle(ActionStyle())
                            .disabled(address.isEmpty)
                    }
                }
            }
            if let message = model.message {
                Text(message).font(.subheadline).foregroundStyle(Palette.text)
                if model.offerSettings {
                    Button("설정 열기") {
                        if let url = URL(string: UIApplication.openSettingsURLString) {
                            UIApplication.shared.open(url)
                        }
                    }
                }
            }
        }
        .padding(30)
        .background(Palette.panel, in: RoundedRectangle(cornerRadius: 17))
        .overlay(RoundedRectangle(cornerRadius: 17).stroke(Palette.rule))
    }

    private func savedMac(_ saved: Connection) -> some View {
        VStack(spacing: 14) {
            Label(saved.pairing?.origin ?? "", systemImage: "laptopcomputer")
                .font(.subheadline.bold())
            if model.phase == .automatic {
                HStack {
                    ProgressView().controlSize(.small)
                    Text("저장한 Mac에 연결 중…")
                }
                Button("취소하고 다른 Mac에 연결", action: model.cancel)
                    .buttonStyle(ActionStyle())
            } else {
                Button("저장한 Mac에 다시 연결") {
                    editing = false
                    model.connect(saved)
                }
                .frame(minHeight: 44)
            }
            Button("저장한 연결 삭제", role: .destructive) {
                model.cancel()
                confirmingForget = true
            }
            .frame(minHeight: 44)
            .confirmationDialog("다음 연결에는 새 QR 코드가 필요합니다.", isPresented: $confirmingForget,
                                titleVisibility: .visible) {
                Button("저장한 연결 삭제", role: .destructive) { model.forget() }
                Button("취소", role: .cancel) {}
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity)
        .background(Palette.field, in: RoundedRectangle(cornerRadius: 9))
    }

    private var addressField: some View {
        HStack(spacing: 10) {
            Image(systemName: "link").foregroundStyle(Palette.muted)
            SecureField("연결 주소 붙여넣기", text: $address)
                .accessibilityLabel("연결 주소")
                .multilineTextAlignment(.leading)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .focused($editing)
                .submitLabel(.go)
                .onSubmit { connect(address) }
                .onChange(of: address) { model.message = nil }
            if !address.isEmpty {
                Button("지우기", systemImage: "xmark.circle.fill") { address = "" }
                    .labelStyle(.iconOnly)
                    .foregroundStyle(Palette.muted)
                    .frame(width: 44, height: 44)
            } else {
                PasteButton(payloadType: String.self) { values in address = values.first ?? "" }
                    .labelStyle(.iconOnly)
                    .accessibilityLabel("연결 주소 붙여넣기")
                    .tint(Palette.primary)
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 6)
        .frame(minHeight: 52)
        .background(Palette.field, in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(editing ? Palette.focus : Palette.rule))
    }

    private var scanner: some View {
        NavigationStack {
            QRScanner { value in
                guard scanning else { return }
                scanning = false
                guard let value else {
                    model.message = "카메라를 사용할 수 없습니다. 연결 주소를 붙여넣으세요."
                    return
                }
                connect(value)
            }
            .navigationTitle("QR 코드 스캔")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("취소") { scanning = false }
                }
            }
            .safeAreaInset(edge: .bottom) {
                Text("Mac에 표시된 QR 코드를 카메라에 비추세요.")
                    .padding()
                    .frame(maxWidth: .infinity)
                    .background(.regularMaterial)
            }
        }
    }

    private func scan() {
        guard model.phase == .idle else { return }
        editing = false
        model.message = nil
        model.offerSettings = false
        guard AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) != nil else {
            model.message = "카메라를 사용할 수 없습니다. 연결 주소를 붙여넣으세요."
            return
        }
        Task {
            let granted = await AVCaptureDevice.requestAccess(for: .video)
            guard model.phase == .idle, model.connection == nil else { return }
            if granted {
                scanning = true
            } else {
                model.message = "설정에서 카메라 접근을 허용하거나 연결 주소를 붙여넣으세요."
                model.offerSettings = true
            }
        }
    }

    private func connect(_ value: String) {
        guard model.phase == .idle else { return }
        editing = false
        model.offerSettings = false
        guard let link = Connection(value.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            model.message = "Mac의 태블릿 연결 QR 코드를 스캔하거나 연결 주소 전체를 붙여넣으세요."
            return
        }
        if value != address { address = "" }
        model.connect(link)
    }
}

private struct ActionStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundStyle(enabled ? .white : Palette.muted)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(enabled ? Palette.primary : Palette.rule, in: RoundedRectangle(cornerRadius: 9))
            .opacity(configuration.isPressed ? 0.8 : 1)
    }
}
