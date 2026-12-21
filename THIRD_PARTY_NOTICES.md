# Captain Agent의 오픈소스 사용 내역

Captain Agent에서 직접 작성한 코드는 [MIT 라이선스](LICENSE)를 따릅니다. 아래 패키지와 글꼴, 아이콘에는 각각의 라이선스가 적용됩니다.

## 로컬 도구 연동

[OpenAI Codex CLI](https://github.com/openai/codex)는 [Apache License 2.0](https://github.com/openai/codex/blob/main/LICENSE)으로 공개된 도구입니다. Captain Agent는 사용자가 설치한 CLI를 호출하며 바이너리를 재배포하지 않습니다. ChatGPT, Dot 및 Computer Use 서비스에는 각 서비스의 약관과 사용량 제한이 적용됩니다.

## 집 Wi-Fi 주소

등록한 집에서 노트북의 로컬 이름을 알릴 때 [dns-packet 5.6.1](https://github.com/mafintosh/dns-packet)과 [@leichtgewicht/ip-codec 2.0.5](https://github.com/martinheidegger/ip-codec)를 사용합니다. 두 패키지 모두 MIT 라이선스이며 npm 설치본의 각 패키지에 원문이 포함됩니다.

## 노트북 음성 인식

[선택 설치](GUIDE.ko.md#노트북에서-음성-인식하기) 시 아래 구성 요소를 사용합니다. Python 패키지와 모델 파일은 저장소와 배포용 ZIP에 포함하지 않습니다.

| 구성 요소 | 라이선스 | 용도 |
| --- | --- | --- |
| [OpenAI Whisper](https://github.com/openai/whisper#license) · [ggml-small-q5_1.bin](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-small-q5_1.bin) | MIT | 한국어와 영어를 인식하는 다국어 모델의 양자화 버전 |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) · [pywhispercpp 1.5.1](https://pypi.org/project/pywhispercpp/1.5.1/) | MIT | 노트북에서 모델 실행 및 Python 연동 |
| [NumPy 2.5.5](https://pypi.org/project/numpy/2.5.5/) | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 | PCM 음성 데이터를 모델 입력으로 변환 |

설치된 패키지와 그 의존성의 개별 고지는 `.local/screen-speech/deps/` 아래 각 `*.dist-info` 폴더에서 확인할 수 있습니다.

## 브라우저에 제공하는 아이콘과 글꼴

서버는 설치된 패키지에서 화면에 필요한 아이콘과 글꼴을 읽어 브라우저로 보냅니다. 다음 파일에는 각 패키지의 저작권 고지와 라이선스 원문이 들어 있습니다.

- [Lucide와 Feather](notices/lucide.txt) · Lucide 아이콘은 ISC 라이선스를 따릅니다. 원문에 열거된 Feather 기반 아이콘에는 MIT 라이선스가 적용됩니다.
- [Pretendard Variable](notices/pretendard.txt) · SIL Open Font License 1.1
- [Racing Sans One](notices/racing-sans-one.txt) · SIL Open Font License 1.1

## 직접 사용하는 패키지

이 목록은 [package-lock.json](package-lock.json)에 기록된 버전과 라이선스를 기준으로 합니다. 패키지 이름을 누르면 해당 버전의 npm 배포 파일을 내려받을 수 있습니다.

| 패키지 | 버전 | 라이선스 | 용도 |
| --- | --- | --- | --- |
| [lucide](https://registry.npmjs.org/lucide/-/lucide-1.94.0.tgz) | 1.94.0 | ISC | 메뉴와 버튼에 표시하는 SVG 아이콘 |
| [pretendard](https://registry.npmjs.org/pretendard/-/pretendard-1.3.9.tgz) | 1.3.9 | OFL-1.1 | 한국어 본문과 입력란에 쓰는 가변 글꼴 |
| [@fontsource/racing-sans-one](https://registry.npmjs.org/@fontsource/racing-sans-one/-/racing-sans-one-5.3.1.tgz) | 5.3.1 | OFL-1.1 | 앱 이름과 캐릭터 반응 표시에 쓰는 영문 글꼴 |
| [qrcode](https://registry.npmjs.org/qrcode/-/qrcode-1.5.4.tgz) | 1.5.4 | MIT | 같은 네트워크의 기기를 연결할 때 사용하는 QR 코드 생성 |
| [web-push](https://registry.npmjs.org/web-push/-/web-push-4.0.0.tgz) | 4.0.0 | MPL-2.0 | 웹 푸시용 키 생성과 알림 전송 |
| [playwright-core](https://registry.npmjs.org/playwright-core/-/playwright-core-1.66.1.tgz) | 1.66.1 | Apache-2.0 | 개발용 · 브라우저에서 화면과 사용자 동작을 자동으로 검사 |
| [sharp](https://registry.npmjs.org/sharp/-/sharp-0.35.6.tgz) | 0.35.6 | Apache-2.0 | 개발용 · 아이콘과 캐릭터 이미지의 변환, 압축 및 결과 검증 |

## 간접 의존성

위 패키지가 사용하는 라이브러리입니다. 이 저장소에는 npm 패키지의 코드나 바이너리를 포함하지 않습니다. 개발 도구의 선택 패키지는 운영체제와 CPU에 따라 설치 여부가 달라집니다.

### 앱 실행

| 패키지 | 버전 | 라이선스 |
| --- | --- | --- |
| [agent-base](https://registry.npmjs.org/agent-base/-/agent-base-9.0.0.tgz) | 9.0.0 | MIT |
| [ansi-regex](https://registry.npmjs.org/ansi-regex/-/ansi-regex-5.0.1.tgz) | 5.0.1 | MIT |
| [ansi-styles](https://registry.npmjs.org/ansi-styles/-/ansi-styles-4.3.0.tgz) | 4.3.0 | MIT |
| [asn1.js](https://registry.npmjs.org/asn1.js/-/asn1.js-5.4.1.tgz) | 5.4.1 | MIT |
| [bn.js](https://registry.npmjs.org/bn.js/-/bn.js-4.12.5.tgz) | 4.12.5 | MIT |
| [buffer-equal-constant-time](https://registry.npmjs.org/buffer-equal-constant-time/-/buffer-equal-constant-time-1.0.1.tgz) | 1.0.1 | BSD-3-Clause |
| [camelcase](https://registry.npmjs.org/camelcase/-/camelcase-5.3.1.tgz) | 5.3.1 | MIT |
| [cliui](https://registry.npmjs.org/cliui/-/cliui-6.0.0.tgz) | 6.0.0 | ISC |
| [color-convert](https://registry.npmjs.org/color-convert/-/color-convert-2.0.1.tgz) | 2.0.1 | MIT |
| [color-name](https://registry.npmjs.org/color-name/-/color-name-1.1.4.tgz) | 1.1.4 | MIT |
| [debug](https://registry.npmjs.org/debug/-/debug-4.4.3.tgz) | 4.4.3 | MIT |
| [decamelize](https://registry.npmjs.org/decamelize/-/decamelize-1.2.0.tgz) | 1.2.0 | MIT |
| [dijkstrajs](https://registry.npmjs.org/dijkstrajs/-/dijkstrajs-1.0.3.tgz) | 1.0.3 | MIT |
| [ecdsa-sig-formatter](https://registry.npmjs.org/ecdsa-sig-formatter/-/ecdsa-sig-formatter-1.0.11.tgz) | 1.0.11 | Apache-2.0 |
| [emoji-regex](https://registry.npmjs.org/emoji-regex/-/emoji-regex-8.0.0.tgz) | 8.0.0 | MIT |
| [find-up](https://registry.npmjs.org/find-up/-/find-up-4.1.0.tgz) | 4.1.0 | MIT |
| [get-caller-file](https://registry.npmjs.org/get-caller-file/-/get-caller-file-2.0.5.tgz) | 2.0.5 | ISC |
| [http_ece](https://registry.npmjs.org/http_ece/-/http_ece-1.2.1.tgz) | 1.2.1 | MIT |
| [https-proxy-agent](https://registry.npmjs.org/https-proxy-agent/-/https-proxy-agent-9.1.0.tgz) | 9.1.0 | MIT |
| [inherits](https://registry.npmjs.org/inherits/-/inherits-2.0.4.tgz) | 2.0.4 | ISC |
| [is-fullwidth-code-point](https://registry.npmjs.org/is-fullwidth-code-point/-/is-fullwidth-code-point-3.0.0.tgz) | 3.0.0 | MIT |
| [jwa](https://registry.npmjs.org/jwa/-/jwa-2.0.1.tgz) | 2.0.1 | MIT |
| [jws](https://registry.npmjs.org/jws/-/jws-4.0.1.tgz) | 4.0.1 | MIT |
| [locate-path](https://registry.npmjs.org/locate-path/-/locate-path-5.0.0.tgz) | 5.0.0 | MIT |
| [minimalistic-assert](https://registry.npmjs.org/minimalistic-assert/-/minimalistic-assert-1.0.1.tgz) | 1.0.1 | ISC |
| [ms](https://registry.npmjs.org/ms/-/ms-2.1.3.tgz) | 2.1.3 | MIT |
| [p-limit](https://registry.npmjs.org/p-limit/-/p-limit-2.3.0.tgz) | 2.3.0 | MIT |
| [p-locate](https://registry.npmjs.org/p-locate/-/p-locate-4.1.0.tgz) | 4.1.0 | MIT |
| [p-try](https://registry.npmjs.org/p-try/-/p-try-2.2.0.tgz) | 2.2.0 | MIT |
| [path-exists](https://registry.npmjs.org/path-exists/-/path-exists-4.0.0.tgz) | 4.0.0 | MIT |
| [pngjs](https://registry.npmjs.org/pngjs/-/pngjs-5.0.0.tgz) | 5.0.0 | MIT |
| [proxy-agent-negotiate](https://registry.npmjs.org/proxy-agent-negotiate/-/proxy-agent-negotiate-1.1.0.tgz) | 1.1.0 | MIT |
| [require-directory](https://registry.npmjs.org/require-directory/-/require-directory-2.1.1.tgz) | 2.1.1 | MIT |
| [require-main-filename](https://registry.npmjs.org/require-main-filename/-/require-main-filename-2.0.0.tgz) | 2.0.0 | ISC |
| [safe-buffer](https://registry.npmjs.org/safe-buffer/-/safe-buffer-5.2.1.tgz) | 5.2.1 | MIT |
| [safer-buffer](https://registry.npmjs.org/safer-buffer/-/safer-buffer-2.1.2.tgz) | 2.1.2 | MIT |
| [set-blocking](https://registry.npmjs.org/set-blocking/-/set-blocking-2.0.0.tgz) | 2.0.0 | ISC |
| [string-width](https://registry.npmjs.org/string-width/-/string-width-4.2.3.tgz) | 4.2.3 | MIT |
| [strip-ansi](https://registry.npmjs.org/strip-ansi/-/strip-ansi-6.0.1.tgz) | 6.0.1 | MIT |
| [which-module](https://registry.npmjs.org/which-module/-/which-module-2.0.1.tgz) | 2.0.1 | ISC |
| [wrap-ansi](https://registry.npmjs.org/wrap-ansi/-/wrap-ansi-6.2.0.tgz) | 6.2.0 | MIT |
| [y18n](https://registry.npmjs.org/y18n/-/y18n-4.0.3.tgz) | 4.0.3 | ISC |
| [yargs](https://registry.npmjs.org/yargs/-/yargs-15.4.1.tgz) | 15.4.1 | MIT |
| [yargs-parser](https://registry.npmjs.org/yargs-parser/-/yargs-parser-18.1.3.tgz) | 18.1.3 | ISC |

### 개발 및 테스트

| 패키지 | 버전 | 라이선스 |
| --- | --- | --- |
| [@img/colour](https://registry.npmjs.org/@img/colour/-/colour-1.1.0.tgz) | 1.1.0 | MIT |
| [detect-libc](https://registry.npmjs.org/detect-libc/-/detect-libc-2.1.2.tgz) | 2.1.2 | Apache-2.0 |
| [semver](https://registry.npmjs.org/semver/-/semver-7.8.6.tgz) | 7.8.6 | ISC |

### 개발 도구의 선택 패키지

| 패키지 | 버전 | 라이선스 |
| --- | --- | --- |
| [@emnapi/runtime](https://registry.npmjs.org/@emnapi/runtime/-/runtime-1.11.3.tgz) | 1.11.3 | MIT |
| [@img/sharp-darwin-arm64](https://registry.npmjs.org/@img/sharp-darwin-arm64/-/sharp-darwin-arm64-0.35.6.tgz) | 0.35.6 | Apache-2.0 |
| [@img/sharp-darwin-x64](https://registry.npmjs.org/@img/sharp-darwin-x64/-/sharp-darwin-x64-0.35.6.tgz) | 0.35.6 | Apache-2.0 |
| [@img/sharp-freebsd-wasm32](https://registry.npmjs.org/@img/sharp-freebsd-wasm32/-/sharp-freebsd-wasm32-0.35.6.tgz) | 0.35.6 | Apache-2.0 |
| [@img/sharp-libvips-darwin-arm64](https://registry.npmjs.org/@img/sharp-libvips-darwin-arm64/-/sharp-libvips-darwin-arm64-1.3.5.tgz) | 1.3.5 | LGPL-3.0-or-later |
| [@img/sharp-libvips-darwin-x64](https://registry.npmjs.org/@img/sharp-libvips-darwin-x64/-/sharp-libvips-darwin-x64-1.3.5.tgz) | 1.3.5 | LGPL-3.0-or-later |
| [@img/sharp-libvips-linux-arm](https://registry.npmjs.org/@img/sharp-libvips-linux-arm/-/sharp-libvips-linux-arm-1.3.5.tgz) | 1.3.5 | LGPL-3.0-or-later |
| [@img/sharp-libvips-linux-arm64](https://registry.npmjs.org/@img/sharp-libvips-linux-arm64/-/sharp-libvips-linux-arm64-1.3.5.tgz) | 1.3.5 | LGPL-3.0-or-later |
| [@img/sharp-libvips-linux-ppc64](https://registry.npmjs.org/@img/sharp-libvips-linux-ppc64/-/sharp-libvips-linux-ppc64-1.3.5.tgz) | 1.3.5 | LGPL-3.0-or-later |
| [@img/sharp-libvips-linux-riscv64](https://registry.npmjs.org/@img/sharp-libvips-linux-riscv64/-/sharp-libvips-linux-riscv64-1.3.5.tgz) | 1.3.5 | LGPL-3.0-or-later |
| [@img/sharp-libvips-linux-s390x](https://registry.npmjs.org/@img/sharp-libvips-linux-s390x/-/sharp-libvips-linux-s390x-1.3.5.tgz) | 1.3.5 | LGPL-3.0-or-later |
| [@img/sharp-libvips-linux-x64](https://registry.npmjs.org/@img/sharp-libvips-linux-x64/-/sharp-libvips-linux-x64-1.3.5.tgz) | 1.3.5 | LGPL-3.0-or-later |
| [@img/sharp-libvips-linuxmusl-arm64](https://registry.npmjs.org/@img/sharp-libvips-linuxmusl-arm64/-/sharp-libvips-linuxmusl-arm64-1.3.5.tgz) | 1.3.5 | LGPL-3.0-or-later |
| [@img/sharp-libvips-linuxmusl-x64](https://registry.npmjs.org/@img/sharp-libvips-linuxmusl-x64/-/sharp-libvips-linuxmusl-x64-1.3.5.tgz) | 1.3.5 | LGPL-3.0-or-later |
| [@img/sharp-linux-arm](https://registry.npmjs.org/@img/sharp-linux-arm/-/sharp-linux-arm-0.35.6.tgz) | 0.35.6 | Apache-2.0 |
| [@img/sharp-linux-arm64](https://registry.npmjs.org/@img/sharp-linux-arm64/-/sharp-linux-arm64-0.35.6.tgz) | 0.35.6 | Apache-2.0 |
| [@img/sharp-linux-ppc64](https://registry.npmjs.org/@img/sharp-linux-ppc64/-/sharp-linux-ppc64-0.35.6.tgz) | 0.35.6 | Apache-2.0 |
| [@img/sharp-linux-riscv64](https://registry.npmjs.org/@img/sharp-linux-riscv64/-/sharp-linux-riscv64-0.35.6.tgz) | 0.35.6 | Apache-2.0 |
| [@img/sharp-linux-s390x](https://registry.npmjs.org/@img/sharp-linux-s390x/-/sharp-linux-s390x-0.35.6.tgz) | 0.35.6 | Apache-2.0 |
| [@img/sharp-linux-x64](https://registry.npmjs.org/@img/sharp-linux-x64/-/sharp-linux-x64-0.35.6.tgz) | 0.35.6 | Apache-2.0 |
| [@img/sharp-linuxmusl-arm64](https://registry.npmjs.org/@img/sharp-linuxmusl-arm64/-/sharp-linuxmusl-arm64-0.35.6.tgz) | 0.35.6 | Apache-2.0 |
| [@img/sharp-linuxmusl-x64](https://registry.npmjs.org/@img/sharp-linuxmusl-x64/-/sharp-linuxmusl-x64-0.35.6.tgz) | 0.35.6 | Apache-2.0 |
| [@img/sharp-wasm32](https://registry.npmjs.org/@img/sharp-wasm32/-/sharp-wasm32-0.35.6.tgz) | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later AND MIT |
| [@img/sharp-webcontainers-wasm32](https://registry.npmjs.org/@img/sharp-webcontainers-wasm32/-/sharp-webcontainers-wasm32-0.35.6.tgz) | 0.35.6 | Apache-2.0 |
| [@img/sharp-win32-arm64](https://registry.npmjs.org/@img/sharp-win32-arm64/-/sharp-win32-arm64-0.35.6.tgz) | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later |
| [@img/sharp-win32-ia32](https://registry.npmjs.org/@img/sharp-win32-ia32/-/sharp-win32-ia32-0.35.6.tgz) | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later |
| [@img/sharp-win32-x64](https://registry.npmjs.org/@img/sharp-win32-x64/-/sharp-win32-x64-0.35.6.tgz) | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later |
| [tslib](https://registry.npmjs.org/tslib/-/tslib-2.9.1.tgz) | 2.9.1 | 0BSD |
