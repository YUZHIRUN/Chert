import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'

const mebibyte = 1024 * 1024
export const maxImageSize = 8 * mebibyte

export type ReplyImage = { id:string; at:number; path?:string; error?:string }

export function projectPath(root: string, name: unknown) {
  if (typeof name !== 'string' || !name || name.length > 1500 || /[\0-\x1f]/.test(name) || /^[\\/]{2}/.test(name)) return
  const path = isAbsolute(name) ? relative(root, name) : name
  if (isAbsolute(path) || /[:*?"<>|]/.test(path) ||
      path.split(/[\\/]/).some(part => !part || part === '.' || part === '..' || /^(?:\.git|(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?)$/i.test(part) || /[ .]$/.test(part))) return
  return path.replaceAll('\\', '/')
}

export async function projectFile(root: string, name: unknown) {
  const path = projectPath(root,name)
  if (!path) throw Error('只能打开当前工程中的文件。')
  const target = join(root,path)
  try {
    if (relative(target,await realpath(target)) === '' && (await stat(target)).isFile()) return target
  } catch (error) {
    throw Error((error as NodeJS.ErrnoException).code === 'ENOENT' ? '找不到工程文件。' : '无法读取工程文件。')
  }
  throw Error('无法打开目录或指向其他位置的链接。')
}

// Bound decoded pixels as well as compressed bytes before passing an image to Chromium.
function dimensions(bytes: Buffer): [string,number,number] | undefined {
  if (bytes.length < 24) return
  if (bytes.toString('hex',0,8) === '89504e470d0a1a0a' && bytes.toString('latin1',12,16) === 'IHDR')
    return ['image/png',bytes.readUInt32BE(16),bytes.readUInt32BE(20)]
  if (/^GIF8[79]a/.test(bytes.toString('latin1',0,6)))
    return ['image/gif',bytes.readUInt16LE(6),bytes.readUInt16LE(8)]
  if (bytes.length >= 30 && bytes.toString('latin1',0,4) === 'RIFF' && bytes.toString('latin1',8,12) === 'WEBP') {
    switch (bytes.toString('latin1',12,16)) {
      case 'VP8X': return ['image/webp',1 + bytes.readUIntLE(24,3),1 + bytes.readUIntLE(27,3)]
      case 'VP8L': return ['image/webp',1 + (bytes.readUInt16LE(21) & 16383),1 + ((bytes.readUInt32LE(21) >>> 14) & 16383)]
      case 'VP8 ': return ['image/webp',bytes.readUInt16LE(26) & 16383,bytes.readUInt16LE(28) & 16383]
    }
  }
  if (bytes.readUInt16BE(0) === 0xffd8) {
    let offset = 2
    while (offset + 9 <= bytes.length && bytes[offset++] === 0xff) {
      while (bytes[offset] === 0xff) offset++
      if (offset + 8 > bytes.length) break
      const marker = bytes[offset++]
      const length = bytes.readUInt16BE(offset)
      if (length < 2 || offset + length > bytes.length || marker === 0xda) break
      if (length >= 8 && [0xc0,0xc1,0xc2,0xc3].includes(marker))
        return ['image/jpeg',bytes.readUInt16BE(offset+5),bytes.readUInt16BE(offset+3)]
      offset += length
    }
  }
}

export function picture(bytes: Buffer, declared?: string) {
  if (bytes.length > maxImageSize) throw Error('图片超过 8 MiB。')
  const info = dimensions(bytes)
  if (!info || !info[1] || !info[2] || (declared && declared.toLowerCase() !== info[0]))
    throw Error('图片损坏或格式不支持。')
  const [mimeType,width,height] = info
  if (width > 16384 || height > 16384 || width * height > 16777216) throw Error('图片分辨率过高。')
  return { mimeType, data:bytes.toString('base64') }
}

export function inlinePicture(data: unknown, mimeType: unknown, remaining: number) {
  if (typeof data !== 'string' || !data || (mimeType != null && typeof mimeType !== 'string'))
    throw Error('未收到有效图片。')
  if (data.length > 4 * Math.ceil(remaining / 3)) throw Error('本轮图片超过 8 MiB。')
  const bytes = Buffer.from(data,'base64')
  if (bytes.length > remaining) throw Error('本轮图片超过 8 MiB。')
  const file = picture(bytes,mimeType ?? undefined)
  if (file.data !== data) throw Error('图片编码无效。')
  return { file, size:bytes.length }
}

export async function externalPicture(value: unknown, cancel: AbortSignal) {
  if (typeof value !== 'string' || value.length > 4096 || !URL.canParse(value)) throw Error('图片地址无效。')
  const url = new URL(value)
  const { BlockList, isIP } = await import('node:net')
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !url.hostname.includes('.') ||
      isIP(url.hostname) || url.hostname.startsWith('[') || /\.(?:local|localhost|internal)\.?$/i.test(url.hostname))
    throw Error('仅支持公开的 HTTPS 图片。')
  const { get } = await import('node:https')
  const { lookup } = await import('node:dns')
  const blocked = new BlockList()
  for (const subnet of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','172.16.0.0/12',
    '192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16','198.18.0.0/15','198.51.100.0/24',
    '203.0.113.0/24','224.0.0.0/3']) {
    const [address,prefix] = subnet.split('/')
    blocked.addSubnet(address, Number(prefix))
  }
  const signal = AbortSignal.any([cancel,AbortSignal.timeout(12000)])
  const bytes = await new Promise<Buffer>((resolve,reject) => {
    // Resolve on the actual connection to prevent a second DNS lookup after validation.
    const request = get(url, {
      agent:false, signal, family:4, headers:{Accept:'image/png,image/jpeg,image/webp,image/gif'},
      lookup(host, options, callback) {
        lookup(host,4,(error,address) => {
          if (!error && blocked.check(address)) return callback(Error('不可访问此地址。'),'',4)
          callback(error,address,4)
        })
      },
    }, response => {
      const chunks: Buffer[] = []
      let length = 0
      const stop = (message: string) => {
        reject(Error(message))
        response.destroy()
      }
      response.on('error', () => reject(Error('图片传输中断。')))
      if (response.statusCode !== 200) return stop('外部图片不可用。')
      if (Number(response.headers['content-length']) > maxImageSize) return stop('图片超过 8 MiB。')
      response.on('data', (chunk: Buffer) => {
        length += chunk.length
        if (length > maxImageSize) return stop('图片超过 8 MiB。')
        chunks.push(chunk)
      })
      response.on('end', () => resolve(Buffer.concat(chunks,length)))
    })
    request.on('error', () => reject(Error(cancel.aborted ? '已取消。' : signal.aborted ? '加载超时。' : '无法加载外部图片。')))
  })
  return picture(bytes)
}
