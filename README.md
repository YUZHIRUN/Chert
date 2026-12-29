> [!IMPORTANT]
> Remove this line to confirm you've reviewed this PR before submitting.

# Chert

简体中文桌面代码编辑器。Dev 从原生版提交 `b871eb11a0` 分出，使用 Electron、Vue、CodeMirror 6 和 Rust 构建。原生版及完整功能取舍记录位于 master。

开发环境需要 Node.js 22.12+、npm、Rust stable 和系统 C/C++ 链接器。Windows 需要 Visual Studio C++ 构建工具。首次运行 `npm ci`，之后运行 `npm start`。Windows 也可双击“启动开发版.cmd”。可在命令行运行 `npm start -- <工程路径> <文件路径>`。源码无变化时启动器会直接打开已构建的开发版。按 F12 查询 C/C++ 定义时使用本机 clangd，可通过 CHERT_CLANGD 指定可执行文件，在开发目录 target/tools/clangd/bin 提供 clangd，或将它加入 PATH；真实工程应提供 compile_commands.json。

打开工程和 C/C++ 文件后，clangd 会自动寻找编译数据库。可在「工作台设置 → C/C++」中选择构建生成的 compile_commands.json，按工程切换或记住配置。设置页显示 clangd 实际加载的文件路径，状态栏显示当前分析结果。

使用「打开文件」打开 IAR 的 `.ewp`、`.eww`，或使用「打开工程」选择包含它们的目录。首次发现多个构建配置时，工作台会询问是否现在选择配置。可以稍后从状态栏或 C/C++ 设置选择。选定后按工程记住，也可随时在 C/C++ 设置中切换。Chert 从 IAR 编译数据库导出或所选配置的现有 BrowseInfo 构建记录生成 `.chert/compile/<配置>/compile_commands.json`，并启动 clangd 后台索引。多个 IAR 项目共享目录时各自使用独立子目录。旧版 IAR 如没有对应构建记录，请先在 IAR 中构建一次所选配置。

本轮覆盖欢迎页、文件树、文件标签、深浅外观和跟随系统、32 MiB 以内的文本编辑与安全保存（混合换行只读），以及 C/C++ 跨文件跳转。可自动读取 UTF-8、带 BOM 的 UTF-16 和 GB18030。其他编码可从「文件 → 选择编码打开」指定，状态栏支持重新打开和转换保存。Git、终端、Codex 聊天和更多语言的深入集成见[主计划](CHERT_DEVELOPMENT_PLAN.md)。

「工作台设置 → 编辑器」可分别关闭默认开启的 C/C++ 行内类型提示和参数名。提示由 clangd 提供，不写入文件。通过「工作台设置 → C/C++ → 工具链」可查看当前程序路径和版本，选择本机 clangd 和 clang-format，或恢复自动检测。手动选择优先于环境变量，对本机当前用户的所有工程生效。

C/C++ 格式化使用 clang-format。Chert 可从本机 LLVM、Visual Studio 的 LLVM 组件、PATH 或开发目录 `target/tools/clang-format/bin` 找到它。也可以用 `CHERT_CLANG_FORMAT` 指定可执行文件。

构建后可运行 `npm run test:desktop` 复验真实窗口。该检查使用独立配置与临时工程，需要 clangd 和 clang-format；设置 `CHERT_TEST_NO_CLANGD=1` 可验证缺失提示。截图和采样数据保存在 `artifacts/windows-preview`。

语言包清单由 `npm run build` 根据安装器登记和锁文件生成，位于 `dist/language-packages.json`。随版许可文本见同目录的 `language-core-licenses.txt` 和 `language-licenses.txt`，按需安装的组件另保留原包声明。准备好[主计划](CHERT_DEVELOPMENT_PLAN.md#随版验证与按需安装lg-06)列出的离线样本后，在 Windows x64 运行 `node checks/language-recovery.mjs --release` 复核安装、来源、摘要、许可和异常恢复。
