import { execFile } from 'node:child_process';
import { isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const wifiName = /^(?:Wi[-‐‑ ]?Fi|WLAN|Wireless Network Connection|무선 네트워크 연결|무선 ?(?:LAN|랜)|와이파이)(?: \d+)?$/i;

function ipv4(value) {
  if (typeof value !== 'string' || !isIPv4(value)) return null;
  return value.split('.').reduce((sum, octet) => sum * 256 + Number(octet), 0);
}

export function isNeighbor(ip, network) {
  const peer = ipv4(ip);
  const local = ipv4(network?.address);
  const mask = ipv4(network?.netmask);
  if (peer === null || local === null || mask === null) return false;

  // Require a contiguous mask and usable addresses inside a single RFC 1918 range.
  const host = ~mask >>> 0;
  if (host < 3 || (host & (host + 1)) !== 0) return false;
  const privateBits = local >>> 24 === 10 ? 8
    : local >>> 20 === 0xac1 ? 12 : local >>> 16 === 0xc0a8 ? 16 : 0;
  if (!privateBits || Math.clz32(host) < privateBits) return false;
  const usable = value => (value & host) !== 0 && (value & host) !== host;
  return (peer & mask) === (local & mask) && usable(peer) && usable(local);
}

export function wifiNetwork(interfaces = os.networkInterfaces()) {
  let found = null;
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!wifiName.test(name)) continue;
    for (const entry of entries ?? []) {
      if (entry.internal || (entry.family !== 'IPv4' && entry.family !== 4)) continue;
      if (!isNeighbor(entry.address, entry)) continue;
      if (found) return null; // Ambiguous bindings must not open another interface.
      const { address, netmask, mac } = entry;
      found = { name, address, netmask, mac };
    }
  }
  return found;
}

// Windows PowerShell 5.1 exposes WinRT. The adapter GUID is not a network ID:
// match the live WLAN adapter first, then hash its connected network and profile.
const profileScript = `
$ErrorActionPreference = 'Stop'
$adapter = @([System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
  $_.NetworkInterfaceType -eq 'Wireless80211' -and $_.OperationalStatus -eq 'Up' -and
  $_.Name -eq $env:CAPTAIN_AGENT_WIFI_NAME -and $_.GetPhysicalAddress().ToString() -eq $env:CAPTAIN_AGENT_WIFI_MAC
})
if ($adapter.Count -ne 1) { exit 1 }
$addresses = @($adapter[0].GetIPProperties().UnicastAddresses | Where-Object {
  $_.Address.ToString() -eq $env:CAPTAIN_AGENT_WIFI_ADDRESS -and $_.IPv4Mask.ToString() -eq $env:CAPTAIN_AGENT_WIFI_MASK
})
if ($addresses.Count -ne 1) { exit 1 }
$profiles = @([Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime]::GetConnectionProfiles() | Where-Object {
  $_.IsWlanConnectionProfile -and $_.GetNetworkConnectivityLevel() -ne 'None' -and
  $_.NetworkAdapter.NetworkAdapterId -eq [guid]$adapter[0].Id
})
if ($profiles.Count -ne 1) { exit 1 }
$profile = $profiles[0]
$id = $profile.NetworkAdapter.NetworkItem.NetworkId
if (!$id -or $id -eq [guid]::Empty -or $id -eq [guid]$adapter[0].Id -or !$profile.ProfileName) { exit 1 }
$inputBytes = [Text.Encoding]::UTF8.GetBytes($id.ToString() + '|' + $profile.ProfileName)
$digest = [Security.Cryptography.SHA256]::Create().ComputeHash($inputBytes)
[Console]::Write([BitConverter]::ToString($digest).Replace('-', '').ToLowerInvariant())
`;

export async function wifiIdentity(network) {
  if (process.platform !== 'win32' || !network || !wifiName.test(network.name) ||
      !isNeighbor(network.address, network) || !/^([a-f\d]{2}:){5}[a-f\d]{2}$/i.test(network.mac)) return null;
  try {
    const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const { stdout } = await runFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', profileScript], {
      windowsHide: true, timeout: 5000, maxBuffer: 8192, encoding: 'utf8',
      env: {
        ...process.env, CAPTAIN_AGENT_WIFI_NAME: network.name, CAPTAIN_AGENT_WIFI_MAC: network.mac.replaceAll(':', ''),
        CAPTAIN_AGENT_WIFI_ADDRESS: network.address, CAPTAIN_AGENT_WIFI_MASK: network.netmask,
      },
    });
    return /^[a-f0-9]{64}$/.test(stdout) ? stdout : null;
  } catch {
    return null;
  }
}
