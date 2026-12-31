import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileBadge, fileTypes } from '../ui/fileIcons.js'
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'
import { buildWindowsRelease } from './build.mjs'

const metadata = JSON.parse(readFileSync('package.json', 'utf8'))
const { version, main, name, productName, author } = metadata
const platform = 'win-x64'
const mainExecutable = 'main.exe'
const stem = 'Chert-' + version + '-' + platform
const output = resolve('artifacts/windows')
const compiler = process.env.CHERT_NSIS || join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'NSIS/makensis.exe')
const clangd = resolve(process.env.CHERT_LLVM_DIR || 'target/tools/clangd')
const runtime = resolve('node_modules/electron/dist')
const run = (file, args, options) => execFileSync(file, args, { windowsHide: true, stdio: 'inherit', ...options })

function copy(source, destination) {
  mkdirSync(dirname(destination), { recursive: true })
  cpSync(source, destination, { recursive: true, errorOnExist: true, force: false })
}

function brand(file, icon) {
  const ico = readFileSync(icon)
  const executable = NtExecutable.from(readFileSync(join(runtime, 'electron.exe')), { ignoreCert: true })
  const resources = NtExecutableResource.from(executable)
  const group = Resource.IconGroupEntry.fromEntries(resources.entries)[0]
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang,
    Data.IconFile.from(ico).icons.map(item => item.data))
  writeExecutable(file, executable, resources, productName, 'Chert')
}

function writeExecutable(file, executable, resources, description, internalName) {
  const info = Resource.VersionInfo.fromEntries(resources.entries)[0] ?? Resource.VersionInfo.createEmpty()
  info.lang = 1033
  const numbers = version.split('.').map(Number)
  info.setFileVersion(...numbers, 0, 1033)
  info.setProductVersion(...numbers, 0, 1033)
  info.setStringValues({ lang: 1033, codepage: 1200 }, {
    ProductName: productName, FileDescription: description, CompanyName: author,
    OriginalFilename: basename(file), InternalName: internalName, LegalCopyright: '© ' + author + ' and Chert contributors',
  })
  info.outputToResourceEntries(resources.entries)
  resources.outputResource(executable)
  writeFileSync(file, Buffer.from(executable.generate()))
}

function runtimeModules(app) {
  const packages = new Set()
  // Separate entry points keep Vue tooling out of the startup path and leave user-installed workers external.
  for (const id of ['@xmldom/xmldom', 'vue/compiler-sfc', '@vue/compiler-core', '@vue/shared']) {
    const outfile = join(app, 'node_modules', id, 'index.js')
    // The Node SFC compiler pulls in optional template engines. The parser build is self-contained.
    const contents = id === 'vue/compiler-sfc'
      ? 'export {parse, parseCache, babelParse, extractIdentifiers} from "./node_modules/@vue/compiler-sfc/dist/compiler-sfc.esm-browser.js"'
      : 'module.exports = require(' + JSON.stringify(id) + ')'
    const result = buildSync({
      stdin: { contents, resolveDir: process.cwd() },
      bundle: true, platform: 'node', format: 'cjs', target: 'node22', minify: true, outfile,
      define: { 'process.env.NODE_ENV': '"production"' }, metafile: true,
    })
    for (const input of Object.keys(result.metafile.inputs)) {
      const [folder] = input.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/) || []
      if (folder) packages.add(folder)
    }
  }
  const notices = []
  for (const folder of [...packages].sort()) {
    const license = readdirSync(folder).find(file => /^(license|licence)(\.md|\.txt)?$/i.test(file))
    assert.ok(license, '缺少许可文件 ' + folder)
    const dependency = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
    notices.push(dependency.name + ' ' + dependency.version + '\n' + readFileSync(join(folder, license), 'utf8'))
  }
  writeFileSync(join(app, 'desktop-licenses.txt'), notices.join('\n\n'))
}

function stage(root, icon) {
  const resources = join(root, 'resources')
  const app = join(resources, 'app')
  mkdirSync(app, { recursive: true })
  for (const file of readdirSync(runtime, { withFileTypes: true })) {
    if (file.isFile() && !['electron.exe', 'version'].includes(file.name))
      copy(join(runtime, file.name), join(root, file.name))
  }
  for (const file of ['en-US.pak', 'zh-CN.pak']) copy(join(runtime, 'locales', file), join(root, 'locales', file))
  brand(join(root, mainExecutable), icon)
  copy(icon, join(resources, 'Chert.ico'))
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name, productName, author, version, main }) + '\n')
  for (const file of ['dist', 'LICENSE-GPL', 'LICENSE-APACHE']) copy(file, join(app, file))
  for (const file of readdirSync('desktop', { recursive: true })) {
    if (!file.endsWith('.cts') && !file.endsWith('.ts')) continue
    const compiled = file.replace(/\.cts$/, '.cjs').replace(/\.ts$/, '.js')
    copy(join('dist-shell', compiled), join(app, 'dist-shell', compiled))
  }
  runtimeModules(app)
  const core = NtExecutable.from(readFileSync('target/x86_64-pc-windows-msvc/release/chert-core.exe'))
  mkdirSync(join(resources, 'tools'), { recursive: true })
  writeExecutable(join(resources, 'tools/code.exe'), core, NtExecutableResource.from(core),
    'Chert File Service', 'chert-core')
  const server = join(clangd, 'bin/clangd.exe')
  const major = /clangd version (\d+)/.exec(execFileSync(server, ['--version'], { encoding: 'utf8', windowsHide: true }))?.[1]
  assert.ok(major, '无法识别 clangd 版本')
  // clangd resolves its built-in headers relative to the parent of its executable directory.
  const serverDirectory = join(resources, 'clangd')
  mkdirSync(serverDirectory)
  const serverImage = NtExecutable.from(readFileSync(server))
  const serverResources = NtExecutableResource.from(serverImage)
  const info = Resource.VersionInfo.fromEntries(serverResources.entries)[0] ?? Resource.VersionInfo.createEmpty()
  info.setStringValues({ lang: 1033, codepage: 1200 }, {
    FileDescription: 'Chert C/C++ Language Service (clangd)', InternalName: 'clangd', OriginalFilename: 'clangd.exe',
  })
  info.outputToResourceEntries(serverResources.entries)
  serverResources.outputResource(serverImage)
  writeFileSync(join(serverDirectory, 'code.exe'), Buffer.from(serverImage.generate()))
  const headers = join('lib/clang', major, 'include')
  copy(join(clangd, headers), join(resources, headers))
  copy(join(clangd, 'LICENSE.TXT'), join(resources, 'tools/LLVM-LICENSE.txt'))
}

function windowsSdk() {
  // VsDevCmd can find MSVC without discovering the Windows SDK on a side-by-side installation.
  const kits = process.env.WindowsSdkDir || join(process.env['ProgramFiles(x86)'], 'Windows Kits/10')
  const sdk = readdirSync(join(kits, 'Include')).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .find(id => existsSync(join(kits, 'Include', id, 'um/windows.h')) &&
      existsSync(join(kits, 'Lib', id, 'um/x86/gdiplus.lib')) && existsSync(join(kits, 'Lib', id, 'ucrt/x86/libucrt.lib')))
  assert.ok(sdk, '制作安装界面需要 Windows SDK 的 x86 头文件和库')
  return { headers: join(kits, 'Include', sdk), libraries: join(kits, 'Lib', sdk) }
}

function prepareSetup(directory) {
  const locator = join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio/Installer/vswhere.exe')
  const studio = run(locator, ['-latest', '-products', '*', '-requires',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'],
  { stdio: 'pipe', encoding: 'utf8' }).trim()
  assert.ok(studio, '制作安装界面需要 Visual Studio C++ x86 构建工具')
  // NSIS uses an x86 plugin host even for a Windows x64 payload.
  run('cmd.exe', ['/d', '/c', 'call "%CHERT_SETUP_VS%" -no_logo -arch=x86 -host_arch=amd64 && '
    + 'cl /nologo /std:c++17 /utf-8 /EHsc /W4 /O1 /MT /LD "%CHERT_SETUP_SOURCE%" '
    + '/I"%CHERT_HEADERS%\\um" /I"%CHERT_HEADERS%\\shared" /I"%CHERT_HEADERS%\\ucrt" /I"%CHERT_HEADERS%\\winrt" '
    + '/link /LIBPATH:"%CHERT_LIB%\\um\\x86" /LIBPATH:"%CHERT_LIB%\\ucrt\\x86" /OUT:ChertSetup.dll '
    + '/OPT:REF /OPT:ICF user32.lib shell32.lib ole32.lib advapi32.lib gdiplus.lib gdi32.lib shlwapi.lib dwmapi.lib comctl32.lib'], {
    cwd: directory, windowsVerbatimArguments: true,
    env: { ...process.env, CHERT_SETUP_VS: join(studio, 'Common7/Tools/VsDevCmd.bat'),
      CHERT_HEADERS: headers, CHERT_LIB: libraries,
      CHERT_SETUP_SOURCE: resolve('scripts/setup-windows.cpp') },
  })
  const { languages } = createRequire(import.meta.url)('../dist-shell/languages.js')
  // Archive and database badges are also used by the tree for files the editor cannot open.
  const extensions = new Set([...Object.values(languages).flatMap(language => language.extensions),
    ...fileTypes.filter(([kind]) => !['archive', 'database', 'lock'].includes(kind))
      .flatMap(([, , , suffixes]) => suffixes.split(' ')), 'ewp', 'eww'])
  const groups = new Map([8, 16, 32, 64, 128].map(mask => [mask, []]))
  const colors = { aqua: '#007a8a', lilac: '#7044af', amber: '#985705', mint: '#06765c',
    blue: '#0062ad', copper: '#b44416', rose: '#b52958', neutral: '#425970' }
  const badges = { jsx: 'JSX', tsx: 'TSX', html: 'HT', css: '#', database: 'SQL', xml: 'XML',
    json: '{ }', toml: 'T', powershell: 'PS', shell: '>_', table: '≡', firmware: '01', text: 'TXT',
    image: 'IMG', document: '···', project: 'IAR' }
  const icons = new Map()
  for (const extension of extensions) {
    assert.match(extension, /^[a-z0-9]+$/)
    const { kind, mark, tone } = ['ewp', 'eww'].includes(extension)
      ? { kind: 'project', tone: 'blue' } : fileBadge('file.' + extension)
    const group = kind === 'firmware' ? 128 : kind === 'image' ? 64 :
      ['pdf', 'table', 'markdown', 'text'].includes(kind) ? 32 :
      ['xml', 'yaml', 'toml', 'json', 'project'].includes(kind) ? 16 : 8
    const label = badges[kind] ?? mark
    assert.match(kind, /^[a-z0-9]+$/)
    assert.ok(colors[tone] && label.length <= 3, kind)
    icons.set(kind, { kind, color: colors[tone], mark: label.replaceAll('&', '&amp;').replaceAll('<', '&lt;') })
    groups.get(group).push('!insertmacro ${Operation} "' + extension + '" "' + kind + '" "' + extension.toUpperCase() + '"')
  }
  const associations = [...groups].flatMap(([mask, rows]) => ['${If} $Flags & ' + mask, ...rows, '${EndIf}'])
  writeFileSync(join(directory, 'associations.nsh'), '\uFEFF!macro FileTypes Operation\r\n'
    + associations.join('\r\n') + '\r\n!macroend\r\n')
  mkdirSync(join(directory, 'icons'))
  writeFileSync(join(directory, 'art.json'), JSON.stringify([...icons.values()]))
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  run(join(runtime, 'electron.exe'), [resolve('scripts/setup-art.cjs'), directory], { env, timeout: 60000 })
  for (const name of icons.keys()) assert.ok(statSync(join(directory, 'icons', name + '.ico')).size)
  console.log(extensions.size, 'file associations,', icons.size, 'icons')
}

function packageFiles(root, files, bytes) {
  const script = []
  let previous
  let total = 0
  let percent = 0
  for (const file of files) {
    const folder = dirname(file)
    if (folder !== previous) {
      script.push('SetOutPath "$INSTDIR' + (folder === '.' ? '' : '\\' + folder) + '"')
      previous = folder
    }
    const length = statSync(join(root, file)).size
    if (length >= 1024 * 1024) script.push('!insertmacro Writing "' + file + '" ' + total)
    script.push('File "' + join(root, file) + '"')
    total += length
    const progress = Math.floor(total * 98 / bytes)
    if (progress > percent) {
      script.push('!insertmacro Progress ' + progress)
      percent = progress
    }
  }
  writeFileSync(join(dirname(root), 'payload.nsh'), '\uFEFF' + script.join('\r\n') + '\r\n')
}

function installer(root, icon, target) {
  const directory = dirname(root)
  copy(join(directory, 'icons'), join(root, 'resources/file-icons'))
  const entries = readdirSync(root, { recursive: true, withFileTypes: true })
  const files = entries.filter(item => item.isFile()).map(item => relative(root, join(item.parentPath, item.name))).sort()
  const folders = entries.filter(item => item.isDirectory()).map(item => relative(root, join(item.parentPath, item.name))).sort().reverse()
  assert.ok([...files, ...folders].every(path => !path.includes('$') && !path.startsWith('..')))
  const bytes = files.reduce((sum, file) => sum + statSync(join(root, file)).size, 0)
  packageFiles(root, files, bytes)
  // Uninstall only packaged files; a project or personal files may live under the selected directory.
  const remove = join(dirname(root), 'remove.nsh')
  writeFileSync(remove, '\uFEFF' + [
    ...files.filter(path => path !== mainExecutable).map(path => 'Delete "$INSTDIR\\' + path + '"'),
  ].join('\r\n') + '\r\n')
  writeFileSync(join(directory, 'folders.nsh'), '\uFEFF' + [
    ...folders.map(path => 'RMDir "$INSTDIR\\' + path + '"'),
  ].join('\r\n') + '\r\n')
  run(compiler, [
    '/V2', '/INPUTCHARSET', 'UTF8', '/DMAIN_EXE=' + mainExecutable, '/DICON=' + icon, '/DSOURCE=' + root, '/DOUTPUT=' + target,
    '/DSIZE_KIB=' + Math.ceil(bytes / 1024), '/DVERSION=' + version, '/DAUTHOR=' + author, '/DREMOVE_FILES=' + remove,
    '/DSETUP=' + directory, '/DSIZE_BYTES=' + bytes, '/DSIZE_MIB=' + (bytes / 1048576).toFixed(1),
    resolve('scripts/windows.nsi'),
  ], { env: { ...process.env, NSISDIR: dirname(compiler) } })
  console.log('Installed payload (bytes)', bytes)
}

assert.ok(existsSync(compiler), '设置 CHERT_NSIS 指向 NSIS 3 的 makensis.exe')
assert.ok(existsSync(join(clangd, 'bin/clangd.exe')), '设置 CHERT_LLVM_DIR 指向带内置头文件的 clangd 发行目录')
const { headers, libraries } = windowsSdk()
process.env.INCLUDE = [process.env.INCLUDE, ...['shared', 'ucrt', 'um', 'winrt'].map(id => join(headers, id))]
  .filter(Boolean).join(';')
process.env.LIB = [process.env.LIB, join(libraries, 'um/x64'), join(libraries, 'ucrt/x64')].filter(Boolean).join(';')
buildWindowsRelease()
mkdirSync(output, { recursive: true })
const temporary = mkdtempSync(join(output, 'build-'))
try {
  const root = join(temporary, 'Chert')
  const icon = join(temporary, 'Chert.ico')
  const setup = join(temporary, stem + '-setup.exe')
  const portable = join(temporary, stem + '-portable.zip')
  prepareSetup(temporary)
  stage(root, icon)
  installer(root, icon, setup)
  rmSync(join(root, 'resources/file-icons'), { recursive: true })
  writeFileSync(join(root, 'resources/portable'), '')
  run(join(process.env.SystemRoot, 'System32/tar.exe'), ['-a', '-cf', portable, '-C', temporary, 'Chert'])
  const checksums = []
  for (const file of [setup, portable]) {
    const digest = createHash('sha256').update(readFileSync(file)).digest('hex')
    checksums.push(digest + '  ' + basename(file))
    copyFileSync(file, join(output, basename(file)))
    console.log(basename(file), statSync(file).size, 'bytes', digest)
  }
  writeFileSync(join(output, stem + '-SHA256.txt'), checksums.join('\n') + '\n')
} finally {
  const resolved = realpathSync(temporary)
  if (dirname(resolved) === realpathSync(output) && basename(resolved).startsWith('build-'))
    rmSync(resolved, { recursive: true, maxRetries: 3 })
}
