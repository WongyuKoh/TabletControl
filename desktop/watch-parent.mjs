// 부모 앱이 강제 종료되어도 서버의 정상 종료 절차를 거쳐 웹 프로필을 저장한다.
process.stdin.once('end', () => process.kill(process.pid, 'SIGTERM'))
process.stdin.resume()
