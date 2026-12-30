import { _electron } from 'playwright-core'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { tmpdir } from 'node:os'

// Existing feature tests start with known projects. First use and revocation have a separate, unseeded test.
export const fixtureElectron = {
  async trust(page) {
    const dialog = page.locator('dialog.trust-dialog[open]')
    await dialog.getByRole('button', { name: '信任工程', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
  },
  async launch(options) {
    const profile = options.args.find(value => value.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length)
    if (!profile) throw Error('Desktop fixtures require an isolated profile')
    await mkdir(profile, { recursive: true })
    const directory = relative(await realpath(tmpdir()), await realpath(profile)).split(sep)[0]
    if (!directory.startsWith('chert-')) throw Error('Expected a Chert test profile in the temporary directory')
    const record = join(profile, 'project-trust.json')
    let entries = []
    try { entries = JSON.parse(await readFile(record, 'utf8')) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    const decisions = new Map(entries)
    for (const path of options.args.slice(1)) {
      if (path.startsWith('--')) continue
      try {
        const name = await realpath(path)
        if ((await stat(name)).isDirectory()) decisions.set(name, true)
        else if (/\.ew[wp]$/i.test(name)) decisions.set(dirname(name), true)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
    if (decisions.size > entries.length) await writeFile(record, JSON.stringify([...decisions]))
    return _electron.launch(options)
  },
}
