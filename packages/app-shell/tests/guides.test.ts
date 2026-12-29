import { it, expect } from 'vitest'
import { TOOL_TARGETS, TOOL_GUIDES } from '@astelume/core-sdk'
import { dshGuide, geminiScript } from '../src/connect/guides'
it('pins both DSH channels, verifies the local TGZ and rejects other release versions or digests', () => {
  expect(dshGuide.github).toBe('dsh plugin --profile web add github:Manhin174/dsh-astelume#v0.4.0')
  expect(dshGuide.download).toBe(
    'dsh plugin --profile web add https://astelume.cc.cd/astelume/dsh-astelume-0.4.0.tgz',
  )
  expect(dshGuide.verify).toContain('https://astelume.cc.cd/astelume/dsh-release.json')
  expect(dshGuide.verify).toContain("$release.version -ne '0.4.0'")
  expect(dshGuide.verify).toContain('Get-FileHash -Algorithm SHA256')
  expect(dshGuide.verify).toContain('$digest -ne $release.sha256')
  expect(dshGuide.verify).toContain(
    '0c1317bd11c94f036a7c09c31fd28f4d78f2fe4dc2ad96c6eb776e6ba7d05572',
  )
  expect(dshGuide.local).toContain("Resolve-Path -LiteralPath '.\\dsh-astelume-0.4.0.tgz'")
  expect(Object.values(dshGuide).join('\n')).not.toMatch(/npm (?:add|i|install|publish)/)
  expect(TOOL_TARGETS.map((t) => t.id)).toEqual([
    'claude',
    'codex',
    'cursor',
    'cline',
    'cherry',
    'opencode',
  ])
  expect(Object.keys(TOOL_GUIDES)).toEqual(['dsh', 'gemini'])
})
it('generates Gemini CLI setup with a hidden prompt and no persistent credential write', () => {
  expect(geminiScript('powershell')).toContain('Read-Host')
  expect(geminiScript('powershell')).toContain('-AsSecureString')
  expect(geminiScript('bash')).toContain('read -r -s')
  for (const shell of ['powershell', 'bash'] as const) {
    const config = geminiScript(shell)
    expect(config).toContain('GEMINI_API_KEY')
    expect(config).toContain('GOOGLE_GEMINI_BASE_URL')
    expect(config).toContain('https://astelume.cc.cd')
    expect(config).not.toMatch(/setx|Out-File|\.bashrc|\.profile|sk-/)
  }
})
