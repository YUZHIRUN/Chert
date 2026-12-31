import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

type Wallet = { currency: string; balance: string }
type Profile = {
  ctx: {
    deepseekAccount?: { getBalance(client: object): Promise<null | {status:string; value:Wallet[]; bonusWallets:Wallet[]}> }
    deepseekAuth?: { authorize(request: object, signal: AbortSignal): Promise<{endpoint:string; headers:Record<string,string>} | undefined> }
  }
  shutdown: { shutdown(code: number): Promise<void> }
}

async function query({ctx}: Profile, route: string, version: string) {
  if (route === 'deepseek-account') {
    if (!ctx.deepseekAccount) return {error:'unsupported'}
    const wallet = await ctx.deepseekAccount.getBalance({
      version, locale:'zh-CN', timezoneOffsetSeconds:-new Date().getTimezoneOffset() * 60,
    })
    if (!wallet) return {error:'login'}
    if (wallet.status !== 'ready') return {error:'unavailable'}
    return {wallets:[...wallet.value.map(({currency,balance}) => ({currency,amount:balance,kind:'normal'})),
      ...wallet.bonusWallets.map(({currency,balance}) => ({currency,amount:balance,kind:'bonus'}))]}
  }
  if (route !== 'deepseek-official' || !ctx.deepseekAuth) return {error:'unsupported'}
  const url = 'https://api.deepseek.com/user/balance'
  const signal = AbortSignal.timeout(12000)
  const auth = await ctx.deepseekAuth.authorize({
    consumer:'chert', accepts:['api-key'], billing:'api-key', route, destination:{url},
  }, signal)
  if (!auth || auth.endpoint !== url) return {error:'login'}
  const response = await fetch(url, {headers:auth.headers, redirect:'error', signal})
  if (response.status === 401 || response.status === 403) return {error:'login'}
  if (!response.ok) return {error:'unavailable'}
  const result = await response.json() as {balance_infos?:{currency:string; total_balance:string}[]}
  return {wallets:result.balance_infos?.map(({currency,total_balance}) => ({currency,amount:total_balance,kind:'total'}))}
}

async function main() {
  // Run under the installed CLI's Node, so its own profile resolves credentials without exposing them to Electron.
  const [, , entry, route] = process.argv
  const runtime = createRequire(entry)
  const load = (id: string) => import(pathToFileURL(runtime.resolve(id)).href)
  const {runProfile} = await load('@deepseek-ai/dsh/profile-boot')
  const {loadLayeredEnv} = await load('@deepseek-ai/dsh-app-boot')
  const profile: Profile = await runProfile({environment:loadLayeredEnv('dsh'), profile:'acp', patchFiles:[], args:[]})
  try {
    const response = await query(profile, route, runtime('@deepseek-ai/dsh/package.json').version)
    await new Promise<void>((resolve, reject) => {
      if (!process.send) return reject(Error('Missing IPC channel'))
      process.send(response, (error: Error | null) => error ? reject(error) : resolve())
    })
  } finally {
    await profile.shutdown.shutdown(0)
  }
}

main().catch(() => {
  if (process.connected) process.send?.({error:'unavailable'})
  process.exitCode = 1
})
