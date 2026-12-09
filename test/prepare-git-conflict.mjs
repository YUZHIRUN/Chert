import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const header = 'bsw/CanIf/CanIf_发送配置.toml'
export const guide = 'docs/旧版标定迁移.md'
export const binary = 'config/台架标定.bin'
export const blameDoc = 'docs/发送策略说明.txt'
export const cAdmission = 'bsw/CanIf/CanIf_TxAdmission.c'
export const cRoutes = 'bsw/CanIf/CanIf_TxRouteTable.c'
export const cDense = 'bsw/CanIf/CanIf_TxScheduling.c'
export const cWide = 'bsw/CanIf/CanIf_TxAudit.c'

export const configuration = (depth, policy) => [
  '[can_if]',
  '# CAN 接口发送队列，每个控制器独立配置。',
  'CANIF_TX_QUEUE_DEPTH = ' + depth,
  '',
  'CANIF_TX_CONFIRMATION = true',
  'CANIF_RX_INDICATION = true',
  'CANIF_DEV_ERROR_DETECT = true',
  '',
  '# TxBuffer 分配策略。',
  'CANIF_TX_BUFFER_POLICY = "' + policy + '"',
  '',
].join('\n')

function admissionSource(revision) {
  const rules = Array.from({ length: 48 }, (_, mode) =>
    '    case ' + mode + 'u: return pending < ' + (4 + mode % 12 + revision * 7) +
    'u && payload <= ' + (8 + (mode % 6) * 8) + 'u && budget >= ' + (2 + mode % 5 + revision * 4) + 'u;')
  return [
    '#include <stdbool.h>',
    '',
    '/* Admission rules per transmit mode. */',
    'bool CanIf_TxMayEnqueue(unsigned mode, unsigned pending, unsigned payload, unsigned budget)',
    '{',
    '    switch (mode) {',
    ...rules,
    '    default: return false;',
    '    }',
    '}',
    '',
  ].join('\n')
}

function routeTableSource(revision) {
  const routes = Array.from({ length: 128 }, (_, channel) =>
    '    { ' + channel + 'u, ' + (channel % 8) + 'u, ' + (16 + channel % 24 + revision * 16) +
    'u, ' + (35 + channel % 20 + revision * 30) + 'u },')
  return [
    '#include <stddef.h>',
    '',
    'typedef struct {',
    '    unsigned channel;',
    '    unsigned controller;',
    '    unsigned queueDepth;',
    '    unsigned deadlineTicks;',
    '} CanIf_TxRoute;',
    '',
    'static const CanIf_TxRoute CanIf_Routes[] = {',
    ...routes,
    '};',
    '',
    'const CanIf_TxRoute *CanIf_GetTxRoute(size_t path)',
    '{',
    '    return path < sizeof CanIf_Routes / sizeof CanIf_Routes[0] ? &CanIf_Routes[path] : NULL;',
    '}',
    '',
  ].join('\n')
}

function schedulingSource(revision) {
  const checks = Array.from({ length: 10 }, (_, channel) => [
    '    if (channel == ' + channel + 'u && depth >= ' + (3 + channel + revision * 4) + 'u) score += ' + (5 + revision * 3) + 'u;',
    '    if (channel == ' + channel + 'u && delay >= ' + (20 + channel + revision * 8) + 'u) score += ' + (7 + revision * 4) + 'u;',
    '    if (channel == ' + channel + 'u && expired) score += 2u;',
    '    if (channel == ' + channel + 'u && overrun) score += 3u;',
    '    if (channel == ' + channel + 'u && retry) score += 1u;',
  ]).flat()
  return [
    '#include <stdbool.h>',
    '',
    '/* Score a frame for the next transmit slot. A higher score is served first. */',
    'unsigned CanIf_ScheduleTx(unsigned channel, unsigned depth, unsigned delay, bool expired, bool overrun, bool retry)',
    '{',
    '    unsigned score = 0u;',
    ...checks,
    '    return score;',
    '}',
    '',
  ].join('\n')
}

function auditSource(revision) {
  const deadlines = Array.from({ length: 24 }, (_, slot) =>
    'route-' + String(slot + 1).padStart(2, '0') + ':deadline=' + (40 + slot + revision * 30) + 'ms')
  return [
    '/* Snapshot written to the transmit configuration audit. */',
    'const char CanIf_TxAudit[] = "' + deadlines.join(' | ') + '";',
    '',
  ].join('\n')
}

function writeCScenarios(root, revision) {
  return Promise.all([
    writeFile(join(root, cAdmission), admissionSource(revision)),
    writeFile(join(root, cRoutes), routeTableSource(revision)),
    writeFile(join(root, cDense), schedulingSource(revision)),
    writeFile(join(root, cWide), auditSource(revision)),
  ])
}

const gitArgs = (root, args) => [
  '-C', root, '-c', 'core.quotePath=false', '-c', 'core.hooksPath=' + join(root, '.git', 'demo-hooks'), ...args,
]

async function ensureCConflictText(root, path) {
  const working = join(root, path)
  const marker = '\n<<<<<<< HEAD\n'
  if ((await readFile(working)).includes(marker)) return

  // Some Windows file-protection tools wrap C files written by Git. Recreate
  // the preview from this fixture's text stages while keeping its unmerged index.
  const stages = [2, 1, 3]
  const scratch = stages.map((stage) => join(root, '.git', 'chert-fixture-stage-' + stage + '.txt'))
  try {
    await Promise.all(stages.map((stage, index) => writeFile(
      scratch[index], execFileSync('git', gitArgs(root, ['show', ':' + stage + ':' + path])),
    )))
    const merged = spawnSync('git', gitArgs(root, [
      'merge-file', '-p', '--diff3', '-L', 'HEAD', '-L', '共同基线', '-L', 'feature/can-tx-tuning', ...scratch,
    ]))
    assert.ok(merged.status > 0 && merged.status < 128 && merged.stdout?.includes(marker),
      '无法从 Git 索引生成冲突文本。' + (merged.stderr || ''))
    await writeFile(working, merged.stdout)
    assert.ok((await readFile(working)).includes(marker), '生成的 C 文件仍无法读取为冲突文本。' + path)
  } finally {
    await Promise.all(scratch.map((file) => rm(file, { force: true })))
  }
}

export function gitAt(root, ...args) {
  return execFileSync('git', gitArgs(root, args), {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd()
}

const contextSubject = [
  '补充发送队列的配置与验收说明',
  '每个控制器有自己的发送队列，应用提交的请求在满足当前模式和缓冲区约束时入队',
  '主线按发送截止时间分配缓冲区，防止周期较短的报文被长时间占用',
  '高负载分支调整为按优先级分配，同时增加了队列深度，用来观察突发诊断流量与普通通信之间的竞争',
  '合并时需要独立决定队列容量和缓冲区策略，并核对选择后的组合是否符合项目需要',
  '保留两边的选项会顺序插入两侧的内容，配置字段只能保留一份时需要二次编辑',
  '请同时检查原有的发送确认、接收通知和开发错误检测，这些相邻设置属于未修改的上下文',
  '旧台架的迁移说明在一个分支中被保留更新，在另一个分支中被删除，需确认目标台架是否仍使用旧文档',
  '二进制标定包有两个完整版本，可在确认后保留与目标配置相符的一份',
  '验收时依次检查未解决计数、上一处与下一处跳转、原始标记、撤销以及暂存结果',
  '确认完成后在 Git 状态中核对三个文件均已退出冲突区，再依据项目提交规范完成合并',
].join('。') + '。'

export async function createConflict(root) {
  await mkdir(root)
  const git = (...args) => gitAt(root, ...args)
  await Promise.all([header, guide, binary].map((path) => mkdir(dirname(join(root, path)), { recursive: true })))
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Chert 配置验证')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  git('config', 'merge.conflictStyle', 'diff3')
  await Promise.all([
    writeFile(join(root, '.gitattributes'), header + ' conflict-marker-size=9\n*.bin binary\n'),
    writeCScenarios(root, 0),
    writeFile(join(root, header), configuration(16, 'CANIF_FIFO')),
    writeFile(join(root, guide), '# 旧版标定迁移\n\n兼容现有台架。\n'),
    writeFile(join(root, binary), Buffer.from([0, 1, 16])),
    writeFile(join(root, blameDoc), '发送策略说明\n\n主线策略需核对缓冲区和周期设置。\n\n台架验证由项目成员执行。\n'),
  ])
  git('add', '-A')
  git('commit', '-qm', '初始化 CAN 接口配置')
  await writeFile(join(root, blameDoc), '发送策略说明\n\n发送容量与缓冲区分配要分别验收。\n\n台架验证由项目成员执行。\n')
  git('add', '--', blameDoc)
  git('commit', '-qm', contextSubject)
  git('switch', '-qc', 'feature/can-tx-tuning')
  await writeCScenarios(root, 2)
  await writeFile(join(root, header), configuration(48, 'CANIF_PRIORITY'))
  await writeFile(join(root, binary), Buffer.from([0, 1, 48]))
  git('rm', '-q', '--', guide)
  git('add', '-A')
  git('commit', '-qm', '适配高负载发送队列', '--author=发送策略维护者 <incoming@example.invalid>')
  git('switch', '-q', 'main')
  await Promise.all([
    writeCScenarios(root, 1),
    writeFile(join(root, header), configuration(32, 'CANIF_DEADLINE')),
    writeFile(join(root, guide), '# 旧版标定迁移\n\n保留旧版台架迁移步骤。\n'),
    writeFile(join(root, binary), Buffer.from([0, 1, 32])),
  ])
  git('add', '-A')
  git('commit', '-qm', '调整主线发送策略', '--author=主线配置维护者 <current@example.invalid>')
  const merge = spawnSync('git', gitArgs(root, ['merge', '--no-edit', 'feature/can-tx-tuning']), { encoding: 'utf8' })
  assert.equal(merge.status, 1, merge.stderr || merge.stdout)
  const files = git('diff', '--name-only', '--diff-filter=U').split('\n')
  assert.deepEqual(new Set(files), new Set([header, guide, binary, cAdmission, cRoutes, cDense, cWide]))
  for (const path of [cAdmission, cRoutes, cDense, cWide]) await ensureCConflictText(root, path)
}

const modulePath = fileURLToPath(import.meta.url)
if (process.argv[1] && resolve(process.argv[1]) === modulePath) {
  const name = process.argv[2] || 'git-conflict-demo-review'
  if (!/^git-conflict-demo(?:-[a-z0-9-]+)?$/.test(name)) throw Error('目录名须为 git-conflict-demo 或以 git-conflict-demo- 开头。')
  const destination = join(dirname(modulePath), name)
  try {
    await createConflict(destination)
    console.log('已生成含有七个冲突文件的样例工程。\n' + destination)
  } catch (error) {
    if (error.code !== 'EEXIST' || error.path !== destination) throw error
    console.log('样例目录已存在，已保留。若需新副本，请指定另一目录名。\n' + destination)
  }
}
