> [!IMPORTANT]
> Remove this line to confirm you've reviewed this PR before submitting.

# Chert

简体中文桌面代码编辑器。Dev 从原生版提交 `b871eb11a0` 分出，使用 Electron、Vue、CodeMirror 6 和 Rust 构建。原生版及完整功能取舍记录位于 master。

## Windows x64 独立版

Chert 0.1.0 正式版，作者 YUZHIRUN。可从应用菜单栏的「关于」查看版本和作者。

安装版按当前用户安装。便携版需完整解压到可写目录，启动 `Chert\main.exe`，配置保存在程序旁的 `data`。便携版迁移时请妥善保管该目录，其中可能包含会话和信任记录。安装版升级前先卸载旧版，卸载默认保留用户配置。当前验证包未签名。

卸载时可勾选「同时删除个人配置和本地数据」。请先保存未保存的内容。此选项清理当前用户的 `%APPDATA%\Chert`，包括设置、会话、助手记录、信任记录、托管工具、索引和缓存。静默卸载默认保留数据。卸载器不会扫描工程目录、删除便携版数据或移除独立安装的第三方工具。Windows 11 的「用 Chert 打开」保留在「显示更多选项」中。

Windows 发行版的 Electron 主程序和子进程使用 `main.exe`，文件服务、内置终端宿主和 Git 辅助进程共用 `resources\tools\code.exe`，各自独立运行。Git 命令仍由用户安装的 `git.exe` 执行。内置 clangd 以独立子进程 `resources\clangd\code.exe` 运行，文件描述为 Chert C/C++ Language Service (clangd)。手动选择的外部工具沿用原路径。与 VS Code 同时运行时，请按完整路径或进程树区分。勾选用户 PATH 只会添加安装根目录，可用 `main.exe` 启动。

两种版本都包含 Electron 运行时、Release 文件服务、clangd 和内置头文件，用户无需安装 Rust 或 Node.js。Git、clang-format、Python 解释器和 IAR 编译器等按使用的功能另备。

安装向导随 Windows 应用主题选择「柔纸白」或「墨石」，右上角可以临时切换。通过「更多选项」选择桌面快捷方式、资源管理器右键菜单、用户 PATH 和文件关联。注册文件类型后，可从完成页进入 Windows 的「默认应用」逐项选择 Chert。已有的默认应用继续生效，选择 Chert 后对应类型才使用 Chert 的文档图标。便携版不注册系统集成。

「更多选项 → 文件关联」按源码与脚本、配置与工程、文档与表格、图片、固件五组选择。交互安装时，五组文件关联、桌面快捷方式、右键菜单和用户 PATH 均默认勾选，可按需取消。静默安装 `/S` 只添加开始菜单和卸载入口。文件关联清单来自语言定义和工程树的文件类型，包含 IAR 工程入口，不包含压缩包或数据库文件。

### 制作与复验

在 Windows x64 开发环境安装依赖、Visual Studio C++ x86/x64 构建工具、Windows SDK 和 NSIS 3，准备含 `bin/clangd.exe`、`lib/clang/<主版本>/include`、`LICENSE.TXT` 的 LLVM 发行目录。默认读取 `target/tools/clangd` 和系统 NSIS，也可通过 `CHERT_LLVM_DIR` 和 `CHERT_NSIS` 分别指定发行目录、`makensis.exe`。运行 `npm run package:windows` 生成 `artifacts/windows` 下的安装包、便携 ZIP 和 SHA-256 清单。打包时使用开发依赖中的 Electron 离线生成图标和山景，向导运行时只用 NSIS 和 Windows 原生组件。

在未安装 Chert 的 Windows 桌面运行 `powershell.exe -NoProfile -File checks/windows-installer.ps1 -Package "<安装包路径>"`，检查两种主题下按住按钮时的画面和键盘操作。测试结束后自动取消安装。

在全选文件关联的测试安装上运行 `node checks/windows-associations.mjs "<安装目录>\main.exe"`，检查注册清单、图标尺寸和独立文件打开。这个命令不会更改 Windows 默认应用。

将两个版本安装或解压到独立测试目录，运行 `npm run test:windows-release -- "<安装目录>\main.exe" "<解压目录>\Chert\main.exe"`。测试仅写临时样例。首次启动的便携副本会在自身目录创建测试配置，已有配置则另用临时用户目录。在两个路径之前加 `--welcome` 可单测新配置下的欢迎页和随后三次复开。工程复测可为 `checks/language-performance.mjs` 设置 `CHERT_PERF_EXE`，通过 `CHERT_TEST_PYTHON` 和 `CHERT_TEST_GIT` 按需提供解释器和 Git 所在目录。

## 开发版

开发环境需要 Node.js 22.12+、npm、Rust stable 和系统 C/C++ 链接器。Windows 需要 Visual Studio C++ 构建工具。首次运行 `npm ci`，之后运行 `npm start`。Windows 也可双击“启动开发版.cmd”。可在命令行运行 `npm start -- <工程路径> <文件路径>`。源码无变化时启动器会直接打开已构建的开发版。按 F12 查询 C/C++ 定义时使用本机 clangd，可通过 CHERT_CLANGD 指定可执行文件，在开发目录 target/tools/clangd/bin 提供 clangd，或将它加入 PATH；真实工程应提供 compile_commands.json。

打开工程和 C/C++ 文件后，clangd 会自动寻找编译数据库。可在「工作台设置 → C/C++」中选择构建生成的 compile_commands.json，按工程切换或记住配置。设置页显示 clangd 实际加载的文件路径，状态栏显示当前分析结果。

使用「打开文件」打开 IAR 的 `.ewp`、`.eww`，或使用「打开工程」选择包含它们的目录。首次发现多个构建配置时，工作台会询问是否现在选择配置。可以稍后从状态栏或 C/C++ 设置选择。选定后按工程记住，也可随时在 C/C++ 设置中切换。Chert 从 IAR 编译数据库导出或所选配置的现有 BrowseInfo 构建记录生成 `.chert/compile/<配置>/compile_commands.json`，并启动 clangd 后台索引。多个 IAR 项目共享目录时各自使用独立子目录。旧版 IAR 如没有对应构建记录，请先在 IAR 中构建一次所选配置。

本轮覆盖欢迎页、文件树、文件标签、深浅外观和跟随系统、32 MiB 以内的文本编辑与安全保存（混合换行只读），以及 C/C++ 跨文件跳转。可自动读取 UTF-8、带 BOM 的 UTF-16 和 GB18030。其他编码可从「文件 → 选择编码打开」指定，状态栏支持重新打开和转换保存。Git、终端、Codex 聊天和更多语言的深入集成见[主计划](CHERT_DEVELOPMENT_PLAN.md)。

「工作台设置 → 编辑器」可分别关闭默认开启的 C/C++ 行内类型提示和参数名。提示由 clangd 提供，不写入文件。通过「工作台设置 → C/C++ → 工具链」可查看当前程序路径和版本，选择本机 clangd 和 clang-format，或恢复自动检测。手动选择优先于环境变量，对本机当前用户的所有工程生效。

C/C++ 格式化使用 clang-format。Chert 可从本机 LLVM、Visual Studio 的 LLVM 组件、PATH 或开发目录 `target/tools/clang-format/bin` 找到它。也可以用 `CHERT_CLANG_FORMAT` 指定可执行文件。

构建后可运行 `npm run test:desktop` 复验真实窗口。该检查使用独立配置与临时工程，需要 clangd 和 clang-format；设置 `CHERT_TEST_NO_CLANGD=1` 可验证缺失提示。截图和采样数据保存在 `artifacts/windows-preview`。

语言包清单由 `npm run build` 根据安装器登记和锁文件生成，位于 `dist/language-packages.json`。随版许可文本见同目录的 `language-core-licenses.txt` 和 `language-licenses.txt`，按需安装的组件另保留原包声明。准备好[主计划](CHERT_DEVELOPMENT_PLAN.md#随版验证与按需安装lg-06)列出的离线样本后，在 Windows x64 运行 `node checks/language-recovery.mjs --release` 复核安装、来源、摘要、许可和异常恢复。
