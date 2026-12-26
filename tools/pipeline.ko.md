# 더스크렛 · Captain Agent 작업 파이프라인

Windows에서 이 프로젝트 폴더를 열고 Node.js 22.14 이상으로 실행합니다. 더스크렛은 `dusklet`, Captain Agent는 `agent`를 사용합니다. 더스크렛의 일반 경로는 Gemini와 Codex만 사용합니다. 웹에서 ‘더스크렛 · Codex만’을 선택하면 OpenAI만 사용합니다. 웹은 작업 설명 검토 전용이며 PC 명령 실행 권한이 없습니다.

## 더스크렛 자동 검증

캡틴과 같은 상위 폴더의 `루시드 드림 위치`에서 신뢰하는 코드만 테스트하세요. 아래 명령은 캡틴 폴더에서 실행합니다.

- `node tools/captain-pipeline.mjs status dusklet` GitHub와 전용 AWS 계정, DynamoDB 활성 여부, 모델과 로컬 도구를 확인합니다. 일부 도구가 없어도 검증은 가능합니다.
- `node tools/captain-pipeline.mjs verify dusklet` 현재 작업 폴더의 인증, 편지, 게임 테스트를 실행합니다. 커밋 전 변경도 포함합니다.
- `node tools/captain-pipeline.mjs watch dusklet` 즉시 검증하고 10초마다 로컬 HEAD 변경을 확인해 최신 상태를 다시 검사합니다. Ctrl+C로 중단합니다. 자동 전송이나 푸시는 없습니다.
- `node tools/captain-pipeline.mjs gate dusklet` 전용 배포 작업 폴더가 깨끗하고 원격 배포 커밋에서 이어지는지, 검증 중 커밋이 바뀌지 않았는지 확인합니다. 성공해도 실제 배포하지 않습니다.
- 같은 형식으로 `terminal dusklet`, `ubuntu dusklet`, `dockerList dusklet`을 실행할 수 있습니다.
- `'검토할 작업' | node tools/captain-pipeline.mjs run-codex dusklet --send` 로컬 검증 통과 후 작성한 설명을 Codex에 보냅니다. `run`은 Gemini CLI, `run-api`는 캡틴의 Gemini API를 먼저 사용하고 답변을 Codex에 전달합니다. API 요금이 발생할 수 있습니다. 모델 응답은 실행하지 않습니다.

## 로컬에서 확인하기

```powershell
node tools/captain-pipeline.mjs status
node tools/captain-pipeline.mjs demo
'첫 화면의 접근성을 검토할 항목을 정리해 줘' | node tools/captain-pipeline.mjs preview dusklet
node tools/captain-pipeline.mjs local
```

`status`는 CLI 파일과 사설망 상태를 확인합니다. 로그인과 사용 한도는 실제 호출 전에는 확인되지 않습니다. `demo`는 모의 응답만 씁니다. `local` 실행 후 터미널에서 `pair windows`를 입력하고 Windows 브라우저에서 http://127.0.0.1:4381/ 에 코드를 입력하세요. 기존 Captain 앱의 설정과 기기 제어는 이 페이지에서 제공하지 않습니다.

## 실제 실행

에이전트 프로젝트에서만 세 CLI를 신뢰하는 Windows 계정에 설치하고 각 서비스에 직접 로그인해야 합니다. [Gemini CLI](https://geminicli.com/docs/cli/headless/), [Claude Code](https://code.claude.com/docs/en/cli-reference), [Codex CLI](https://developers.openai.com/codex/cli/)를 사용합니다. 열린 Claude 원격 제어 대화와 분리된 새 요청입니다. Gemini의 관리자 정책 기능이 필요합니다. 시스템 관리 설정이 감지되면 Gemini 실행을 보류합니다. [Claude의 관리 정책과 훅](https://code.claude.com/docs/en/debug-your-config)은 별도로 확인하세요.

등록 화면에서 작업 문구를 검토한 뒤 전송을 승인하거나, 직접 전송할 때만 `node tools/captain-pipeline.mjs run agent --send`를 실행해 요청 한 줄을 입력하세요. Google에 작업을 보내 계획을 만들고, Anthropic에 작업과 계획을 보내 초안을 만듭니다. OpenAI에 작업과 두 답변을 보내 최종안을 받습니다. 각 서비스에 사용 기록이 남거나 계정 한도가 차감될 수 있습니다. 민감한 정보는 입력하지 마세요. 중간에 연결을 끊어도 이미 보낸 요청을 회수할 수 없습니다.

## 외부 기기 네 대 연결하기

1. Windows, MacBook, iPad 두 대, 휴대폰에서 개인 Tailscale 계정으로 로그인합니다. [기기 승인](https://tailscale.com/docs/features/access-control/device-management/device-approval)을 켜고 본인 기기를 확인하세요. 기존 연결도 점검하고 접근 규칙을 필요한 기기와 노트북의 HTTPS 포트로 제한하세요.
2. Windows에서 `local`을 종료한 뒤 `node tools/captain-pipeline.mjs serve`를 실행합니다. 노트북은 켜져 있어야 합니다. 기존 Serve 설정을 먼저 확인하고 다른 서비스가 없는 경우에만 별도 터미널에서 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)로 `tailscale serve http://127.0.0.1:4380`을 실행합니다. HTTPS를 처음 설정할 때는 인증서 발급 안내와 기기 이름 공개 범위를 확인하세요. 공개 Funnel과 공유기 포트 개방은 사용하지 마세요. 4377, 4378, 4381을 중계하지 마세요.
3. 해당 기기에서 터미널에 표시된 사설 HTTPS 주소를 엽니다. 등록 터미널에 `pair macbook <해당 기기의 Tailscale IP>`를 입력합니다. iPad는 각각 `ipad1`, `ipad2`, 휴대폰은 `phone`을 씁니다. 실제 IP를 넣고 꺾쇠는 빼세요. 발급된 8자리 코드는 해당 기기에서만 5분간 한 번, 최대 5회 입력할 수 있습니다.
4. 브라우저 인증은 30일입니다. `list`로 등록을 확인하고 `revoke ipad1`처럼 개별 해제합니다. 기기를 분실하면 Tailscale에서도 차단하세요. `exit`로 서비스를 종료하고 별도 터미널의 중계도 종료하세요.

프록시 정보는 노트북의 로컬 프로그램을 신뢰하는 조건에서만 사용합니다. 사설망 사용자의 로그인과 온라인 기기 ID, 등록된 브라우저 쿠키가 모두 일치해야 합니다. 등록 파일에는 기기와 쿠키의 해시, 구분명, 기한만 보관합니다. 고정된 다섯 기기 중 Windows는 로컬 전용입니다. 실제 외부 접속 검증은 집 Wi-Fi를 끈 기기에서 등록 전 차단, 등록 후 접근, 등록 해제 후 차단을 순서대로 확인합니다.

## 아이패드 팡팡이 명령

집 Wi-Fi에서 페어링한 HTTPS 화면을 사용합니다. 로그인 정보와 인증 코드는 직접 PC에 입력하세요. 검토 요청은 서비스에 전달되며 요금이 발생할 수 있습니다. 실행 전 PC 확인 창에서 도구와 요청을 확인하세요.

- 팡팡아 더스크렛 테스트해 줘
- 팡팡아 더스크렛 배포 전 점검해 줘
- 팡팡아 더스크렛 서버 점검해 줘
- 팡팡아 더스크렛 도커 점검해 줘
- 팡팡아 더스크렛 터미널 열어 줘
- 팡팡아 더스크렛 우분투 열어 줘
- 팡팡아 더스크렛 로그인 상태
- 팡팡아 제미나이 로그인 창 열어 줘
- 팡팡아 안티그래비티 로그인 창 열어 줘
- 팡팡아 제미나이 검토 모바일 접근성 점검 순서
- 팡팡아 안티그래비티 검토 오류 재현 방법
- 팡팡아 코덱스 검토 테스트 누락 항목
- 팡팡아 더스크렛 검토 배포 계획
- 팡팡아 더스크렛 작업 결과
- 팡팡아 더스크렛 감시 상태

‘지피티 화면에서 컴퓨터 유즈로 현재 창을 확인해 줘’ 또는 ‘안티그래비티 화면에서 컴퓨터 유즈로 현재 창을 확인해 줘’처럼 앱을 지정합니다. 기존 Codex 화면 조작 경로가 해당 앱을 대상으로 한 건만 처리합니다. 로그인, 권한이나 제품 설치가 필요하면 PC에서 완료합니다. AI 검토는 제출한 설명만 사용하고 생성된 명령을 자동 실행하지 않습니다.

캡틴 일반 서버가 실행 중이고 로컬 설정 폴더에 dusklet-watch.enabled 파일이 있으면 15초마다 개발 폴더 HEAD를 확인합니다. 신뢰하는 코드만 체크아웃하세요. 이 파일의 이름을 바꾸면 새 검사를 중지합니다. 감시 중에는 현재 작업 트리의 테스트 코드가 실행됩니다. 결과는 메모리에만 남습니다.

## 음성으로 팀에 검토 맡기기

아이패드의 페어링된 HTTPS 화면에서 팡팡이 캐릭터를 누르고 말합니다. 일반 음성 질문은 PC에 설정된 Dot 대화로 전달을 요청합니다. 기존 명령과 카메라, 직접 지정한 GPT 질문은 각 전용 경로를 사용합니다. 대기열 등록만 확인되면 답변이 확인될 때까지 자동 재전송하지 않습니다.

“아이패드 음성 버튼을 여러 번 눌러도 괜찮은지 셋이 검토해 줘”처럼 말하면 사용성 검토와 기술 검토 후 Codex가 종합합니다. 별도 Gemini CLI 인증 기록이 없을 때는 Antigravity로 Gemini Neon과 Helium을 호출합니다. 제출 전 PC에서 검토할 주제와 대상 서비스를 확인합니다. 두 모델 모두 기본 할당량만 사용하며 5시간 또는 주간 한도가 소진되거나 조회되지 않으면 해당 호출을 중단합니다. OpenAI의 사용량은 별도입니다.

“안티그래비티 한도 알려 줘”로 남은 비율을 확인합니다. “그거 셋이 나눠서 봐줘”는 같은 탭의 직전 주제를 이용합니다. 주제가 없으면 다시 물어봅니다. “아까 시킨 거 결과 어떻게 됐어?”로 같은 탭에서 최근 10분 내 보고를 확인합니다.

VS Code의 NPM Scripts 또는 터미널에서 npm run captain:check, captain:status, captain:quota, captain:docker, captain:verify, captain:gate를 사용합니다. 로컬 설정과 계정 정보는 Git에 넣지 않습니다.
