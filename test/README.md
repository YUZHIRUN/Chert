# Chert Git 冲突样例

用 Chert 的「打开工程」选择本目录下的 `git-conflict-demo-review`。然后打开左侧「源代码管理」，在「冲突文件」中查看七个带真实 Git 冲突的文件。

- `bsw/CanIf/CanIf_TxAdmission.c` 有一处连续 48 行的 C 冲突，覆盖发送准入规则。
- `bsw/CanIf/CanIf_TxRouteTable.c` 有一处连续 128 行的 C 冲突，覆盖路由表。可以在任意一侧纵向滚动，检查两侧是否一起移动。拖动两侧对照与合并结果之间的分隔条可调整高度，双击恢复默认。
- `bsw/CanIf/CanIf_TxScheduling.c` 有 10 处密集冲突，每处涉及连续 2 行。相邻两块之间只有 3 行相同代码，可测试连续采用、跳转、选中态和撤销。
- `bsw/CanIf/CanIf_TxAudit.c` 是超长单行 C 字符串冲突，可测试横向联动以及临时关闭、重新开启同步滚动。
- `bsw/CanIf/CanIf_发送配置.toml` 有两处文本冲突。可以在上方逐块对照，或点下方的冲突占位切换到对应位置。可尝试采用任一侧、保留两边、手动合并和撤销。点击「手动合并」或「原始标记」可切回冲突占位。两侧使用不同的样例提交作者。
- `docs/旧版标定迁移.md` 是一侧修改、一侧删除。选择保留文件或保留删除结果时会弹出确认。
- `config/台架标定.bin` 是二进制冲突，可选择一侧的完整版本。
- `docs/发送策略说明.txt` 的第 3 行来自一条较长的提交。右键选择「查看提交信息」，可以检验卡片位置、拖动和滚动。

默认样例可直接打开。若目录尚未生成，在 Chert 仓库根目录运行：

```powershell
node test/prepare-git-conflict.mjs
```

如果已经解决过冲突，运行 `node test/prepare-git-conflict.mjs git-conflict-demo-review-2` 可生成一份新样例。脚本会保留已有样例和其中的改动。实际生成的目录是独立的本地测试仓库，由父仓库忽略。
