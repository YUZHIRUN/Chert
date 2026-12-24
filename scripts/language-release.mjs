import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const sorted = record => Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]))

function builtIn(coreLanguages) {
  const { packages } = json('package-lock.json')
  const libraries = {}
  const licenses = []
  for (const name of [...coreLanguages.flatMap(id => ['@codemirror/lang-' + id, '@lezer/' + id]),
    '@lezer/common', '@lezer/highlight', '@lezer/lr']) {
    const directory = 'node_modules/' + name
    const { version, resolved, integrity } = packages[directory]
    const installed = json(directory + '/package.json')
    assert.equal(installed.version, version, name)
    assert.equal(installed.license, 'MIT', name)
    assert.equal(resolved, 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').pop() + '-' + version + '.tgz')
    assert.match(integrity, /^sha512-[a-zA-Z0-9+/]{86}==$/, name)
    libraries[name] = { version, url: resolved, integrity, license: installed.license }
    licenses.push(name + ' ' + version + '\n' + readFileSync(directory + '/LICENSE', 'utf8').trim())
  }
  const cargo = readFileSync('Cargo.lock', 'utf8')
  for (const record of cargo.split('[[package]]')) {
    const name = record.match(/^name = "(tree-sitter(?:-c|-cpp|-language|-highlight)?)"/m)?.[1]
    if (!name) continue
    const version = record.match(/^version = "([^"]+)"/m)[1]
    const source = record.match(/^source = "([^"]+)"/m)[1]
    const checksum = record.match(/^checksum = "([a-f0-9]{64})"/m)?.[1]
    if (checksum) {
      assert.equal(source, 'registry+https://github.com/rust-lang/crates.io-index')
    } else {
      assert.match(source, /^git\+https:\/\/github\.com\/tree-sitter\/tree-sitter(?:-cpp)?\?rev=([a-f0-9]{40})#\1$/, name)
    }
    const url = checksum ? 'https://static.crates.io/crates/' + name + '/' + name + '-' + version + '.crate' : source
    libraries[name] = { version, url, integrity: checksum ? 'sha256:' + checksum : source.split('#')[1], license: 'MIT' }
  }
  const queries = readFileSync('backend/queries/UPSTREAM.md', 'utf8')
  const links = [...queries.matchAll(/\((https:\/\/github\.com\/[^)]+\/tree\/[a-f0-9]{40}[^)]*)\)/g)].map(match => match[1])
  assert.equal(links.length, 2)
  assert.ok(links[0].startsWith('https://github.com/zed-industries/zed/tree/'))
  assert.ok(links[1].startsWith('https://github.com/tree-sitter-grammars/tree-sitter-doxygen/tree/'))
  libraries['zed-c-cpp-queries'] = { url: links[0], license: 'LICENSE-GPL' }
  libraries['tree-sitter-doxygen'] = { url: links[1], license: 'MIT' }
  licenses.push('tree-sitter-doxygen\n' + readFileSync('backend/queries/doxygen/LICENSE', 'utf8').trim())
  licenses.push('Zed C/C++ queries\n' + readFileSync('LICENSE-GPL', 'utf8').trim())
  return { libraries: sorted(libraries), licenses }
}

export function languageRelease() {
  // Use the compiled installer tables, without booting Electron or resolving any tools.
  const { coreLanguages, languageBundles, supportCatalog, latestModeVersion } = require('../dist-shell/languages.js')
  const { localDependencies, localReleases } = require('../dist-shell/localAssets.cjs')
  const { grammarFile, grammarReleases, legacyDigests, offlineFile, releases, sdk, workerPackages, xmlSchema, npmUrl } =
    require('../dist-shell/languageReleases.cjs')
  const archives = {}
  function register(name, version, url, archive, license, file) {
    const key = name + '@' + version
    const source = new URL(url)
    assert.ok(version && license && source.protocol === 'https:' && !source.username && !source.password, key)
    const native = ['rust-analyzer', 'taplo', 'ruff'].includes(name)
    if (native) {
      const prefix = {
        'rust-analyzer': 'https://github.com/rust-lang/rust-analyzer/releases/download/',
        taplo: 'https://github.com/tamasfe/taplo/releases/download/' + version + '/',
        ruff: 'https://files.pythonhosted.org/packages/',
      }[name]
      assert.ok(source.href.startsWith(prefix) && /^[a-f0-9]{64}$/.test(archive), key)
    } else {
      assert.equal(source.href, name === 'xml.xsd' ? 'https://www.w3.org/2001/xml.xsd' : npmUrl(name, version))
      assert.match(archive, /^[a-zA-Z0-9+/]{86}==$/, key)
    }
    const record = { url, file: file ?? source.pathname.split('/').pop(), license,
      integrity: native ? 'sha256:' + archive : 'sha512-' + archive }
    if (native) record.platform = 'win32-x64'
    if (archives[key]) assert.deepEqual(record, archives[key], key)
    archives[key] = record
    return key
  }
  const npm = (name, version, hash, license, file) => register(name, version, npmUrl(name, version), hash, license, file)
  const tools = {}
  for (const [group, { tool, version, license }] of Object.entries(supportCatalog)) {
    const versions = releases[tool]
    assert.ok(versions.some(release => release.version === version), group)
    const resources = []
    const compatible = []
    for (const entry of versions) {
      if (workerPackages[tool]) {
        assert.equal(versions.length, 1)
        for (const dependency of workerPackages[tool]) resources.push(npm(...dependency))
        if (tool === 'xml-tools') resources.push(register('xml.xsd', '2009-01', xmlSchema.url, xmlSchema.archive, 'W3C'))
      } else {
        const collection = entry.version === version ? resources : compatible
        collection.push(register(tool, entry.version, entry.url, entry.archive, license, offlineFile(tool, entry.version, entry.url)))
        if (tool === 'typescript-language-server') resources.push(register('typescript', sdk.version, sdk.url, sdk.archive, 'Apache-2.0'))
      }
    }
    assert.deepEqual(new Set(resources.map(key => archives[key].license)), new Set(license.split(' / ')), group)
    tools[group] = { tool, version, resources, compatible }
  }
  const bundles = {}
  for (const [id, { modules, tools: groups }] of Object.entries(languageBundles)) {
    const resources = modules.map(name => {
      const [version, hash] = grammarReleases[name]
      return npm(name, version, hash, 'MIT', grammarFile(name))
    })
    for (const name of localDependencies([id])) {
      const { version, archive, license } = localReleases[name]
      resources.push(npm(name, version, archive, license))
    }
    for (const key of groups) assert.ok(tools[key], key)
    bundles[id] = { resources, tools: groups }
  }
  assert.ok(legacyDigests.has(latestModeVersion))
  const legacy = [...legacyDigests].map(([version, hash]) => npm('@codemirror/legacy-modes', version, hash, 'MIT'))
  const { libraries, licenses } = builtIn(coreLanguages)
  return {
    manifest: {
      chert: json('package.json').version, notices: ['language-core-licenses.txt', 'language-licenses.txt'],
      coreLanguages, libraries, bundles, tools, legacy, archives: sorted(archives),
    },
    notices: licenses.join('\n\n') + '\n',
  }
}

export function writeLanguageRelease() {
  const { manifest, notices } = languageRelease()
  writeFileSync('dist/language-packages.json', JSON.stringify(manifest, null, 2) + '\n')
  writeFileSync('dist/language-core-licenses.txt', notices.replaceAll('\r\n', '\n'))
}
