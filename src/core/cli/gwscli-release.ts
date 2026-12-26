// SHA-256 of the Google LLC Authenticode-verified Windows artifacts, not
// vendor-published digests. See README for the pin refresh procedure.
const releases = [
  {
    version: '1.0.24.1047115588',
    x64: '509147fc3c781bb5016158349d4414245eca7ef490c78c3e3c53d09a7286c14e',
    arm64: 'bbc368c8521be8482f872409e28bc0b3219363f810e855a3db5b1070a7fb6c03',
  },
]

export function windowsRelease(platform: string, arch: string) {
  if (platform !== 'win32' || (arch !== 'x64' && arch !== 'arm64')) {
    throw new Error('Managed installation requires Windows x64 or ARM64.')
  }
  const folder = arch === 'arm64' ? 'windows_arm64' : 'windows'
  return {
    url: `https://dl.google.com/workspace-cli/${folder}/gwscli.exe`,
    current: releases[0][arch],
    versions: new Map(releases.map((r) => [r[arch], r.version])),
  }
}
