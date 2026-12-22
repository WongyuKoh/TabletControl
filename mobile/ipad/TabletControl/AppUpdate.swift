import Foundation

struct AppUpdate {
    static let installed: (code: Int, name: String)? = {
        let info = Bundle.main.infoDictionary
        guard let build = info?["CFBundleVersion"] as? String,
              let code = Int(build), code > 0, String(code) == build,
              let name = info?["CFBundleShortVersionString"] as? String,
              validName(name) else { return nil }
        return (code, name)
    }()

    let code: Int
    let name: String
    let url: URL

    init?(manifest: Data) {
        struct Manifest: Decodable {
            struct Release: Decodable {
                let versionCode: Int
                let versionName, url: String
            }
            let ipad: Release
        }
        guard let installed = Self.installed,
              let release = try? JSONDecoder().decode(Manifest.self, from: manifest).ipad,
              release.versionCode > installed.code, Self.validName(release.versionName),
              let url = Self.distributionURL(release.url) else { return nil }
        code = release.versionCode
        name = release.versionName
        self.url = url
    }

    private static func validName(_ name: String) -> Bool {
        name.utf8.count <= 32 && name.wholeMatch(of: #/[0-9]+(?:\.[0-9]+){1,2}/#) != nil
    }

    private static func distributionURL(_ address: String) -> URL? {
        // URL 변환 전에 원문 전체를 검사한다. 기본 포트, 이스케이프, 빈 쿼리도 허용하지 않는다.
        guard address.utf8.allSatisfy({ $0 < 128 }),
              address.wholeMatch(of: #/https://testflight\.apple\.com/join/[A-Za-z0-9]{8}/#) != nil ||
              address.wholeMatch(of: #/https://apps\.apple\.com/app/id[0-9]+/#) != nil else { return nil }
        return URL(string: address, encodingInvalidCharacters: false)
    }
}
