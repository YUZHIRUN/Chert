> [!IMPORTANT]
> Remove this line to confirm you've reviewed this PR before submitting.

# Chert

简体中文桌面代码编辑器。Dev 从原生版提交 `b871eb11a0` 分出，使用 Electron、Vue、CodeMirror 6 和 Rust 构建。原生版及完整功能取舍记录位于 master。

开发环境需要 Node.js 22.12+、npm、Rust stable 和系统 C/C++ 链接器。Windows 需要 Visual Studio C++ 构建工具。首次运行 `npm ci`，之后运行 `npm start`。Windows 也可双击“启动开发版.cmd”。可在命令行运行 `npm start -- <工程路径> <文件路径>`。源码无变化时启动器会直接打开已构建的开发版。按 F12 查询 C/C++ 定义时使用本机 clangd，可通过 CHERT_CLANGD 指定可执行文件，在开发目录 target/tools/clangd/bin 提供 clangd，或将它加入 PATH；真实工程应提供 compile_commands.json。

打开工程和 C/C++ 文件后，clangd 会自动寻找编译数据库。可在「工作台设置 → C/C++」中选择构建生成的 compile_commands.json，按工程切换或记住配置。设置页显示 clangd 实际加载的文件路径，状态栏显示当前分析结果。

本轮覆盖欢迎页、文件树、文件标签、深浅外观和跟随系统、32 MiB 以内的 UTF-8 文本编辑与安全保存（混合换行只读），以及 C/C++ 跨文件跳转。Git、终端、Codex 聊天和更多语言的深入集成见[主计划](CHERT_DEVELOPMENT_PLAN.md)。

构建后可运行 `npm run test:desktop` 复验真实窗口。该检查使用独立配置与临时工程，需要 clangd；设置 `CHERT_TEST_NO_CLANGD=1` 可验证缺失提示。截图和采样数据保存在 `artifacts/windows-preview`。
