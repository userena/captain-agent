# iPad에서 Captain Agent 마이크 사용하기

이전 버전에서 발급한 인증서도 기존 경로에서 읽을 수 있습니다. 이때는 아래 새 이름 대신 PC에 표시되는 실제 파일명과 인증서 이름을 사용하세요. 이름과 함께 지문 전체를 대조하세요.

한국어 입력만 필요하면 현재 주소에서 **iPad 키보드의 마이크**로 받아쓰기를 사용하세요. 인증서 설치가 필요 없습니다. 앱 안의 마이크를 쓰려면 아래 절차로 HTTPS를 설정할 수 있어요. [Apple 받아쓰기 안내](https://support.apple.com/ko-kr/guide/ipad/ipad997d9642/ipados)

## 처음 한 번 설정하기

1. PC와 iPad를 집 Wi-Fi에 연결하세요. PC에서 Captain Agent에 집 Wi-Fi가 등록돼 있는지 확인하고 **tools → voice-https.cmd**를 두 번 누르세요. Node.js와 Git for Windows의 OpenSSL 3을 사용합니다.
2. 안내를 읽고 **1**을 입력하면 현재 PC의 Wi-Fi IPv4 주소만 담은 인증서를 만들어요. 실행 중인 앱은 재시작할 때까지 기존 주소를 사용합니다.
3. iPad 카메라로 PC 창의 QR을 스캔하고 Safari에서 공개 인증서를 받으세요. QR은 10분 동안 유효합니다. 다운로드가 안 되면 PC의 **.local → Captain-Agent-Voice.cer** 파일 하나만 본인이 신뢰하는 방법으로 iPad에 옮기세요. **tls.key나 .local 폴더 전체는 절대 공유하지 마세요.**
4. iPad에서 **설정 → 프로필이 다운로드됨**을 여세요. 다운로드 후 8분 안에 설치해야 합니다. 인증서 세부 정보에서 **Captain Agent Voice Root**로 시작하는 이름과 **SHA-256 지문 전체**가 PC 창과 일치하는지 확인하세요. QR 다운로드는 HTTP를 사용하므로 이름만 보고 신뢰하면 안 됩니다. 지문을 확인할 수 없거나 다르면 설치를 중단하세요. [Apple 프로필 설치 안내](https://support.apple.com/ko-kr/102400)
5. 일치하면 설치한 뒤 **설정 → 일반 → 정보 → 인증서 신뢰 설정**에서 해당 루트 하나만 전체 신뢰로 켜세요. 이 설정은 iPad 전체에 적용됩니다. PC나 iPad의 신뢰 설정은 도구가 자동 변경하지 않습니다. [Apple 인증서 신뢰 안내](https://support.apple.com/ko-kr/102390)
6. PC의 인증서 창에서 Enter를 눌러 전송을 끝내세요. 실행 중인 Captain Agent 서버를 종료하고 **Captain Agent.cmd**로 다시 시작하세요. 이전 서버가 백그라운드에서 실행 중이라면 작업을 저장한 뒤 PC를 재시작해도 됩니다.
7. PC 창의 **두 번째 QR**을 iPad로 스캔하거나 **HTTPS 주소**를 Safari에서 여세요. 인증서 경고가 표시되면 진행하지 마세요. 마이크와 음성 인식 권한을 허용하고 필요하면 Siri를 켜세요. 지원 여부는 브라우저와 기기 설정에 따라 달라요. 기존 홈 화면 아이콘이 HTTP 주소를 가리키면 HTTPS 페이지를 홈 화면에 새로 추가하세요. [WebKit 음성 인식 안내](https://webkit.org/blog/11648/new-webkit-features-in-safari-14-1/)

## 다시 연결하거나 끄기

- PC 설정 페이지는 계속 [이 컴퓨터에서 열기](http://127.0.0.1:4377/)로 접속합니다. HTTPS는 Wi-Fi 접속에만 적용돼요. 다른 iPad에서 연결할 때는 같은 도구를 다시 실행하면 기존 공개 인증서를 받을 수 있습니다.
- 서버 인증서의 유효 기간은 365일입니다. 발급용 개인 키는 일회성으로 사용하고 폐기합니다. PC 주소가 바뀌거나 인증서가 만료되면 기존 인증서를 덮어쓰지 않아요.
- HTTPS를 끄거나 인증서를 교체하려면 서버를 종료한 뒤 **이 도구로 만든** `.local/tls.crt`, `.local/tls.key`, `.local/Captain-Agent-Voice.cer` 세 파일을 본인만 접근 가능한 별도 폴더로 옮기세요. iPad의 **설정 → 일반 → VPN 및 기기 관리**에서 이전 Captain Agent 프로필을 제거하세요. 교체할 때는 위 절차를 다시 진행하고, HTTP로 돌아가려면 새 인증서를 만들지 않고 서버를 시작하세요.
