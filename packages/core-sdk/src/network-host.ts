// Shared by account origin validation and the optional Network editor.
export function checkProxyHost(host: string) {
  if (
    typeof host !== 'string' ||
    !host.includes('.') ||
    !/^[a-zA-Z0-9.-]{1,253}$/.test(host) ||
    host.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  )
    throw new Error('节点地址应为主机名或 IPv4 地址')
  const canonical = new URL('https://' + host).hostname
  if (
    /^(?:192\.0\.(?:0|2)|192\.88\.99|198\.(?:18|19)\.|198\.51\.100|203\.0\.113)\b/.test(canonical)
  )
    throw new Error('不允许保留或特殊用途地址')
  if (
    canonical !== host.toLowerCase() ||
    /(^|\.)(localhost|local|internal|localdomain|onion|arpa)$|^(?:0|10|127|2(?:2[4-9]|[3-5]\d)|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(
      canonical,
    )
  )
    throw new Error('不允许本机或内网代理节点')
}
