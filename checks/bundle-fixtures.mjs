import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

export const sourceDirectory = resolve(process.env.CHERT_TEST_PACKS ?? 'artifacts/r125packs/offline')

export async function enableScriptSyntax(app, page) {
  if (existsSync(sourceDirectory)) {
    await app.evaluate(({ dialog }, folder) => {
      const original = dialog.showOpenDialog
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = original
        return { canceled: false, filePaths: [folder] }
      }
    }, sourceDirectory)
  }
  await page.evaluate(async action => {
    await window.chert.changeLanguage('web', action)
    await window.chert.changeSupport('web', 'disable')
  }, existsSync(sourceDirectory) ? 'offline' : 'install')
}

export async function installLanguage(app, page, online = process.argv.includes('--online')) {
  if (!online) await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, sourceDirectory)
  const panel = page.locator('#language-detail')
  const box = panel.locator('.package-box')
  await box.getByRole('button', { name: online ? /安装语言包|补齐语言包/ : '离线安装…' }).click()
  await panel.getByRole('status').waitFor({ state: 'hidden', timeout: 120000 })
  assert.equal(await panel.getByRole('alert').count(), 0, await panel.innerText())
  await box.getByText('已安装', { exact: true }).waitFor()
}

export async function uninstallLanguage(page) {
  const box = page.locator('#language-detail .package-box')
  await box.getByRole('button', { name: '卸载', exact: true }).click()
  await box.getByRole('button', { name: '确认卸载', exact: true }).click()
  await box.getByRole('button', { name: '安装语言包' }).waitFor()
  await page.locator('#language-detail').getByRole('status').waitFor({ state: 'hidden' })
}
