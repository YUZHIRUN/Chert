const maxLength = 32768

// Only the user's words and labels may cross the window-session boundary.
function plain(item) {
  const content = item.content.slice(0,maxLength)
  const missing = [...(item.missing ?? []), ...item.attachments.map(file => file.name)]
  return { content, missing, shortened:item.shortened || content.length < item.content.length || undefined }
}

export function archiveDrafts(cache, active = []) {
  const rows = []
  for (const item of [...cache.drafts.values(), ...active]) {
    const { root,key,agent,logAgent,unsent,customTitle,updated,retry } = item
    const text = plain(item)
    if (retry?.missing?.length && !item.attachments.length) text.missing.push(...retry.missing)
    if (!text.content && !text.missing.length && !retry && (!unsent || !customTitle)) continue
    rows.push({ ...text, root,key,agent,logAgent,unsent,customTitle:unsent ? customTitle : undefined,updated,
      current:cache.resume?.key === key || item.current || undefined,
      retry:retry && { mode:retry.mode, saved:plain(retry.saved) } })
  }
  return rows.length ? rows : undefined
}

function restored(data) {
  if (typeof data?.content !== 'string' || data.content.length > maxLength ||
      !Array.isArray(data.missing) || data.missing.length > 16 ||
      data.missing.some(name => typeof name !== 'string' || name.length > 1024)) return
  return { content:data.content, attachments:[], missing:data.missing, shortened:data.shortened === true }
}

export function restoreDrafts(cache, rows, roots) {
  if (!Array.isArray(rows)) return
  const validAgent = agent => ['codex','antigravity','cursor','deepseek','kimi','trae'].includes(agent)
  for (const row of rows.slice(-34)) {
    const item = restored(row)
    if (!item || !roots.includes(row.root) || !validAgent(row.agent) ||
        typeof row.key !== 'string' || !row.key || row.key.length > 256) continue
    const { root,key,agent } = row
    const logAgent = validAgent(row.logAgent) ? row.logAgent : agent
    const unsent = row.unsent === true
    const customTitle = typeof row.customTitle === 'string' ? row.customTitle.slice(0,100) : ''
    const title = customTitle || item.content.trim().slice(0,60) || item.missing[0] || '新对话'
    const saved = restored(row.retry?.saved)
    const retry = saved && { mode:row.retry.mode === 'edit' ? 'edit' : 'retry', saved, missing:[] }
    const size = (item.content.length + (saved?.content.length ?? 0))*2
    cache.drafts.set(key,{...item,root,key,agent,logAgent,unsent,customTitle,title,size,retry,updated:Number(row.updated) || 0})
    if (row.current === true)
      cache.resume = {root,key,agent,logAgent,session:unsent ? '' : key,fresh:unsent,title:customTitle}
  }
}
