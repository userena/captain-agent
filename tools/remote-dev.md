# Captain Agent에서 Mac과 Linux 개발 작업 관리하기

기존 PC에 저장된 별칭은 설치되어 있던 도구를 계속 사용합니다. 원격 도구를 아래 경로로 옮겼다면 기존 설정도 함께 옮기고 PC에서 별칭을 다시 저장하세요.

Windows PC에서 이미 쓰는 OpenSSH 연결로 컴퓨터 한 대를 선택합니다. Mac에서는 Xcode 열기, iOS 시뮬레이터용 빌드와 테스트를 실행할 수 있고 Linux에서는 프로젝트 테스트를 실행할 수 있어요. 프로젝트와 실행 방식은 **원격 컴퓨터에서만** 설정합니다.

## 1. Windows에서 연결 준비

- PC 사용자 계정의 `.ssh/config`에 직접 등록한 `Host` 별칭을 사용하세요. 별칭은 영문자로 시작하며 영문·숫자·밑줄·하이픈으로 63자까지 쓸 수 있어요. 와일드카드나 별도 파일에만 등록한 이름은 목록에 포함되지 않습니다.
- 연결할 컴퓨터를 먼저 확인해 호스트 키가 `known_hosts`에 등록돼 있어야 해요. PC에서 기존 개인 키나 SSH 에이전트를 통해 추가 입력 없이 인증할 수 있어야 합니다. 호스트 키가 달라지면 해당 컴퓨터에서 지문을 확인하세요. [OpenSSH 호스트 키 확인과 비대화형 연결](https://man.openbsd.org/ssh_config)
- 캡틴은 PC에 별칭만 저장합니다. 비밀번호, 키 내용이나 주소를 앱의 별칭 입력란에 붙여넣지 마세요. SSH 포트나 키를 인터넷에 공개할 필요가 없습니다.

## 2. Mac 또는 Linux에서 한 번 설정

Python 3.9 이상을 사용할 수 있는 일반 사용자 계정으로 준비하세요. 해당 계정의 홈에 `.local/share/captain-agent` 폴더를 만들고 [captain-remote.py](captain-remote.py)를 그 안에 복사하세요. 프로젝트 바깥에 두고, 같은 폴더의 `config.json`에 아래 예시 중 자신의 환경에 맞는 내용을 저장하세요.

**Mac**에서는 프로젝트의 실제 절대 경로와 스킴 이름, 설치된 iOS 시뮬레이터의 UDID로 바꾸세요. 프로젝트는 `.xcodeproj` 또는 `.xcworkspace`를 지정합니다. Xcode에서 스킴의 테스트 대상을 준비하고, 터미널에서 `xcrun simctl list devices available`로 시뮬레이터의 UDID를 확인할 수 있어요. [Apple의 시뮬레이터 테스트 안내](https://developer.apple.com/library/archive/technotes/tn2339/_index.html)

```json
{
  "project": "/Projects/Sample/Sample.xcworkspace",
  "scheme": "Sample",
  "simulator": "00000000-0000-0000-0000-000000000000"
}
```

Xcode 열기를 사용하려면 해당 Mac의 데스크톱에 로그인해 두세요. 빌드와 테스트는 지정한 iOS 시뮬레이터의 Debug 구성으로 실행합니다. 실제 기기 설치, 아카이브, 배포 명령은 제공하지 않습니다.

**Linux**에서는 프로젝트 폴더의 절대 경로와 테스트 종류를 지정하세요. `node`는 `node --test`, `unittest`는 Python의 `-m unittest discover`를 실행합니다. 원격 SSH 계정의 검색 경로에 필요한 프로그램이 있어야 해요.

```json
{
  "project": "/Projects/Sample",
  "runner": "node"
}
```

원격 컴퓨터에서 다음 명령으로 본인만 설정을 열거나 바꿀 수 있게 하세요. 설정 파일에는 프로젝트 정보만 적습니다.

```sh
chmod 700 ~/.local/share/captain-agent
chmod 600 ~/.local/share/captain-agent/captain-remote.py ~/.local/share/captain-agent/config.json
```

빌드 단계와 테스트는 원격 계정의 권한으로 프로젝트 코드를 실행합니다. 본인이 확인한 프로젝트에만 연결하고, 민감한 운영 환경의 자격 증명은 해당 계정에서 분리하세요.

## 3. 작업 실행과 확인

1. Windows PC의 Captain Agent에서 SSH 별칭을 저장하고 **상태**로 연결을 확인하세요. 기기와 프로젝트 설정이 맞는지 본 뒤 작업을 선택하고 확인하세요.
2. 한 번에 한 작업만 실행됩니다. **상태**를 다시 누르면 진행 상태와 최근 기록을 최대 12줄까지 볼 수 있어요. 출력에 비밀 정보가 섞일 수 있어 앱에는 실행 시간, 테스트 수, 오류·경고와 종료 코드 등 요약만 표시합니다. 자세한 진단은 원격 컴퓨터에서 확인하세요.
3. **중지**는 이 도구가 실행한 현재 작업에만 적용됩니다. 이미 열린 Xcode 창은 그대로 유지됩니다. 빌드·테스트는 한 시간이 지나면 중지됩니다.
4. 브라우저를 닫거나 별칭을 지워도 시작한 원격 작업은 계속될 수 있어요. 연결이 끊기면 재실행하기 전에 같은 별칭의 상태부터 확인하세요. 별칭을 바꾸려면 기존 작업의 종료 여부를 먼저 확인하세요.
