function displayPath(path) {
  return path.replaceAll('\\', '/').replace(/\/+$/, '')
}

export function pathKey(path) {
  const display = displayPath(path)
  return /^(?:[a-z]:|\\\\)/i.test(path) || path.startsWith('//') ? display.toLowerCase() : display
}

export function within(path, root) {
  return pathKey(path).startsWith(pathKey(root) + '/')
}

export function owningRoot(path, roots) {
  if (!path) return undefined
  let best
  for (const root of roots) {
    if (
      (best === undefined || root.length > best.length) &&
      (pathKey(path) === pathKey(root) || within(path, root))
    )
      best = root
  }
  return best
}

export function workspaceRootLabels(roots) {
  const labels = new Map()
  const parts = roots.map((root) => displayPath(root).split('/').filter(Boolean))
  for (const [index, root] of roots.entries()) {
    const current = parts[index]
    let depth = 1
    let label = current.slice(-depth).join('/')
    while (
      depth < current.length &&
      parts.some(
        (other, candidate) =>
          candidate !== index &&
          other.slice(-depth).join('/').toLowerCase() === label.toLowerCase(),
      )
    ) {
      depth++
      label = current.slice(-depth).join('/')
    }
    labels.set(root, label || root)
  }
  return labels
}

export function workspacePathLabel(path, roots) {
  const root = owningRoot(path, roots)
  if (root === undefined) return path
  const relative = path.slice(displayPath(root).length).replace(/^[/\\]+/, '')
  if (roots.length === 1 && relative) return relative
  const label = workspaceRootLabels(roots).get(root)
  return relative ? label + '/' + relative.replaceAll('\\', '/') : label
}
