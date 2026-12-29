import type { ScriptShell } from '@astelume/core-sdk'

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('')

/** Bind a generated transaction to the issued credential without ever placing
 * that credential in shell history, a file or a process argument. Only the
 * encrypted envelope travels with the script. The unlock code is copied
 * separately and entered at a hidden prompt, never interpolated into code. */
export async function bindCommand(script: string, shell: ScriptShell, credential: string) {
  const raw = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
  const envelope = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(credential)),
  )
  // Numeric and hex literals only. Backtick strings survive both shells,
  // including Windows PowerShell's legacy native argument quoting.
  const unlock = [
    'try{if(process.stdout.isTTY||process.stdin.isTTY)process.exit(1)',
    'const h=s=>Buffer.from(s,"hex")',
    'const k=h(require("node:fs").readFileSync(0,"utf8").trim())',
    'const d=require("node:crypto").createDecipheriv("aes-128-gcm",k,h("' + hex(iv) + '"))',
    'const c=h("' + hex(envelope) + '")',
    'd.setAuthTag(c.subarray(-16))',
    'const v=Buffer.concat([d.update(c.subarray(0,-16)),d.final()])',
    'process.stdout.write(v)}catch{process.exit(1)}',
  ]
    .join(';')
    .replaceAll('"', String.fromCharCode(96))
  const node = "node -e '" + unlock + "'"
  const command =
    shell === 'powershell'
      ? [
          '& {',
          "$ErrorActionPreference = 'Stop'",
          script,
          "$code = Read-Host 'Astelume unlock code' -AsSecureString",
          'try {',
          "  $value = [System.Net.NetworkCredential]::new('', $code).Password | " + node,
          "  if ($LASTEXITCODE -ne 0 -or !$value) { throw 'Unlock failed' }",
          '  $env:ASTELUME_API_KEY = $value',
          '} finally { $code.Dispose() }',
          '}',
        ]
      : [
          'if ' + script.trimStart().replace(/^#[^\n]*\n/, ''),
          'then',
          '  case $- in *x*) set +x; _astelume_trace=1;; esac',
          "  if IFS= read -r -s -p 'Astelume unlock code: ' _astelume_code &&",
          '     _astelume_key=$(printf \'%s\' "$_astelume_code" | ' +
            node +
            ') && [ -n "$_astelume_key" ]; then',
          '    export ASTELUME_API_KEY="$_astelume_key"',
          '    printf "\\n"',
          '  else printf "\\nUnlock failed\\n" >&2; fi',
          '  unset _astelume_code _astelume_key',
          '  if [ -n "$_astelume_trace" ]; then unset _astelume_trace; set -x; fi',
          'else printf "Configuration stopped\\n" >&2; fi',
        ]
  return { script: command.join('\n'), code: hex(raw) }
}
