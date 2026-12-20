$ErrorActionPreference = 'Stop'
$skinCache = if ($env:SKIN_CACHE) { $env:SKIN_CACHE } elseif (Test-Path D:/) { 'D:/BuildCache/CodexSkin' } else { Join-Path $env:LOCALAPPDATA 'CodexSkinBuild' }
$env:CARGO_TARGET_DIR = Join-Path $skinCache 'target'
$env:npm_config_cache = Join-Path $skinCache 'npm'
if (Test-Path D:/BuildTools/VC/Tools/MSVC/14.44.35207) {
$env:CARGO_HOME='D:\Scoop\persist\rustup\.cargo'
$env:RUSTUP_HOME='D:\Scoop\persist\rustup\.rustup'
$env:NSISDIR='D:\Scoop\apps\nsis\current'
$env:VCToolsInstallDir='D:\BuildTools\VC\Tools\MSVC\14.44.35207\'
$env:WindowsSdkDir='D:\BuildTools\SDK\c\'
$env:WindowsSDKVersion='10.0.26100.0\'
$env:VCINSTALLDIR='D:\BuildTools\VC\'
$env:VSCMD_ARG_TGT_ARCH='x64'
$env:VSCMD_ARG_HOST_ARCH='x64'
$env:VisualStudioVersion='17.0'
$env:PATH="${env:VCToolsInstallDir}bin\Hostx64\x64;${env:WindowsSdkDir}bin\${env:WindowsSDKVersion}x64;${env:CARGO_HOME}\bin;${env:NSISDIR};$env:PATH"
$winIncludes="${env:WindowsSdkDir}Include\${env:WindowsSDKVersion}"
$env:INCLUDE="${env:VCToolsInstallDir}include;${winIncludes}ucrt;${winIncludes}shared;${winIncludes}um;${winIncludes}winrt;${winIncludes}cppwinrt"
$env:LIB="${env:VCToolsInstallDir}lib\x64;${env:WindowsSdkDir}um\x64;${env:WindowsSdkDir}ucrt\x64"
$env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER="${env:VCToolsInstallDir}bin\Hostx64\x64\link.exe"
$env:CC_x86_64_pc_windows_msvc='cl.exe'
$env:CXX_x86_64_pc_windows_msvc='cl.exe'
$env:AR_x86_64_pc_windows_msvc='lib.exe'
}
