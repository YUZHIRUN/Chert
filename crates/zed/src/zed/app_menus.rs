use gpui::{App, Menu, MenuItem, OsAction};
use project::DisableAiSettings;
use release_channel::ReleaseChannel;
use settings::Settings;
use terminal_view::terminal_panel;
use zed_actions::{Quit, assistant, dev, git_panel, project_panel};

pub fn app_menus(cx: &mut App) -> Vec<Menu> {
    let mut view_items = vec![
        MenuItem::action(
            "放大",
            zed_actions::IncreaseBufferFontSize { persist: false },
        ),
        MenuItem::action(
            "缩小",
            zed_actions::DecreaseBufferFontSize { persist: false },
        ),
        MenuItem::action(
            "重置缩放",
            zed_actions::ResetBufferFontSize { persist: false },
        ),
        MenuItem::action("重置所有缩放", zed_actions::ResetAllZoom { persist: false }),
        MenuItem::separator(),
        MenuItem::action("显示或隐藏左侧面板", workspace::ToggleLeftDock),
        MenuItem::action("显示或隐藏右侧面板", workspace::ToggleRightDock),
        MenuItem::action("显示或隐藏底部面板", workspace::ToggleBottomDock),
        MenuItem::action("显示或隐藏所有面板", workspace::ToggleAllDocks),
        MenuItem::submenu(Menu {
            name: "编辑区布局".into(),
            disabled: false,
            items: vec![
                MenuItem::action("向上拆分", workspace::SplitUp::default()),
                MenuItem::action("向下拆分", workspace::SplitDown::default()),
                MenuItem::action("向左拆分", workspace::SplitLeft::default()),
                MenuItem::action("向右拆分", workspace::SplitRight::default()),
            ],
        }),
        MenuItem::separator(),
        MenuItem::action("工程文件", project_panel::ToggleFocus),
        MenuItem::action("文档大纲", outline_panel::ToggleFocus),
        MenuItem::action("终端", terminal_panel::Toggle),
    ];

    if !DisableAiSettings::get_global(cx).disable_ai {
        view_items.push(MenuItem::action("编程助手", assistant::ToggleFocus));
    }

    view_items.extend([
        MenuItem::action("Git 面板", git_panel::ToggleFocus),
        MenuItem::separator(),
        MenuItem::action("诊断", diagnostics::Deploy),
        MenuItem::separator(),
    ]);

    if ReleaseChannel::try_global(cx) == Some(ReleaseChannel::Dev) {
        view_items.push(MenuItem::action(
            "显示或隐藏 GPUI 检查器",
            dev::ToggleInspector,
        ));
        view_items.push(MenuItem::separator());
    }

    vec![
        Menu {
            name: "Chert".into(),
            disabled: false,
            items: vec![
                MenuItem::action("关于 Chert", zed_actions::About),
                MenuItem::action("检查更新", auto_update::Check),
                MenuItem::separator(),
                MenuItem::action("设置…", zed_actions::OpenSettings),
                MenuItem::separator(),
                #[cfg(target_os = "macos")]
                MenuItem::os_submenu("Services", gpui::SystemMenuType::Services),
                MenuItem::separator(),
                MenuItem::action("扩展", zed_actions::Extensions::default()),
                #[cfg(not(target_os = "windows"))]
                MenuItem::action("安装命令行工具", install_cli::InstallCliBinary),
                MenuItem::separator(),
                #[cfg(target_os = "macos")]
                MenuItem::action("隐藏 Chert", super::Hide),
                #[cfg(target_os = "macos")]
                MenuItem::action("隐藏其他窗口", super::HideOthers),
                #[cfg(target_os = "macos")]
                MenuItem::action("显示全部", super::ShowAll),
                MenuItem::separator(),
                MenuItem::action("退出 Chert", Quit),
            ],
        },
        Menu {
            name: "File".into(),
            disabled: false,
            items: vec![
                MenuItem::action("新建文件", workspace::NewFile),
                MenuItem::action("新建窗口", workspace::NewWindow),
                MenuItem::separator(),
                #[cfg(not(target_os = "macos"))]
                MenuItem::action("打开文件…", workspace::OpenFiles),
                MenuItem::action(
                    if cfg!(not(target_os = "macos")) {
                        "打开文件夹…"
                    } else {
                        "打开…"
                    },
                    workspace::Open::default(),
                ),
                MenuItem::action("最近工程…", zed_actions::OpenRecent::default()),
                MenuItem::separator(),
                MenuItem::action("添加文件夹到工程…", workspace::AddFolderToProject),
                MenuItem::separator(),
                MenuItem::action("保存", workspace::Save { save_intent: None }),
                MenuItem::action("另存为…", workspace::SaveAs),
                MenuItem::action("全部保存", workspace::SaveAll { save_intent: None }),
                MenuItem::separator(),
                MenuItem::action(
                    "关闭编辑器",
                    workspace::CloseActiveItem {
                        save_intent: None,
                        close_pinned: true,
                    },
                ),
                MenuItem::action("关闭工程", workspace::CloseProject),
                MenuItem::action("关闭窗口", workspace::CloseWindow),
            ],
        },
        Menu {
            name: "Edit".into(),
            disabled: false,
            items: vec![
                MenuItem::os_action("撤销", editor::actions::Undo, OsAction::Undo),
                MenuItem::os_action("重做", editor::actions::Redo, OsAction::Redo),
                MenuItem::separator(),
                MenuItem::os_action("剪切", editor::actions::Cut, OsAction::Cut),
                MenuItem::os_action("复制", editor::actions::Copy, OsAction::Copy),
                MenuItem::action("复制并去除首尾空白", editor::actions::CopyAndTrim),
                MenuItem::os_action("粘贴", editor::actions::Paste, OsAction::Paste),
                MenuItem::separator(),
                MenuItem::action("查找", search::buffer_search::Deploy::find()),
                MenuItem::action("工程搜索…", workspace::DeploySearch::default()),
                MenuItem::separator(),
                MenuItem::action("切换行注释", editor::actions::ToggleComments::default()),
            ],
        },
        Menu {
            name: "Selection".into(),
            disabled: false,
            items: vec![
                MenuItem::os_action("全选", editor::actions::SelectAll, OsAction::SelectAll),
                MenuItem::action("扩大选区", editor::actions::SelectLargerSyntaxNode),
                MenuItem::action("缩小选区", editor::actions::SelectSmallerSyntaxNode),
                MenuItem::action("选择下一个同级节点", editor::actions::SelectNextSyntaxNode),
                MenuItem::action(
                    "选择上一个同级节点",
                    editor::actions::SelectPreviousSyntaxNode,
                ),
                MenuItem::separator(),
                MenuItem::action(
                    "向上添加光标",
                    editor::actions::AddSelectionAbove {
                        skip_soft_wrap: true,
                    },
                ),
                MenuItem::action(
                    "向下添加光标",
                    editor::actions::AddSelectionBelow {
                        skip_soft_wrap: true,
                    },
                ),
                MenuItem::action(
                    "选择下一个匹配项",
                    editor::actions::SelectNext {
                        replace_newest: false,
                    },
                ),
                MenuItem::action(
                    "选择上一个匹配项",
                    editor::actions::SelectPrevious {
                        replace_newest: false,
                    },
                ),
                MenuItem::action("选择全部匹配项", editor::actions::SelectAllMatches),
                MenuItem::separator(),
                MenuItem::action("上移行", editor::actions::MoveLineUp),
                MenuItem::action("下移行", editor::actions::MoveLineDown),
                MenuItem::action("复制选中内容", editor::actions::DuplicateLineDown),
            ],
        },
        Menu {
            name: "View".into(),
            disabled: false,
            items: view_items,
        },
        Menu {
            name: "Go".into(),
            disabled: false,
            items: vec![
                MenuItem::action("后退", workspace::GoBack),
                MenuItem::action("前进", workspace::GoForward),
                MenuItem::separator(),
                MenuItem::action("命令面板…", zed_actions::command_palette::Toggle),
                MenuItem::separator(),
                MenuItem::action("跳转到文件…", workspace::ToggleFileFinder::default()),
                // MenuItem::action("查找工程符号", project_symbols::Toggle),
                MenuItem::action("查找当前文件符号…", zed_actions::outline::ToggleOutline),
                MenuItem::action("跳转到行或列…", editor::actions::ToggleGoToLine),
                MenuItem::separator(),
                MenuItem::action("跳转到定义", editor::actions::GoToDefinition::default()),
                MenuItem::action("跳转到声明", editor::actions::GoToDeclaration::default()),
                MenuItem::action(
                    "跳转到类型定义",
                    editor::actions::GoToTypeDefinition::default(),
                ),
                MenuItem::action(
                    "查找所有引用",
                    editor::actions::FindAllReferences::default(),
                ),
                MenuItem::action("查看调用方", call_hierarchy::ShowIncomingCalls),
                MenuItem::action("查看被调用函数", call_hierarchy::ShowOutgoingCalls),
                MenuItem::separator(),
                MenuItem::action("下一个问题", editor::actions::GoToDiagnostic::default()),
                MenuItem::action(
                    "上一个问题",
                    editor::actions::GoToPreviousDiagnostic::default(),
                ),
            ],
        },
        Menu {
            name: "Window".into(),
            disabled: false,
            items: vec![
                MenuItem::action("最小化", super::Minimize),
                MenuItem::action("缩放窗口", super::Zoom),
                MenuItem::separator(),
            ],
        },
        Menu {
            name: "Help".into(),
            disabled: false,
            items: vec![
                MenuItem::action("查看使用统计", zed_actions::OpenTelemetryLog),
                MenuItem::action("查看依赖许可", zed_actions::OpenLicenses),
                MenuItem::action("打开欢迎页", onboarding::ShowWelcome),
                MenuItem::separator(),
                MenuItem::action("报告问题…", super::OpenBrowser {
                    url: "https://github.com/YUZHIRUN/Chert/issues".into(),
                }),
                MenuItem::action("Chert 项目主页", super::OpenBrowser {
                    url: "https://github.com/YUZHIRUN/Chert".into(),
                }),
            ],
        },
    ]
}
