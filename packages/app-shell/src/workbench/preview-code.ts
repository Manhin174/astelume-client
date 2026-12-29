/// <reference path="./preview-types.d.ts" />
import interpreter from 'js-interpreter/lib/js-interpreter.min.js?raw'
import license from 'js-interpreter/lib/js-interpreter.min.js.LICENSE.txt?raw'
import bridge from './preview-runtime.js?raw'
import { transform } from 'buble'

export const runtime = [license, interpreter, bridge]
  .join('\n')
  .replace(/\r\n/g, '\n')
  .replace(/<\/script/gi, '<\\/script')
let digest: Promise<string> | undefined
export function bootstrapDigest() {
  digest ??= crypto.subtle
    .digest('SHA-256', new TextEncoder().encode(runtime))
    .then((bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))))
  return digest
}
export function compile(source: string) {
  if (source.length > 100_000) throw new Error('脚本过长')
  return transform(source).code
}
