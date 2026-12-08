function redactUrl(value) {
  try {
    const url = new URL(value)
    if (!url.username && !url.password && !url.search && !url.hash) return value
    url.username = ''
    url.password = ''
    url.search = ''
    url.hash = ''
    return url.toString()
  } catch {
    return value.replace(/(https?:\/\/)[^\s/@]+@/i, '$1')
  }
}

export function errorText(error) {
  const value = String(error?.message || error || '')
    .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    .trim()
  return value.replace(/https?:\/\/[^\s"'<>]+/gi, redactUrl)
}

export function operationFailure(error, title = '操作未完成') {
  const detail = errorText(error)
  if (/^\p{Script=Han}/u.test(detail) && detail.length <= 176 && !detail.includes('\n'))
    return { title, description: detail }
  return { title, detail }
}
