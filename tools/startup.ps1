# Registration is opt-in. Only the current user's own shortcut is managed here.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Enable', 'Disable')]
    [string]$Action
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$description = 'Captain Agent - Current user startup (tools/startup.ps1)'
$launchArguments = '--startup'

function Assert-CaptainDirectory([string]$Path) {
    if ($Path -notmatch '^[A-Za-z]:\\' -or -not [IO.Directory]::Exists($Path)) {
        throw '로컬 폴더 경로를 확인해 주세요.'
    }
    $folder = [IO.DirectoryInfo]::new($Path)
    while ($null -ne $folder) {
        if ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw '연결된 폴더에서는 자동 시작 설정을 변경할 수 없어요.'
        }
        $folder = $folder.Parent
    }
}

function Assert-CaptainFile([string]$Path) {
    if (-not [IO.File]::Exists($Path) -or
        ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint)) {
        throw '프로젝트 파일 또는 바로가기 경로를 확인해 주세요.'
    }
}

function Assert-CaptainProject([string]$Root) {
    $manifest = [IO.Path]::Combine($Root, 'package.json')
    $launcher = [IO.Path]::Combine($Root, 'Captain Agent.cmd')
    $server = [IO.Path]::Combine($Root, 'server')
    Assert-CaptainDirectory $server
    Assert-CaptainFile $manifest
    Assert-CaptainFile $launcher
    Assert-CaptainFile ([IO.Path]::Combine($server, 'main.mjs'))
    $package = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($manifest))
    $script = [IO.File]::ReadAllText($launcher)
    if ($package.name -cne 'captain-agent' -or $package.scripts.start -cne 'node server/main.mjs' -or
        $script -notmatch 'server[\\/]main\.mjs' -or $script -notmatch '--startup') {
        throw 'Captain Agent의 프로젝트 정보와 시작 파일을 확인해 주세요.'
    }
}

function Test-CaptainShortcut($Link, [string]$Root) {
    $target = [IO.Path]::Combine($Root, 'Captain Agent.cmd')
    return ($Link.Description -ceq $description -and
        $Link.Arguments -ceq $launchArguments -and
        [string]::Equals($Link.TargetPath, $target, [StringComparison]::OrdinalIgnoreCase) -and
        [string]::Equals($Link.WorkingDirectory, $Root, [StringComparison]::OrdinalIgnoreCase))
}

function Add-CaptainShortcut($Shell, [string]$Root, [string]$Destination) {
    # Save and verify privately, then copy without overwriting a colliding name.
    $temp = [IO.Path]::Combine([IO.Path]::GetTempPath(), ('captain-agent-' + [Guid]::NewGuid().ToString('N') + '.lnk'))
    if ([IO.File]::Exists($temp) -or [IO.Directory]::Exists($temp)) {
        throw '임시 바로가기를 만들 수 없어요.'
    }
    $saved = $false
    try {
        $link = $Shell.CreateShortcut($temp)
        $link.TargetPath = [IO.Path]::Combine($Root, 'Captain Agent.cmd')
        $link.WorkingDirectory = $Root
        $link.Arguments = $launchArguments
        $link.Description = $description
        $link.WindowStyle = 7
        $link.Save()
        $saved = $true
        Assert-CaptainFile $temp
        if (-not (Test-CaptainShortcut ($Shell.CreateShortcut($temp)) $Root)) {
            throw '바로가기의 대상과 시작 위치를 확인할 수 없어요.'
        }
        [IO.File]::Copy($temp, $Destination, $false)
    }
    finally {
        if ($saved) { [IO.File]::Delete($temp) }
    }
}

try {
    Assert-CaptainDirectory $PSScriptRoot
    $project = [IO.Directory]::GetParent($PSScriptRoot).FullName
    if ($PSCommandPath -ine [IO.Path]::Combine($project, 'tools', 'startup.ps1')) {
        throw '프로젝트의 자동 시작 설정 도구를 사용해 주세요.'
    }
    if ($Action -eq 'Enable') { Assert-CaptainProject $project }
    $folder = [Environment]::GetFolderPath([Environment+SpecialFolder]::Startup)
    Assert-CaptainDirectory $folder
    $path = [IO.Path]::Combine($folder, 'Captain Agent.lnk')
    if (-not [IO.File]::Exists($path) -and $Action -eq 'Disable') {
        Write-Host '현재 사용자에게 등록된 Captain Agent 바로가기가 없어요.'
        exit 0
    }

    $shell = New-Object -ComObject WScript.Shell
    if ([IO.File]::Exists($path)) {
        Assert-CaptainFile $path
        if (-not (Test-CaptainShortcut ($shell.CreateShortcut($path)) $project)) {
            throw '같은 이름의 다른 바로가기가 있어요. 기존 항목은 변경하지 않았어요.'
        }
        if ($Action -eq 'Disable') {
            [IO.File]::Delete($path)
            Write-Host '로그인할 때 자동으로 시작하지 않도록 설정했어요. 실행 중인 앱은 그대로 유지돼요.'
        } else {
            Write-Host '이 프로젝트는 이미 현재 사용자의 자동 시작 항목에 등록돼 있어요.'
        }
    } else {
        Add-CaptainShortcut $shell $project $path
        Write-Host '다음 Windows 로그인부터 Captain Agent가 최소화된 창에서 시작돼요.'
        Write-Host '해제하려면 이 폴더에서 자동 시작 해제.cmd를 실행하세요.'
    }
    Write-Host ('바로가기 경로  ' + $path)
    exit 0
} catch {
    [Console]::Error.WriteLine('자동 시작 설정을 변경하지 못했어요. ' + $_.Exception.Message)
    exit 1
}
