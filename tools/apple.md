# Captain Agent에서 App Store Connect 조회하기

앱 이름과 번들 ID, 선택한 앱의 TestFlight 빌드 번호·업로드 날짜·처리 상태를 확인할 수 있어요. 캡틴은 조회 요청만 보냅니다. 빌드 업로드, 심사 제출, 테스터 초대, 인증서 발급은 지원하지 않아요.

## PC에서 연결하기

1. [App Store Connect](https://appstoreconnect.apple.com/)에서 **사용자 및 액세스 → 통합 → App Store Connect API → 팀 키**를 여세요. 기존 팀 키를 사용하거나 필요한 경우 관리자가 Captain Agent 전용 팀 키를 만드세요. 팀 키는 역할에 따라 팀 전체 앱에 접근할 수 있으니 조회에 필요한 최소 권한을 선택하세요. 개인 키 방식은 지원하지 않습니다. [Apple 팀 키 안내](https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api)
2. 내려받은 `.p8` 파일은 **이 PC의 본인 계정만 접근하는 폴더**에 보관하세요. 예시 경로는 `C:\Users\사용자명\.appstoreconnect\private_keys\AuthKey_XXXXXXXXXX.p8`입니다. 사용자명과 파일명은 실제 값으로 바꾸세요. 다운로드 폴더, Git 저장소, 동기화 폴더, 링크 파일은 피하세요.
3. PC에서 [Captain Agent 설정](http://127.0.0.1:4377/)을 열고 팀의 **Issuer ID**, 10자리 **Key ID**, **PC에 저장된 .p8 파일의 절대 경로**를 입력하세요. 키 본문과 Apple 계정 비밀번호는 어디에도 붙여넣지 마세요.
4. 저장하면 PC가 파일 형식을 확인합니다. **앱 목록**을 눌러 실제 인증을 확인한 뒤 앱을 선택해 빌드를 조회하세요. 이전 버전의 비공개 세션에도 앱 이름과 빌드 정보가 표시될 수 있습니다.

## 조회 결과 이해하기

| 표시 | 의미 |
| --- | --- |
| PROCESSING | Apple에서 빌드를 처리하는 중 |
| VALID | 빌드 처리 완료 |
| FAILED 또는 INVALID | 처리 실패 또는 유효하지 않은 빌드 |
| EXPIRED | 테스트 기간 만료 |
| UNKNOWN | 처리 상태가 응답에 없음 |

빌드 처리 완료만으로 베타 심사 승인이나 외부 테스터 배포 여부는 알 수 없습니다. 조회 한 번에 최대 1,000개까지 가져오며, 일부만 가져오면 화면에서 안내합니다. [앱 목록 API](https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps) · [앱별 빌드 목록 API](https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-builds)

## 보관과 연결 해제

PC의 `.local/apple.json`에는 두 ID와 파일 경로만 저장합니다. 폴더를 공유하지 마세요. 목록을 요청할 때만 PC가 해당 조회에 한정된 2분짜리 토큰을 만들어 Apple로 보냅니다. 인증 오류가 나면 PC의 날짜와 시간, 팀 키와 파일의 일치 여부, 키 상태와 조회 권한을 확인하세요. [Apple 토큰 안내](https://developer.apple.com/documentation/appstoreconnectapi/generating-tokens-for-api-requests)

PC에서 연결을 해제하면 Captain Agent에 저장된 설정만 지웁니다. 원본 파일과 Apple에 등록된 키는 그대로 남습니다. 키가 노출됐다면 App Store Connect에서 해당 키를 폐기하세요.
