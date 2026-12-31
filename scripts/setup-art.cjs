const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const output = process.argv[2]
app.setPath('userData', join(output, 'art-profile'))
app.disableHardwareAcceleration()

// Rasterize once at build time. Setup only needs the two PNGs and Windows' built-in image decoder.
async function render(art, icons, logo) {
  async function png(svg, width, height) {
    const picture = new Image()
    picture.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    await picture.decode()
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d').drawImage(picture, 0, 0, width, height)
    return canvas.toDataURL().split(',')[1]
  }
  const images = {}
  for (const mode of ['day', 'night']) {
    images[mode] = await png(art.replace('<svg ', '<svg class="' + mode + '" '), 615, 1044)
  }
  const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
  const pages = {}
  for (const { kind, mark, color } of icons) {
    const frames = []
    for (const size of sizes) {
      const small = size < 32
      const sheet = '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 64 64">'
        + '<path d="M12 58V7Q12 3 16 3H39L55 19V55Q55 60 50 60H16Q12 60 12 58Z" fill="#f7fafc" stroke="' + color + '" stroke-width="' + (small ? 3 : 2) + '"/>'
        + '<path fill="' + color + '" d="M38 3V15Q38 20 43 20H56Z"/>'
        + '<rect x="3" y="' + (small ? 20 : 24) + '" width="54" height="' + (small ? 39 : 32) + '" rx="5" fill="' + color + '"/>'
        + '<text x="30" y="' + (mark.length > 2 ? 47 : 49) + '" text-anchor="middle" font-family="Segoe UI" font-weight="700" font-size="'
        + (mark.length > 2 ? 20 : small ? 29 : 25) + '" fill="white">' + mark + '</text></svg>'
      frames.push({ size, data: await png(sheet, size, size) })
    }
    pages[kind] = frames
  }
  const application = []
  for (const size of [16, 20, 24, 28, 32, 36, 40, 48, 56, 60, 64, 72, 80, 96, 128, 256]) {
    const large = size * 4
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + large + '" height="' + large
      + '" viewBox="0 0 40 40">' + logo + '</svg>'
    const source = new Image()
    source.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    await source.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const context = canvas.getContext('2d')
    context.imageSmoothingQuality = 'high'
    context.drawImage(source, 0, 0, size, size)
    application.push({ size, data: canvas.toDataURL().split(',')[1] })
  }
  return { images, pages, application }
}

function ico(frames) {
  const data = Buffer.alloc(6 + frames.length * 16)
  data.writeUInt16LE(1, 2)
  data.writeUInt16LE(frames.length, 4)
  let offset = data.length
  const bodies = frames.map(({ size, data: encoded }, index) => {
    const image = Buffer.from(encoded, 'base64')
    const entry = 6 + index * 16
    data[entry] = data[entry + 1] = size === 256 ? 0 : size
    data.writeUInt16LE(1, entry + 4)
    data.writeUInt16LE(32, entry + 6)
    data.writeUInt32LE(image.length, entry + 8)
    data.writeUInt32LE(offset, entry + 12)
    offset += image.length
    return image
  })
  return Buffer.concat([data, ...bodies])
}

app.whenReady().then(async () => {
  const logo = readFileSync('ui/chert-flint.svg', 'utf8').replace(/^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/g, '')
  const art = readFileSync('scripts/setup-mountain.svg', 'utf8').replace('<!-- flint -->', logo)
  const icons = JSON.parse(readFileSync(join(output, 'art.json'), 'utf8'))
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, backgroundThrottling: false } })
  await window.loadURL('about:blank')
  const { images, pages, application } = await window.webContents.executeJavaScript(
    '(' + render.toString() + ')(' + JSON.stringify(art) + ',' + JSON.stringify(icons) + ',' + JSON.stringify(logo) + ')')
  writeFileSync(join(output, 'Chert.ico'), ico(application))
  for (const [name, data] of Object.entries(images))
    writeFileSync(join(output, name + '.png'), Buffer.from(data, 'base64'))
  for (const [name, frames] of Object.entries(pages))
    writeFileSync(join(output, 'icons', name + '.ico'), ico(frames))
  app.quit()
}).catch(error => {
  console.error(error)
  app.exit(1)
})
