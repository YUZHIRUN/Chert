import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isLocalLanguage, localParsers } from './languages.js'

const grammar = (name: string) => ['lumis.json', 'tree-sitter-' + name + '.wasm', 'LICENSE']

export const localReleases: Record<string, { version: string; license: string; archive: string; digest: string; files: string[] }> = {
  '@wasm-fmt/runtime': {
    version: '0.2.1', license: 'MIT OR Apache-2.0', archive: 'MMEcnEKGtUmxga18vgGVUXFl4zBeDV8OC5b7us0lOZOF1N7Rfk/u8Y3MgOVzj3f7J7+nbFIt6OPBX9nFsfJ+4g==',
    digest: '5f6339bfc3751b300dfc39b8c9ae4775b44a0a642484e343600d81c0102e5717', files: ['package.json','src/index.js','src/context.js','src/host.js','LICENSE-MIT','LICENSE-APACHE'],
  },
  '@wasm-fmt/shfmt': {
    version: '0.3.0', license: 'MIT OR Apache-2.0', archive: 'F02/L7cymXsn+Ya5KTWh78va07vdKgMTiUbwzsu/iFIBJJ5OBCPp7TrZVhvM3+U/aA3docH4ynjPjeT//nOynw==',
    digest: '86ee723590f8c503fb07574d304d5aae9443d1475d8bd708a1ad1a54fa2731c8', files: ['package.json','shfmt_node.js','shfmt_binding.js','shfmt_factory.js','shfmt.wasm','LICENSE-MIT','LICENSE-APACHE'],
  },
  'sql-formatter': {
    version: '15.10.1', license: 'MIT', archive: '27Jm3FNVyxE9eDBqCamhUv841pPUs9cZDOdhQ19hHQD+9DTrJH2TkYvN63BDnnhJBShQumKIzD5yKUeYdrjP0Q==',
    digest: '85b0dc27852fdfedabf8d58705907c89c7f2d4a574a6da69f55275abd8d0519e', files: ['dist/sql-formatter.min.js','LICENSE'],
  },
  '@lumis-sh/wasm-bash': {
    version: '0.26.8', license: 'MIT', archive: 'fmNL+3aJi2hpb5rFcHFUNd9Yr+KtdN4SbGWVWFBKl25ELiq32ZQ9vSqK533oX7K1GFVC+hcvJI2ZtNXwhZnZcQ==',
    digest: 'a8fe8d63d9368c0cc5a4209654ab8d118008a1b760d8c2c64e786a7a7fc89683', files: grammar('bash'),
  },
  '@lumis-sh/wasm-csharp': {
    version: '0.26.7', license: 'MIT', archive: 'SpvNMGOSetmxEeYdUr/m3EjXqZbXOP0jERtdMWPZw8e5KaNCppb8aJ+tDxzCvsn8v2UAVLyZYmItNA1spQ2v+g==',
    digest: 'ba66c1cb495ffe26c0c8f9b4c8e2ac95d565f34296ca33716299c6cf5e8ca62c', files: grammar('csharp'),
  },
  '@lumis-sh/wasm-dockerfile': {
    version: '0.26.5', license: 'MIT', archive: 'QxZ3SN5aeRZ2OBlSf2lsxqRLeqpUI//BfUiojPnMqwbrgF857yLTpKIr5cKKIcQL5xVeqpdykX5XxHRQKGPgSw==',
    digest: '11c36fc44f30495774ce2e8bbe259658a41736c0398e658efb0ba110242ce174', files: grammar('dockerfile'),
  },
  '@lumis-sh/wasm-java': {
    version: '0.26.5', license: 'MIT', archive: 'aZvC82UsHtKxc1qWJg0S4XlBcJKitret/Dlb99oEX7v4jYvjSy919QO9chpwRQAC7I9B4VI+dBokIkEQJdAwag==',
    digest: '6faef716605a2e90a07a3308ccd6344465403344428bb5aa8d3bc19bb6c83d18', files: grammar('java'),
  },
  '@lumis-sh/wasm-make': {
    version: '0.26.4', license: 'MIT', archive: '+tNyB6Xyb/TFECAP/I5zUwwNFX8f98SUJL/mK1qm/DPPbvJsosf2b6iZrhyp5z2RqOTSWa58vLKvtVaC0Y6PPg==',
    digest: 'ef85e49c9126e83309afce41669128033f9a18459be5d71b4ce1f3011bd4bc3a', files: grammar('make'),
  },
  '@lumis-sh/wasm-php': {
    version: '0.26.9', license: 'MIT', archive: '109LlFho35qaUhJ9Dk/I4HRRivR4W832F0x20F4+IeIiIcn8xFz3Lk8kEhyt54LAyqAMihnxY25DaOflG8J2uw==',
    digest: '385c394aff7060258a8fdca1e672cb64d6f01def8ab7c6291249010b041ba5ac', files: grammar('php'),
  },
  '@lumis-sh/wasm-powershell': {
    version: '0.26.7', license: 'MIT', archive: 'JHTbnvND5PTwetyfIC34zFQYpsWP6wD88Ru3fE0XnZJ51RUUbO7MnCmkHnBtfr4Ce3B4p9QkNCnaEbwX8tQ8+g==',
    digest: '3e01041372c435416c7d82ebb279d1661c2c03115156e64fbeddce842069111d', files: grammar('powershell'),
  },
  '@lumis-sh/wasm-ruby': {
    version: '0.26.6', license: 'MIT', archive: 'B7AEHcnT4v3CbatfxAoV8viZyLbgTI3JgwlgbMTajVkGmJ9D+iwCfe24PSCFqPEki6K/PK0b0nyhc1w5DA82AQ==',
    digest: 'd7bdac1c95236940f7a959eb392b3b89d8514d9d15cb3d18a71dcbdcd4f39d33', files: grammar('ruby'),
  },
  '@lumis-sh/wasm-sql': {
    version: '0.26.8', license: 'MIT', archive: 'h/buz7dkqIxFGdTnpwnAbAMai2tKo27dO629zf8YHe0HTsh10noGqaiz6sdMCgZ05Tqd6JU4kBoFRyE5PPJNFg==',
    digest: 'c867a1dd89480ab04068a0eb1002d68f3cce1fe25641e0d1e7da999c1fa01275', files: grammar('sql'),
  },
  '@lumis-sh/wasm-swift': {
    version: '0.26.7', license: 'MIT', archive: 'JhwJ5FEyxSg43dV8DekILFfI4KV3mXKu4E25EUpGbgQxVkXf9krTQmrwdp/W3+l6O63nJ2tdSLCgNlUpNrAFWw==',
    digest: '0f1d05fb9d5dee25d2f9ff29d0f24589494843fbad956de60237b388839f7182', files: grammar('swift'),
  },
  'web-tree-sitter': {
    version: '0.26.7', license: 'MIT', archive: 'KiZhelTvBA/ziUHEO7Emb75cGVAq8iGZNabYaZm53Zpy50NsXyOW+xSHlwHt5CVg/TRPZBfeVLTTobF0LjFJ1w==',
    digest: 'b1838572948e8b20050c18e3a35157e18c19ec33ffec98878a4f62699e5b2d52', files: ['web-tree-sitter.cjs','web-tree-sitter.wasm','LICENSE'],
  },
}

export function localDependencies(ids: string[]) {
  const names = new Set<string>()
  for (const id of ids) {
    if (!isLocalLanguage(id)) continue
    names.add('web-tree-sitter')
    names.add('@lumis-sh/wasm-' + localParsers[id])
    if (id === 'sql') names.add('sql-formatter')
    if (id === 'shell') {
      names.add('@wasm-fmt/runtime')
      names.add('@wasm-fmt/shfmt')
    }
  }
  return names
}

export async function verifyLocal(root: string, name: string) {
  const release = localReleases[name]
  const hash = createHash('sha256')
  const folder = join(root, name)
  if (!(await lstat(folder)).isDirectory()) throw Error('无效的工具目录。')
  for (const entry of release.files) {
    const file = join(folder, entry)
    const info = await lstat(file)
    if (!info.isFile() || info.size > 16 * 1024 * 1024) throw Error('无效的语言包文件。')
    hash.update(String(info.size) + ':').update(await readFile(file))
  }
  if (hash.digest('hex') !== release.digest) throw Error(name + ' 校验失败，请修复语言包。')
}
