// This file is shipped as text. It runs only inside an opaque, offline iframe.
// Only primitives cross the interpreter boundary. Never return a Node, window,
// native event, or a native function to the program.
;(function () {
  'use strict'
  document.currentScript?.remove()
  const source = document.body.getAttribute('data-program')
  document.body.removeAttribute('data-program')
  const nodes = [document.body]
  let vm
  let failed = false
  let listeners = 0
  const index = (node) => {
    if (!(node instanceof HTMLElement)) return -1
    const id = nodes.indexOf(node)
    if (id !== -1) return id
    if (nodes.length > 2000) throw Error()
    return nodes.push(node) - 1
  }
  const fields = [
    'textContent',
    'innerText',
    'value',
    'checked',
    'disabled',
    'className',
    'id',
    'title',
    'hidden',
  ]
  const styles = [
    'color',
    'backgroundColor',
    'background',
    'display',
    'visibility',
    'width',
    'height',
    'opacity',
    'transform',
    'left',
    'top',
    'padding',
    'fontSize',
    'borderRadius',
    'margin',
    'border',
  ]
  const events = ['click', 'input', 'change', 'mouseenter', 'mouseleave', 'keydown', 'keyup']
  const created = [
    'div',
    'span',
    'p',
    'strong',
    'button',
    'input',
    'label',
    'ul',
    'ol',
    'li',
    'h1',
    'h2',
    'h3',
    'section',
    'article',
    'small',
    'pre',
    'br',
  ]
  function bridge(action, id, key, value) {
    if (!Number.isInteger(id) || typeof key !== 'string' || key.length > 500) return
    if (value !== undefined && !['string', 'number', 'boolean'].includes(typeof value)) return
    if (typeof value === 'string' && value.length > 100000) throw Error()
    const node = nodes[id]
    if (!node) return
    if (action === 'log') {
      const out = document.getElementById('astelume-stdout') || document.createElement('pre')
      if (!out.isConnected) {
        out.id = 'astelume-stdout'
        document.body.append(out)
      }
      if (out.textContent.length < 32768) out.textContent += String(value).slice(0, 32768) + '\n'
      return
    }
    if (action === 'draw' && node instanceof HTMLCanvasElement) {
      if (node.width > 2048 || node.height > 2048) throw Error()
      const ctx = node.getContext('2d')
      if (!ctx) return
      if (['fillStyle', 'strokeStyle', 'font'].includes(key)) {
        if (typeof value === 'string' && value.length < 96) ctx[key] = value
      } else if (
        [
          'fillRect',
          'clearRect',
          'strokeRect',
          'beginPath',
          'moveTo',
          'lineTo',
          'closePath',
          'arc',
          'fill',
          'stroke',
          'fillText',
        ].includes(key)
      ) {
        const args = JSON.parse(value)
        if (
          Array.isArray(args) &&
          args.length <= 6 &&
          args.every((v, i) =>
            i === 0 && key === 'fillText'
              ? typeof v === 'string' && v.length < 300
              : Number.isFinite(v) && Math.abs(v) <= 4096,
          )
        )
          ctx[key](...args)
      }
      return
    }
    if (action === 'select') return index(node.querySelector(key))
    if (action === 'find') return index(document.getElementById(key))
    if (action === 'create') return created.includes(key) ? index(document.createElement(key)) : -1
    if (action === 'read' && fields.includes(key)) {
      const result = node[key]
      return ['boolean', 'number', 'string'].includes(typeof result) ? result : ''
    }
    if (action === 'write' && fields.includes(key)) node[key] = value
    if (action === 'style' && styles.includes(key)) node.style[key] = String(value)
    if (action === 'class' && ['add', 'remove', 'toggle'].includes(key))
      node.classList[key](String(value))
    if (action === 'append' && Number.isInteger(value) && value > 0 && nodes[value])
      node.append(nodes[value])
    if (action === 'remove' && id > 0) node.remove()
    if (action === 'listen' && events.includes(key) && Number.isSafeInteger(value) && value >= 0) {
      if (++listeners > 256) throw Error()
      node.addEventListener(key, () => run('__fire(' + value + ')'))
    }
  }
  function fallback() {
    if (failed) return
    failed = true
    const note = document.createElement('p')
    note.role = 'alert'
    note.textContent = '脚本超出离线预览支持的范围。已保留静态内容，可切换源码查看。'
    document.body.prepend(note)
  }
  function run(fragment) {
    if (failed) return
    try {
      if (fragment) vm.appendCode(fragment)
      const until = performance.now() + 350
      let count = 0
      while (vm.step()) {
        if (++count > 60000 || performance.now() > until) throw Error()
      }
    } catch {
      fallback()
    }
  }
  // All accessors and event handlers below run as guest code, even on clicks.
  const bootstrap = [
    'var __callbacks=[],__cache={},console={log:function(){__dom("log",0,"",Array.prototype.join.call(arguments," "))}};',
    'console.info=console.warn=console.error=console.log;',
    'function __fire(index){__callbacks[index]()}',
    'function __element(id){',
    ' if(id<0)return null;if(__cache[id])return __cache[id];',
    ' var el={_id:id,style:{},classList:{}};__cache[id]=el;',
    ' function prop(o,k,get,set){Object.defineProperty(o,k,{get:get,set:set})}',
    JSON.stringify(fields) +
      '.forEach(function(k){prop(el,k,function(){return __dom("read",id,k)},function(v){__dom("write",id,k,v)})});',
    JSON.stringify(styles) +
      '.forEach(function(k){prop(el.style,k,function(){},function(v){__dom("style",id,k,v)})});',
    ' ["add","remove","toggle"].forEach(function(k){el.classList[k]=function(v){__dom("class",id,k,v)}});',
    ' el.getContext=function(key){if(key!=="2d")return null;var ctx={};',
    ' ["fillStyle","strokeStyle","font"].forEach(function(k){prop(ctx,k,function(){},function(v){__dom("draw",id,k,v)})});',
    ' ["fillRect","clearRect","strokeRect","beginPath","moveTo","lineTo","closePath","arc","fill","stroke","fillText"].forEach(function(k){ctx[k]=function(){__dom("draw",id,k,JSON.stringify(Array.prototype.slice.call(arguments)))}});return ctx};',
    ' el.querySelector=function(k){return __element(__dom("select",id,k))};',
    ' el.appendChild=function(child){__dom("append",id,"",child._id);return child};',
    ' el.append=el.appendChild;el.remove=function(){__dom("remove",id,"")};',
    ' el.addEventListener=function(k,fn){var n=__callbacks.push(function(){fn.call(el,{type:k,target:el,currentTarget:el})})-1;__dom("listen",id,k,n)};',
    JSON.stringify(events) +
      '.forEach(function(k){prop(el,"on"+k,function(){},function(fn){el.addEventListener(k,fn)})});',
    ' return el}',
    'var document={body:__element(0),getElementById:function(k){return __element(__dom("find",0,k))},',
    'querySelector:function(k){return k==="body"?this.body:this.body.querySelector(k)},',
    'createElement:function(k){return __element(__dom("create",0,k))},',
    'addEventListener:function(k,fn){if(k==="DOMContentLoaded")fn();else this.body.addEventListener(k,fn)}};',
    'var window={document:document,console:console};',
  ].join('\n')
  try {
    vm = new JSInterpreter(bootstrap + '\n' + source, function (interpreter, global) {
      interpreter.REGEXP_MODE = 0
      interpreter.setProperty(global, '__dom', interpreter.createNativeFunction(bridge, false))
    })
    run()
  } catch {
    fallback()
  }
})()
