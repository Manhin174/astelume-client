import {readFileSync,readdirSync} from 'node:fs'
import {expect,it} from 'vitest'
const read=(file:string)=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
const cmds=(file:string)=>[...new Set([...read(file).matchAll(/['"](astelume_[a-z_]+)['"]/g)].map(m=>m[1]!))].sort()
it('matches all bridge calls, ACLs, manifest and registered commands in both directions',()=>{
  const dir='../../packages/platform-bridge/src/'
  const names=[...new Set(readdirSync(new URL('../'+dir,import.meta.url)).filter(f=>f.endsWith('.ts')).flatMap(f=>cmds(dir+f)))].sort()
  const rust=read('src-tauri/src/lib.rs')
  const handlers=[...rust.matchAll(/(\w+)::(astelume_\w+),/g)]
  expect(handlers.map(m=>m[2]).sort()).toEqual(names)
  expect(cmds('src-tauri/build.rs')).toEqual(names)
  for(const [,group,command] of handlers){
    expect(read('src-tauri/src/'+group+'.rs')).toMatch(new RegExp('#\\[tauri::command\\]\\s+pub async fn '+command+'\\('))
  }
  expect(readdirSync(new URL('../src-tauri/capabilities/',import.meta.url)).sort()).toEqual(['main.json','quick-ask.json'])
  for(const label of ['main','quick-ask']){
    const cap=JSON.parse(read('src-tauri/capabilities/'+label+'.json'))
    expect(cap.windows).toEqual([label])
    expect(cap.remote).toBeUndefined()
    expect(cap.webviews).toBeUndefined()
    for(const key of ['shell:default','fs:default','core:default'])expect(cap.permissions).not.toContain(key)
    const expected=names.filter(n=>n.startsWith('astelume_quick_')===(label==='quick-ask')).map(n=>'allow-'+n.replaceAll('_','-'))
    expect(cap.permissions.filter((v:unknown)=>typeof v==='string'&&v.startsWith('allow-')).sort()).toEqual(expected)
    if(label==='quick-ask')expect(cap.permissions.sort()).toEqual(['cancel','status','stream','transfer'].map(s=>'allow-astelume-quick-'+s))
  }
})
it('launches a separate Quick Ask entry with no main shell, history or polling',()=>{
  expect(read('src-tauri/src/quick_ask.rs')).toContain('"quick.html"')
  expect(read('quick.html')).toContain('/src/quick.tsx')
  expect(read('src/quick.tsx')+read('../../packages/app-shell/src/QuickAsk.tsx')).not.toMatch(/AppShell|useLedger|useGateway|getSecret|setInterval|localDb/)
  const config=JSON.parse(read('src-tauri/tauri.conf.json'))
  expect(config.app.security.csp).toContain("default-src 'self'")
  expect(config.bundle.android.minSdkVersion).toBe(29)
})
