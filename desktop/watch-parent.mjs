// 앱이 강제 종료되어도 전용 파이프가 닫히면 서버와 태블릿 연결을 남기지 않는다.
process.stdin.once('end', () => process.kill(process.pid, 'SIGTERM'))
process.stdin.resume()
