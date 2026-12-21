// 웹 조작 중에는 Playwright도 SIGTERM을 처리하지만 내장 서버까지 종료하진 않는다.
// 정상 종료와 앱 강제 종료 모두 Node의 exit 처리로 브라우저와 서버를 함께 정리한다.
const stop = () => process.exit(0)
process.once('SIGTERM', stop)
process.stdin.once('end', stop)
process.stdin.resume()
