import { TOOL_GUIDES, type ScriptShell } from '@astelume/core-sdk'

const { dsh, gemini } = TOOL_GUIDES
const command = 'dsh plugin --profile web add '
const file = '.\\' + dsh.package + '-' + dsh.version + '.tgz'
export const dshGuide = {
  github: command + dsh.github,
  download: command + dsh.download,
  verify: [
    '& {',
    "  $ErrorActionPreference = 'Stop'",
    "  $release = Invoke-RestMethod -Uri '" + dsh.manifest + "' -MaximumRedirection 0",
    "  if ($release.version -ne '" +
      dsh.version +
      "' -or $release.download -cne '" +
      dsh.download +
      "') { throw 'Unexpected DSH release' }",
    "  $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath '" + file + "').Hash",
    "  if ($digest -ne $release.sha256 -or $digest -ne '" +
      dsh.sha256 +
      "') { throw 'SHA-256 mismatch' }",
    "  Write-Output 'SHA-256 OK'",
    '}',
  ].join('\n'),
  local: command + "(Resolve-Path -LiteralPath '" + file + "').Path",
}

export function geminiScript(shell: ScriptShell) {
  if (shell === 'powershell')
    return [
      '& {',
      "  $key = Read-Host 'Astelume API Key' -AsSecureString",
      '  try {',
      "    if (!$key.Length) { throw 'Missing key' }",
      "    $env:GOOGLE_GEMINI_BASE_URL = '" + gemini.baseUrl + "'",
      "    $env:GEMINI_API_KEY = [System.Net.NetworkCredential]::new('', $key).Password",
      '  } finally { $key.Dispose() }',
      '}',
    ].join('\n')
  return [
    'case $- in *x*) set +x; _astelume_trace=1;; esac',
    'if IFS= read -r -s -p "Astelume API Key: " _astelume_key && [ -n "$_astelume_key" ]; then',
    "  export GOOGLE_GEMINI_BASE_URL='" + gemini.baseUrl + "'",
    '  export GEMINI_API_KEY="$_astelume_key"',
    '  printf "\\n"',
    'else printf "\\nMissing key\\n" >&2; fi',
    'unset _astelume_key',
    'if [ -n "$_astelume_trace" ]; then unset _astelume_trace; set -x; fi',
  ].join('\n')
}
