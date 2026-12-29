// Optional integration check with the same Python 3.11+ used by both shell variants.
// All files, including fixtures and backups, live under the repo.
import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdtemp, readdir, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

await mkdir('.work', { recursive: true })
const home = await mkdtemp('.work/script-fixtures-')
const outfile = join(home, 'sdk.mjs')
await build({
  entryPoints: ['packages/core-sdk/src/index.ts'],
  bundle: true,
  format: 'esm',
  mainFields: ['module', 'main'],
  platform: 'node',
  outfile,
})
const { TOOL_TARGETS, backupScript, patchToolConfig } = await import(pathToFileURL(outfile))
const windows = process.platform === 'win32'
const python = windows ? 'python' : 'python3'
const powershell = windows ? 'powershell.exe' : 'pwsh'
const env = {
  ...process.env,
  ASTELUME_API_KEY: '',
  CLINE_DIR: '',
  CLINE_DATA_DIR: '',
  PYTHONDONTWRITEBYTECODE: '1',
}
function execute(shell, script, cwd) {
  const isolated = script.replaceAll('Path.home()', 'Path.cwd()')
  assert(!isolated.includes('Path.home') && isolated.includes('target = Path.cwd() / spec["path"]'))
  const options = { encoding: 'utf8', cwd, env, timeout: 15000, windowsHide: true }
  const program = shell === 'powershell' ? powershell : 'bash'
  const result =
    shell === 'powershell'
      ? spawnSync(
          program,
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', isolated],
          options,
        )
      : spawnSync(program, ['--noprofile', '--norc', '-s'], {
          ...options,
          input: (windows ? 'python3() { python "$@"; }\n' : '') + isolated + '\n',
        })
  if (result.error?.code !== 'ENOENT') return { ...result, mode: program }
  const source = isolated.slice(
    isolated.indexOf('import os'),
    isolated.indexOf('\n', isolated.indexOf('    sys.exit')),
  )
  return {
    ...spawnSync(python, ['-I', '-B', '-'], { ...options, input: source }),
    mode: shell + ' Python payload only',
  }
}

for (const t of TOOL_TARGETS) {
  const config = {
    tool: t.id,
    baseUrl: 'https://gateway.example/v1',
    keyId: 'web',
    group: 'default',
  }
  const initial =
    t.id === 'codex'
      ? '[mcp_servers.db]\ncommand = "db"\n'
      : '{"mcpServers":{"db":{"command":"db"}}}'
  const modes = []
  for (const shell of ['powershell', 'bash']) {
    const cwd = join(home, shell, t.id)
    const dir = join(cwd, t.path.slice(2, t.path.lastIndexOf('/')))
    await mkdir(dir, { recursive: true })
    const target = join(cwd, t.path.slice(2))
    const script = backupScript(config, shell)
    await writeFile(target, initial)
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = execute(shell, script, cwd)
      assert.equal(result.status, 0, result.error?.message || result.stderr)
      if (!attempt) modes.push(result.mode)
    }
    const updated = await readFile(target, 'utf8')
    assert.equal(patchToolConfig(config, updated), updated)
    assert(updated.includes('mcp_servers') || updated.includes('mcpServers'))
    const backups = (await readdir(dir)).filter((n) => n.endsWith('.bak'))
    assert.equal(backups.length, 1)
    const backup = join(dir, backups[0])
    assert.equal(await readFile(backup, 'utf8'), initial)
    assert.equal(
      await readFile(backup + '.sha256', 'utf8'),
      createHash('sha256').update(initial).digest('hex'),
    )
    const conflicting =
      t.id === 'codex' ? 'api_key = "example-inline"' : '{"env":{"API_KEY":"example-inline"}}'
    await writeFile(target, conflicting)
    const rejected = execute(shell, script, cwd)
    assert.equal(rejected.status, 1)
    assert(!rejected.stderr.includes('example-inline'))
    assert.equal(await readFile(target, 'utf8'), conflicting)
    assert.equal((await readdir(dir)).filter((n) => n.endsWith('.bak')).length, 1)
    const fresh = join(cwd, 'new')
    await mkdir(fresh)
    const first = execute(shell, script, fresh)
    assert.equal(first.status, 0, first.error?.message || first.stderr)
    const created = join(fresh, t.path.slice(2))
    const firstText = await readFile(created, 'utf8')
    assert.equal(patchToolConfig(config, firstText), firstText)
    const createdDir = join(fresh, t.path.slice(2, t.path.lastIndexOf('/')))
    assert.equal((await readdir(createdDir)).filter((n) => n.endsWith('.absent')).length, 1)
  }
  console.log(
    t.name,
    '·',
    modes.join(' + '),
    '· SHA-256, idempotence, MCP preservation, first write and secret rejection passed',
  )
}

// Exercise the actual generated terminal transaction with an isolated, synthetic
// credential. Replace only the interactive prompt. Never pass a credential as
// a command line argument or print the child process output.
const commandModule = join(home, 'command.mjs')
await build({
  entryPoints: ['packages/app-shell/src/connect/command.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: commandModule,
})
const { bindCommand } = await import(pathToFileURL(commandModule))
for (const shell of ['powershell', 'bash']) {
  const cwd = join(home, 'bound', shell)
  await mkdir(cwd, { recursive: true })
  const script = backupScript(
    { tool: 'codex', keyId: 'token.123', baseUrl: 'https://gateway.example', group: 'default' },
    shell,
  )
  const value = 'example-only-' + crypto.randomUUID()
  const bound = await bindCommand(script, shell, value)
  assert(!bound.script.includes(value) && !bound.script.includes(bound.code))
  for (const valid of [true, false]) {
    const code = valid ? bound.code : '00'.repeat(16)
    const hash = createHash('sha256').update(value).digest('hex')
    const verify =
      "node -e 'process.exit(require(`node:crypto`).createHash(`sha256`).update(process.env.ASTELUME_API_KEY||String()).digest(`hex`)===`" +
      hash +
      "`?0:9)'"
    const testScript =
      shell === 'powershell'
        ? bound.script.replace(
            "Read-Host 'Astelume unlock code' -AsSecureString",
            "ConvertTo-SecureString '" + code + "' -AsPlainText -Force",
          ) +
          '\n' +
          verify +
          '\nexit $LASTEXITCODE'
        : bound.script.replace(
            "IFS= read -r -s -p 'Astelume unlock code: ' _astelume_code",
            '_astelume_code=' + code,
          ) +
          '\n' +
          verify
    const result = execute(shell, testScript, cwd)
    if (result.mode.includes('payload only')) {
      console.log('Skipped unavailable terminal', shell)
      break
    }
    assert(
      !result.stdout.includes(value) && !result.stderr.includes(value),
      'Credential printed by setup',
    )
    assert(
      !result.stdout.includes(code) && !result.stderr.includes(code),
      'Unlock code printed by setup',
    )
    if (valid) assert.equal(result.status, 0, shell + ' credential assignment failed')
    else assert.notEqual(result.status, 0, shell + ' accepted an invalid unlock code')
    assert(!(await readFile(join(cwd, '.codex', 'config.toml'), 'utf8')).includes(value))
    if (!valid)
      console.log(
        shell,
        '· encrypted CLI binding, wrong-code rejection and no plaintext in command, configuration or logs passed',
      )
  }
}
