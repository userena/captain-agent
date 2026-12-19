import { execFile, spawn } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import { win32 } from 'node:path';
import { promisify } from 'node:util';

const windows = process.env.SystemRoot || 'C:\\Windows';
const system = win32.join(windows, 'System32');
const powershell = win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const exec = promisify(execFile);

// Only the three volume keys are used. INPUT's union must also fit MOUSEINPUT
// to get the correct native size on both 32-bit and 64-bit Windows.
const desktop = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CaptainAgentPC {
  [StructLayout(LayoutKind.Sequential)]
  struct Keyboard { public ushort key, scan; public uint flags, time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Sequential)]
  struct Mouse { public int x, y; public uint data, flags, time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Explicit)]
  struct Payload {
    [FieldOffset(0)] public Keyboard keyboard;
    [FieldOffset(0)] public Mouse mouse;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Input { public uint type; public Payload payload; }
  [DllImport("user32.dll")] public static extern bool LockWorkStation();
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] events, int size);
  public static bool Volume(ushort key) {
    var down = new Input { type = 1 };
    down.payload.keyboard.key = key;
    down.payload.keyboard.flags = 1; // extended key
    var up = down;
    up.payload.keyboard.flags |= 2; // key up
    return SendInput(2, new Input[] { down, up }, Marshal.SizeOf(typeof(Input))) == 2;
  }
}
'@
`;

const commands = new Map([
  ['calculator', { file: win32.join(system, 'calc.exe'), message: '계산기를 열어 달라고 요청했어요.' }],
  ['notepad', { file: win32.join(system, 'notepad.exe'), message: '메모장을 열어 달라고 요청했어요.' }],
  ['explorer', { file: win32.join(windows, 'explorer.exe'), message: '파일 탐색기를 열어 달라고 요청했어요.' }],
  ['mute', { call: 'Volume(0xAD)', message: '음소거 전환 키를 보냈어요.' }],
  ['louder', { call: 'Volume(0xAF)', message: '볼륨을 한 단계 올리도록 요청했어요.' }],
  ['quieter', { call: 'Volume(0xAE)', message: '볼륨을 한 단계 내리도록 요청했어요.' }],
  ['lock', { call: 'LockWorkStation()', message: 'Windows에 화면 잠금을 요청했어요.' }],
  // The app handles the cancellable delay. A nonzero Windows /t implies /f.
  ['shutdown', {
    file: win32.join(system, 'shutdown.exe'), args: ['/s', '/t', '0'],
    message: 'Windows에 컴퓨터 종료를 요청했어요.',
  }],
]);

async function launch(file, args, options) {
  if (!options.detached) return exec(file, args, options);
  // A visible app should survive the server and must not hold a request open.
  await new Promise((resolve, reject) => {
    const app = spawn(file, args, options);
    app.once('error', reject);
    app.once('spawn', () => {
      app.unref();
      resolve();
    });
  });
}

function gib(bytes) {
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}

async function status() {
  const memory = `메모리 ${gib(os.totalmem())} 중 ${gib(os.freemem())} 사용 가능`;
  let disk = '디스크 여유 공간을 확인할 수 없어요.';
  try {
    const { blocks, bsize, bavail } = await statfs(os.platform() === 'win32' ? windows : '/');
    disk = `시스템 디스크 ${gib(blocks * bsize)} 중 ${gib(bavail * bsize)} 남음`;
  } catch {
    // Keep the OS and memory summary if disk statistics are unavailable.
  }
  return [os.version(), memory, disk].join('\n');
}

export function createPC({ name = '내 컴퓨터' } = {}, runner = launch) {
  const supported = os.platform() === 'win32';
  return {
    async list() {
      const actions = supported ? ['status', ...commands.keys()] : ['status'];
      return [{ id: 'pc', name, kind: 'pc', online: true, actions }];
    },
    async run(id, action) {
      if (id !== 'pc') throw new Error('등록된 컴퓨터를 선택해 주세요.');
      if (action === 'status') return status();
      const command = commands.get(action);
      if (!command) throw new Error('지원하지 않는 PC 명령이에요.');
      if (!supported) throw new Error('이 명령은 Windows에서만 사용할 수 있어요.');
      try {
        if (command.args) {
          await runner(command.file, [...command.args], {
            shell: false, windowsHide: true, timeout: 8000, maxBuffer: 65536,
          });
        } else if (command.file) {
          await runner(command.file, [], { shell: false, detached: true, stdio: 'ignore' });
        } else {
          // command.call is a fixed expression from the map, never a request field.
          const script = desktop + `if (-not [CaptainAgentPC]::${command.call}) { exit 1 }`;
          await runner(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
            shell: false, windowsHide: true, timeout: 8000, maxBuffer: 65536,
          });
        }
      } catch (error) {
        if (error?.killed) throw new Error('PC 응답 시간이 초과됐어요. 실행 여부를 확인해 주세요.');
        throw new Error('PC 명령을 실행하지 못했어요. Windows 로그인 상태와 앱을 확인해 주세요.');
      }
      return command.message;
    },
  };
}
