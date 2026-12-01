use std::rc::Rc;

use gpui::{App, ElementId, IntoElement, RenderOnce, SharedString};
use heck::ToTitleCase as _;
use ui::{
    ButtonSize, ContextMenu, Disableable as _, DropdownMenu, DropdownStyle, FluentBuilder as _,
    IconPosition, px,
};

#[derive(IntoElement)]
pub struct EnumVariantDropdown {
    id: ElementId,
    selected_index: usize,
    labels: &'static [&'static str],
    should_do_title_case: bool,
    tab_index: Option<isize>,
    disabled: bool,
    aria_label: Option<SharedString>,
    aria_description: Option<SharedString>,
    on_change: Rc<dyn Fn(usize, &mut ui::Window, &mut App) + 'static>,
}

impl EnumVariantDropdown {
    pub fn new<T>(
        id: impl Into<ElementId>,
        current_value: T,
        variants: &'static [T],
        labels: &'static [&'static str],
        on_change: impl Fn(T, &mut ui::Window, &mut App) + 'static,
    ) -> Self
    where
        T: strum::VariantArray + strum::VariantNames + Copy + PartialEq + Send + Sync + 'static,
    {
        let selected_index = variants
            .iter()
            .position(|v| *v == current_value)
            .unwrap_or(0);
        Self::new_indexed(id, selected_index, labels, move |index, window, cx| {
            on_change(variants[index], window, cx)
        })
    }

    pub fn new_indexed(
        id: impl Into<ElementId>,
        selected_index: usize,
        labels: &'static [&'static str],
        on_change: impl Fn(usize, &mut ui::Window, &mut App) + 'static,
    ) -> Self {
        Self {
            id: id.into(),
            selected_index,
            labels,
            should_do_title_case: true,
            tab_index: None,
            disabled: false,
            aria_label: None,
            aria_description: None,
            on_change: Rc::new(on_change),
        }
    }

    pub fn title_case(mut self, title_case: bool) -> Self {
        self.should_do_title_case = title_case;
        self
    }

    pub fn tab_index(mut self, tab_index: isize) -> Self {
        self.tab_index = Some(tab_index);
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    /// Sets the label announced by assistive technology.
    /// Defaults to the currently selected value's label.
    pub fn aria_label(mut self, label: impl Into<SharedString>) -> Self {
        self.aria_label = Some(label.into());
        self
    }

    /// Sets the supplementary description announced by assistive technology
    /// after the combobox's name, role, and value (e.g. a setting subtitle).
    pub fn aria_description(mut self, description: impl Into<SharedString>) -> Self {
        self.aria_description = Some(description.into());
        self
    }
}

fn option_label(value: &str, title_case: bool) -> String {
    if !title_case {
        return value.to_owned();
    }
    let title = value.to_title_case();
    match title.as_str() {
        "Platform Default" => "跟随平台默认值",
        "Launchpad" => "欢迎页",
        "New Window" => "新窗口",
        "Current Window" => "当前窗口",
        "Last Session" => "上次会话",
        "Last Workspace" => "上次工作区",
        "Empty" => "空白",
        "Close Window" => "关闭窗口",
        "Quit App" => "退出应用",
        "Always" => "始终",
        "Never" => "从不",
        "Auto" => "自动",
        "System" => "跟随系统",
        "Static" => "固定使用",
        "Dynamic" => "随外观切换",
        "Light" => "浅色",
        "Dark" => "深色",
        "Standard" => "标准",
        "Comfortable" => "舒适",
        "Compact" => "紧凑",
        "Custom" => "自定义",
        "Default" => "默认",
        "None" => "无",
        "Disabled" => "关闭",
        "Enabled" => "开启",
        "After Delay" => "延迟保存",
        "On Focus Change" => "焦点切换时",
        "On Window Change" => "窗口切换时",
        "Left" => "左侧",
        "Right" => "右侧",
        "Top" => "顶部",
        "Bottom" => "底部",
        "Block" => "方块",
        "Bar" => "竖线",
        "Underline" => "下划线",
        "Arrow" => "箭头",
        "Icon" => "图标",
        "Both" => "箭头和图标",
        "Normal" => "普通",
        "Bold" => "粗体",
        "Split" => "并排",
        "Unified" => "合并",
        "Hover" => "悬停时",
        "Hidden" => "隐藏",
        "Relative" => "相对",
        "Absolute" => "绝对",
        "Name" => "名称",
        "Path" => "路径",
        "Ascending" => "升序",
        "Descending" => "降序",
        "On" => "开启",
        "Off" => "关闭",
        "Active Editor" => "当前编辑器",
        "All" => "全部",
        "All Editors" => "所有编辑器",
        "All Screens" => "所有显示器",
        "Always Collapsed" => "始终折叠",
        "Always Expanded" => "始终展开",
        "Anywhere" => "任意位置",
        "Background" => "背景",
        "Binary" => "二进制",
        "Border" => "边框",
        "Boundary" => "边界",
        "Bounded" => "有界",
        "Center" => "居中",
        "Chevron" => "展开箭头",
        "Client" => "客户端",
        "Cmd Or Ctrl" => "Command 或 Ctrl",
        "Collapsed" => "已折叠",
        "Combined" => "组合",
        "Contained" => "置于中间区域",
        "Cursor" => "光标",
        "Decimal" => "十进制",
        "Default Branch" => "默认分支",
        "Detect" => "自动检测",
        "Directories First" => "目录优先",
        "Down" => "向下",
        "Eager" => "即时显示",
        "Editor Width" => "编辑区宽度",
        "Empty Tab" => "空白标签",
        "Enforce Crlf" => "强制 CRLF",
        "Enforce Lf" => "强制 LF",
        "Error" => "错误",
        "Errors" => "错误",
        "Existing Window" => "已有窗口",
        "Expanded" => "已展开",
        "Extension" => "扩展名",
        "Extra One" => "多缩进一级",
        "Extra Two" => "多缩进两级",
        "Fallback" => "备用",
        "File Diff" => "文件差异",
        "File Name First" => "文件名优先",
        "File Path First" => "路径优先",
        "Files First" => "文件优先",
        "Find All References" => "查找所有引用",
        "Fixed" => "固定",
        "Full" => "完整",
        "Grayscale" => "灰度",
        "Gutter" => "行号区",
        "Head" => "HEAD",
        "Hide" => "隐藏",
        "Hide In Full Screen" => "全屏时隐藏",
        "Hint" => "提示",
        "History" => "历史",
        "Hollow" => "空心",
        "In Comments" => "注释内",
        "In Selections" => "选区内",
        "Indent Aware" => "依据缩进",
        "Indexed" => "按索引",
        "Infer" => "自动推断",
        "Info" => "信息",
        "Information" => "信息",
        "Inherit" => "继承",
        "Inlay" => "嵌入",
        "Inline" => "行内",
        "Insert" => "插入",
        "Instruction" => "指令",
        "Keep Window Open" => "保持窗口打开",
        "Label Color" => "标签颜色",
        "Left Aligned" => "左对齐",
        "Left Neighbour" => "左侧相邻标签",
        "Left Only" => "仅左侧",
        "Left Open" => "左开",
        "Line" => "整行",
        "Lower" => "小写",
        "Menu" => "菜单",
        "Minimum" => "最小",
        "Mixed" => "混合",
        "Modifications" => "仅改动行",
        "Modifications If Available" => "优先改动行",
        "Multi Buffer" => "多文件视图",
        "Native" => "系统原生",
        "Neighbour" => "相邻标签",
        "No" => "否",
        "Non Utf8" => "非 UTF-8",
        "On Typing" => "输入时",
        "On Typing And Action" => "输入或执行操作时",
        "On Yank" => "复制时",
        "One Page" => "一页",
        "Open" => "打开",
        "Picker" => "选择器",
        "Prefer Crlf" => "优先 CRLF",
        "Prefer Lf" => "优先 LF",
        "Prefer Line" => "优先按行",
        "Preserve" => "保留",
        "Preserve Indent" => "保留缩进",
        "Preview" => "预览",
        "Primary Screen" => "主显示器",
        "Project Diff" => "工程差异",
        "Readme" => "工程说明（README）",
        "Replace" => "替换",
        "Replace Subsequence" => "替换子序列",
        "Replace Suffix" => "替换后缀",
        "Right Aligned" => "右对齐",
        "Right Open" => "右开",
        "Same" => "相同",
        "Select" => "选择",
        "Selection" => "选区",
        "Server" => "服务端",
        "Simple" => "简单",
        "Smart" => "智能",
        "Staged Hollow" => "已暂存时空心",
        "Staging" => "暂存",
        "Statement" => "语句",
        "Status" => "状态",
        "Status Bar" => "状态栏",
        "Subpixel" => "次像素",
        "Subtle" => "按键时显示",
        "Sweep" => "扫过",
        "Symbol" => "符号",
        "Syntax Aware" => "依据语法",
        "Terminal Controlled" => "由终端控制",
        "Tracked Files" => "已跟踪文件",
        "Trailing" => "行尾",
        "Unstaged Hollow" => "未暂存时空心",
        "Up" => "向上",
        "Upper" => "大写",
        "Vertical Scroll Margin" => "垂直滚动边距",
        "View File" => "查看文件",
        "Warning" => "警告",
        "When Hidden" => "隐藏时",
        "Wrapped" => "按折行计算",
        "Yes" => "是",
        "Zed" => "默认键位",
        "Shell" => "系统命令解释器",
        "Program" => "指定程序",
        "With Arguments" => "指定程序和参数",
        "Current Project Directory" => "当前工程目录",
        "First Project Directory" => "首个工程目录",
        "Current File Directory" => "当前文件目录",
        "Always Home" => "始终使用用户主目录",
        "Home" => "用户主目录",
        "Directory" => "指定目录",
        "None Specified" => "未指定",
        "On Edit" => "编辑时",
        _ => return title,
    }.to_owned()
}

impl RenderOnce for EnumVariantDropdown {
    fn render(self, window: &mut ui::Window, cx: &mut ui::App) -> impl gpui::IntoElement {
        let current_value_label = self.labels[self.selected_index];

        let context_menu = window.use_keyed_state(current_value_label, cx, |window, cx| {
            ContextMenu::new(window, cx, move |mut menu, _, _| {
                for (index, &label) in self.labels.iter().enumerate() {
                    let on_change = self.on_change.clone();
                    menu = menu.toggleable_entry(
                        option_label(label, self.should_do_title_case),
                        index == self.selected_index,
                        IconPosition::End,
                        None,
                        move |window, cx| {
                            on_change(index, window, cx);
                        },
                    );
                }
                menu.form_options().fixed_width(px(200.).into())
            })
        });

        DropdownMenu::new(
            self.id,
            option_label(current_value_label, self.should_do_title_case),
            context_menu,
        )
        .when_some(self.aria_label, |this, label| this.aria_label(label))
        .when_some(self.aria_description, |this, description| {
            this.aria_description(description)
        })
        .disabled(self.disabled)
        .when_some(self.tab_index, |elem, tab_index| elem.tab_index(tab_index))
        .trigger_size(ButtonSize::Large)
        .trigger_height(px(40.))
        .trigger_icon(ui::IconName::ChevronDown)
        .style(DropdownStyle::Outlined)
        .attach(gpui::Anchor::BottomRight)
        .offset(gpui::Point {
            x: px(0.0),
            y: px(2.0),
        })
        .into_any_element()
    }
}
