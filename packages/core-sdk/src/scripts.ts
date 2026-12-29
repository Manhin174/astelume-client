import { gatewayFields, toolDefinition } from './integrators'
import type { ToolConfig } from './types'

export type ScriptShell = 'powershell' | 'bash'

/** A local, inspectable Python 3.11+ transaction. No downloads or embedded key.
 * Unsupported syntax is a hard failure before opening the destination for writing. */
export function backupScript(config: ToolConfig, shell: ScriptShell): string {
  const tool = toolDefinition(config.tool)
  const spec = JSON.stringify({
    path: tool.path.slice(2),
    fields: gatewayFields(config),
    legacyFields: tool.id === 'opencode' ? gatewayFields(config, true) : undefined,
  })
  const script = String.raw`import os, sys, json, re, hashlib, tempfile, tomllib, copy, datetime
from pathlib import Path
spec = json.loads(${JSON.stringify(spec)})
target = Path.home() / spec["path"]
def check(ok):
    if not ok: raise ValueError()
def safe(p):
    check(not p.is_symlink())
    if p.exists(): check(not (getattr(p.stat(), "st_file_attributes", 0) & 1024))
def check_backup(value,name=""):
    if isinstance(value,dict):
        for key,item in value.items(): check_backup(item,key)
    elif isinstance(value,list):
        for item in value: check_backup(item,name)
    elif isinstance(value,str) and value:
        if re.search(r"(?:api[_-]?key|token|authorization|secret|password)$",name,re.I):
            check(re.fullmatch(r"\{env:[A-Za-z_][A-Za-z_0-9]*\}",value))
        check(not re.search(r"\bsk-[\w.-]{6,}|bearer\s+\S+|[?&](?:token|auth|key|api_key)=",value,re.I))
def patch(raw):
    toml = target.suffix == ".toml"
    text = raw.decode("utf-8")
    def unique(pairs):
        check(len(pairs) == len(dict(pairs)))
        return dict(pairs)
    def read_json(s):
        return json.loads(s,object_pairs_hook=unique,parse_constant=lambda _: check(False))
    parse = tomllib.loads if toml else read_json
    doc = parse(text if text.strip() else ("" if toml else "{}"))
    check(isinstance(doc, dict))
    if target.name == "settings.json":
        for key in ("ANTHROPIC_AUTH_TOKEN","ANTHROPIC_API_KEY"):
            check(key not in doc.get("env",{}))
    fields = spec["fields"]
    if "legacyFields" in spec and "provider" in doc:
        check("providers" not in doc)
        fields = spec["legacyFields"]
    if toml:
        provider = doc.get("model_providers",{}).get("astelume",{})
        check(not any(k in provider for k in ("auth","experimental_bearer_token","requires_openai_auth")))
    expected = copy.deepcopy(doc)
    if target.name == "models.json":
        check(not os.getenv("CLINE_DATA_DIR") and not os.getenv("CLINE_DIR"))
        check(type(doc.get("version",1)) is int and doc.get("version",1)==1)
        expected["version"] = 1
    lines = text.splitlines()
    for path,value in fields.items():
        parts = path.split(".")
        obj = expected
        for part in parts[:-1]:
            obj = obj.setdefault(part,{})
            check(isinstance(obj,dict))
        key = parts[-1]
        check(key not in obj or isinstance(obj[key],str))
        obj[key] = value
        if toml:
            start = 0
            if len(parts)>1:
                header = "["+".".join(parts[:-1])+"]"
                indexes = [i for i,s in enumerate(lines) if s.split("#")[0].strip()==header]
                if not indexes: lines.append(header)
                start = indexes[0]+1 if indexes else len(lines)
            for i in range(start,len(lines)):
                if lines[i].lstrip().startswith("["): break
                m = re.fullmatch(r"(\s*"+key+r"\s*=\s*)(?:\"(?:[^\"\\]|\\.)*\"|'[^']*')(\s*(?:#.*)?)",lines[i])
                if m:
                    lines[i] = m[1]+json.dumps(value)+m[2]
                    break
            else: i = len(lines)
            if i==len(lines) or lines[i].lstrip().startswith("["):
                lines.insert(start,key+" = "+json.dumps(value))
    if doc == expected: return raw
    # Never duplicate recognized inline secrets into an unencrypted backup.
    check_backup(doc)
    check(not re.search(r"\bsk-[\w.-]{6,}|bearer\s+\S+",text,re.I))
    out = ("\r\n" if "\r\n" in text else "\n").join(lines)+"\n" if toml else json.dumps(expected,indent=2,ensure_ascii=False)+"\n"
    check(parse(out)==expected)
    return out.encode("utf-8")
def apply():
    os.umask(0o077)
    for p in [target,*target.parents]:
        safe(p)
        if p==Path.home(): break
    target.parent.mkdir(parents=True, exist_ok=True)
    exists = target.exists()
    if exists: check(target.is_file() and target.stat().st_size <= 8*1024*1024)
    before = target.read_bytes() if exists else b""
    content = patch(before)
    if before == content:
        print("Already configured")
        return
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    backup = target.with_name(target.name+"."+stamp+(".bak" if exists else ".absent"))
    with backup.open("xb") as f:
        f.write(before)
        f.flush()
        os.fsync(f.fileno())
    digest = hashlib.sha256(before).hexdigest()
    with Path(str(backup)+".sha256").open("x") as f:
        f.write(digest)
        f.flush()
        os.fsync(f.fileno())
    check(hashlib.sha256(backup.read_bytes()).hexdigest()==digest)
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as f:
            tmp = Path(f.name)
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        for p in [target,*target.parents]:
            safe(p)
            if p==Path.home(): break
        check(target.exists()==exists and (not exists or target.read_bytes()==before))
        if exists: os.replace(tmp,target)
        else: os.link(tmp,target)
    finally:
        if tmp is not None: tmp.unlink(missing_ok=True)
    print("Saved. Backup:",backup)
try:
    apply()
except Exception:
    sys.exit("Stopped safely. Check for inline credentials, permission issues or unsupported JSON/TOML syntax.")`
  if (shell === 'powershell')
    return [
      '# Python 3.11+ / ASTELUME_API_KEY',
      '& {',
      "$ErrorActionPreference = 'Stop'",
      "@'",
      script,
      "'@ | python -I -B -",
      "if ($LASTEXITCODE -ne 0) { throw 'Configuration stopped' }",
      '}',
    ].join('\n')
  return [
    '# Python 3.11+ / ASTELUME_API_KEY',
    "python3 -I -B - <<'ASTELUME_CONFIG'",
    script,
    'ASTELUME_CONFIG',
  ].join('\n')
}
