#define UNICODE
#define _UNICODE
#define NOMINMAX
#include <windows.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <gdiplus.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <wrl/client.h>
#include <algorithm>
#include <memory>
#include <string>
#include <vector>

using namespace Gdiplus;
using Microsoft::WRL::ComPtr;
using std::wstring;

namespace {
// NSIS Unicode plugins receive a linked stack of GlobalAlloc strings, with a host-specific string limit.
struct Argument { Argument* next; wchar_t value[1]; };
struct Arguments {
    int capacity;
    Argument** top;
    wstring read() {
        auto entry = *top;
        if (!entry) return {};
        wstring result(entry->value);
        *top = entry->next;
        GlobalFree(entry);
        return result;
    }
    void push(const wchar_t* text) {
        auto entry = static_cast<Argument*>(GlobalAlloc(GPTR, sizeof(Argument) + capacity * sizeof(wchar_t)));
        if (!entry) return;
        lstrcpynW(entry->value, text, capacity);
        entry->next = *top;
        *top = entry;
    }
};

enum Control { Theme = 10, Close, Location, More, Back, Submit, Associations, Defaults, Launch,
    Desktop = 20, Menu, PathOption, Source, Configuration, Documents, Images, Firmware, DeleteProfile };
enum class Page { Home, Options, Types, Working, Done, Error };
constexpr UINT updateProgress = WM_APP + 1, writingFile = WM_APP + 2, finish = WM_APP + 3;
constexpr int width = 620, height = 348;
constexpr wchar_t windowClass[] = L"Chert.Mountain.Setup";

struct Setup {
    HANDLE ready = nullptr, thread = nullptr;
    HWND window = nullptr;
    std::unique_ptr<Image> day, night;
    wstring folder, version, assets, currentFile, error;
    int flags = 1 | 2 | 4 | 248, percent = 0;
    LONGLONG written = 0, bytes = 0;
    bool uninstall = false, accepted = false, launch = true, dark = false, followSystem = true;
    Page page = Page::Home;
    float scale = 1;
    int pixels(int amount) const { return int(amount * scale + 0.5f); }
    Color color(unsigned light, unsigned dim) const { return Color(0xff000000 | (dark ? dim : light)); }
    Color background() const { return color(0xf4f3ef, 0x101720); }
    Color heading() const { return color(0x0f172a, 0xedf4fa); }
    Color body() const { return color(0x334155, 0xc8d4e0); }
    Color muted() const { return color(0x56616e, 0xa0afbf); }
    Color accent() const { return color(0x0062ad, 0x55c1f3); }
};
Setup view;

void text(Graphics& graphics, const wstring& value, RectF rect, float size, Color ink,
          bool bold = false, StringAlignment alignment = StringAlignmentNear, bool path = false) {
    Font font(L"Microsoft YaHei UI", size, bold ? FontStyleBold : FontStyleRegular, UnitPixel);
    StringFormat format;
    format.SetFormatFlags(StringFormatFlagsNoWrap);
    format.SetAlignment(alignment);
    format.SetLineAlignment(StringAlignmentCenter);
    format.SetTrimming(path ? StringTrimmingEllipsisPath : StringTrimmingEllipsisCharacter);
    SolidBrush brush(ink);
    graphics.DrawString(value.c_str(), -1, &font, rect, &format, &brush);
}

void rounded(Graphics& graphics, RectF rect, float radius, Color fill, Color edge = Color(0,0,0,0),
             Color end = Color(0,0,0,0)) {
    GraphicsPath outline;
    const float diameter = radius * 2;
    outline.AddArc(rect.X, rect.Y, diameter, diameter, 180, 90);
    outline.AddArc(rect.GetRight() - diameter, rect.Y, diameter, diameter, 270, 90);
    outline.AddArc(rect.GetRight() - diameter, rect.GetBottom() - diameter, diameter, diameter, 0, 90);
    outline.AddArc(rect.X, rect.GetBottom() - diameter, diameter, diameter, 90, 90);
    outline.CloseFigure();
    if (end.GetA()) {
        LinearGradientBrush gradient(rect, fill, end, LinearGradientModeVertical);
        graphics.FillPath(&gradient, &outline);
    } else {
        SolidBrush brush(fill);
        graphics.FillPath(&brush, &outline);
    }
    if (edge.GetA()) {
        Pen line(edge, 1);
        graphics.DrawPath(&line, &outline);
    }
}

void paintPage(Graphics& graphics) {
    graphics.SetSmoothingMode(SmoothingModeAntiAlias);
    graphics.SetTextRenderingHint(TextRenderingHintClearTypeGridFit);
    graphics.Clear(view.background());
    graphics.SetInterpolationMode(InterpolationModeHighQualityBicubic);
    ImageAttributes edges;
    edges.SetWrapMode(WrapModeTileFlipXY);
    auto image = view.dark ? view.night.get() : view.day.get();
    graphics.DrawImage(image, Rect(0, 0, 205, height), 0, 0, image->GetWidth(), image->GetHeight(), UnitPixel, &edges);
    const auto heading = view.heading(), muted = view.muted();
    switch (view.page) {
    case Page::Home:
        text(graphics, view.uninstall ? L"卸载 Chert" : L"安装 Chert", {233, 49, 352, 40}, 25, heading, true);
        text(graphics, view.version, {235, 91, 352, 22}, 13, muted);
        text(graphics, view.uninstall ? L"安装目录" : L"安装位置", {235, 136, 352, 24}, 13, heading, true);
        if (view.uninstall) {
            text(graphics, view.folder, {235, 164, 352, 35}, 13, view.body(), false, StringAlignmentNear, true);
            text(graphics, L"包含设置、会话、助手记录和缓存。工程文件会保留。", {235, 235, 356, 23}, 12, muted);
        }
        break;
    case Page::Options:
    case Page::Types:
        text(graphics, view.page == Page::Types ? L"文件关联" : L"安装选项", {266, 38, 260, 34}, 21, heading, true);
        if (view.page == Page::Types)
            text(graphics, L"添加到「打开方式」，保留现有默认应用。", {235, 72, 355, 23}, 12.5f, muted);
        else text(graphics, L"安装位置", {235, 88, 352, 21}, 13, heading, true);
        break;
    case Page::Working: {
        const wstring title = view.uninstall ? L"正在卸载 Chert" : L"正在安装 Chert";
        text(graphics, title, {234, 96, 352, 42}, 24, heading, true);
        text(graphics, view.uninstall ? L"移除程序文件" : view.percent >= 98 ? L"配置系统集成" : L"写入程序文件",
            {235, 172, 270, 26}, 13, muted);
        text(graphics, std::to_wstring(view.percent) + L"%", {512, 172, 76, 26}, 13, muted, false, StringAlignmentFar);
        rounded(graphics, {237, 208, 351, 6}, 3, view.color(0xdadbd9, 0x293645));
        if (view.percent) rounded(graphics, {237, 208, std::max(6.f, 3.51f * view.percent), 6}, 3, view.accent());
        break;
    }
    case Page::Done:
    case Page::Error: {
        const bool failed = view.page == Page::Error;
        const wchar_t* title = failed ? L"操作未完成" : view.uninstall ? L"卸载完成" : L"安装完成";
        text(graphics, title, {234, 77, 354, 42}, 25, heading, true);
        const auto result = view.flags & 256 ? L"已删除个人数据，工程文件已保留" : L"已保留用户配置和工程文件";
        text(graphics, failed ? view.error : view.uninstall ? result : view.folder,
            {235, 127, 356, 28}, 13, muted, false, StringAlignmentNear, !failed && !view.uninstall);
        break;
    }
    }
}

bool isCheckbox(int id) {
    return id == Launch || (id >= Desktop && id <= DeleteProfile);
}

bool isChecked(int id) {
    if (id == Launch) return view.launch;
    return id >= Desktop && id <= DeleteProfile && (view.flags & (1 << (id - Desktop))) != 0;
}

void paintButton(HWND button, HDC dc) {
    const int id = GetDlgCtrlID(button);
    RECT client;
    GetClientRect(button, &client);
    const float w = client.right / view.scale, h = client.bottom / view.scale;
    const bool hover = GetPropW(button, L"ChertHover") != nullptr;
    const bool pressed = (SendMessageW(button, BM_GETSTATE, 0, 0) & BST_PUSHED) != 0;
    Graphics graphics(dc);
    graphics.ScaleTransform(view.scale, view.scale);
    graphics.SetSmoothingMode(SmoothingModeAntiAlias);
    graphics.SetTextRenderingHint(TextRenderingHintClearTypeGridFit);
    graphics.Clear(view.background());
    wchar_t label[512]{};
    GetWindowTextW(button, label, ARRAYSIZE(label));
    const auto accent = view.accent(), ink = view.body(), muted = view.muted();
    const auto hoverColor = pressed ? view.color(0xdcdcd8, 0x2a3947) : view.color(0xe6e6e2, 0x202d39);
    Pen pen(hover ? ink : muted, 1.3f);
    pen.SetLineCap(LineCapRound, LineCapRound, DashCapRound);
    pen.SetLineJoin(LineJoinRound);
    const float center = h / 2;
    if (id == Submit) {
        auto first = view.color(0x0062ad, 0x0a7cae), last = view.color(0x005da5, 0x06638f);
        if (hover) first = last = view.color(0x00548f, 0x0d88b9);
        if (pressed) first = last = view.color(0x004979, 0x045b81);
        rounded(graphics, {0.5f, 0.5f, w-1, h-1}, 7, first, Color(0,0,0,0), last);
        const bool arrow = !view.uninstall && (view.page == Page::Home || view.page == Page::Options);
        text(graphics, label, {0, 0, w - (arrow ? 22.f : 0.f), h}, 14, Color(255,255,255), true, StringAlignmentCenter);
        if (arrow) {
            pen.SetColor(Color(255,255,255));
            graphics.DrawLine(&pen, w/2+28, center, w/2+39, center);
            graphics.DrawLine(&pen, w/2+34, center-5, w/2+39, center);
            graphics.DrawLine(&pen, w/2+34, center+5, w/2+39, center);
        }
    } else if (id == Location) {
        rounded(graphics, {0.5f, 0.5f, w-1, h-1}, 8, view.color(0xfcfbf8, 0x0c131d),
            hover || pressed ? accent : view.color(0xd4d5d4, 0x374656));
        text(graphics, view.folder, {11, 0, w-48, h}, 12.5f, ink, false, StringAlignmentNear, true);
        const float x = w-28;
        PointF folder[] = {{x,center+5},{x,center-5},{x+5,center-5},{x+7,center-3},{x+12,center-3},
            {x+12,center-1},{x+2,center-1},{x,center+5},{x+12,center+5},{x+14,center-1},{x+11,center-1}};
        graphics.DrawLines(&pen, folder, ARRAYSIZE(folder));
    } else if (isCheckbox(id)) {
        const bool checked = isChecked(id);
        const auto fill = checked ? accent : view.color(0xfcfbf8, 0x0c131d);
        rounded(graphics, {1,center-7.5f,15,15}, 3.5f, pressed ? hoverColor : fill,
            checked || hover || pressed ? accent : view.color(0x87929f, 0x76899d));
        if (checked) {
            pen.SetWidth(1.65f);
            pen.SetColor(pressed ? accent : view.color(0xffffff, 0x0c2537));
            graphics.DrawLine(&pen, 4.3f, center, 7.1f, center+3);
            graphics.DrawLine(&pen, 7.1f, center+3, 12.8f, center-3);
        }
        text(graphics, label, {23, 0, w-23, h}, 13, ink);
        if (id >= Source && id <= Firmware) {
            static const wchar_t* examples[] = { L".c   .h   .cpp   .py   .js   …", L".json   .arxml   .ewp   …",
                L".md   .csv   .pdf   …", L".png   .jpg   .svg   …", L".bin   .hex   .s19   …" };
            text(graphics, examples[id-Source], {143, 0, w-144, h}, 12, muted, false, StringAlignmentFar);
        }
    } else if (id == More || id == Associations || id == Defaults) {
        if (hover || pressed) {
            const float linkWidth = 13.f * GetWindowTextLengthW(button) + 24.f;
            rounded(graphics, {w - linkWidth - 1, center - 12, linkWidth, 24}, 5, hoverColor);
        }
        text(graphics, label, {0,0,w-16,h}, 13, accent, false, StringAlignmentFar);
        pen.SetColor(accent);
        graphics.DrawLine(&pen, w-10, center-4, w-6, center);
        graphics.DrawLine(&pen, w-6, center, w-10, center+4);
    } else {
        const float x = w/2;
        if (hover || pressed) rounded(graphics, {x-12,center-12,24,24}, 5, hoverColor);
        if (id == Close) {
            graphics.DrawLine(&pen,x-4.5f,center-4.5f,x+4.5f,center+4.5f);
            graphics.DrawLine(&pen,x+4.5f,center-4.5f,x-4.5f,center+4.5f);
        } else if (id == Back) {
            graphics.DrawLine(&pen,x-6,center,x+6,center);
            graphics.DrawLine(&pen,x-6,center,x-1,center-5);
            graphics.DrawLine(&pen,x-6,center,x-1,center+5);
        } else if (view.dark) {
            graphics.DrawEllipse(&pen, x-3.7f, center-3.7f, 7.4f, 7.4f);
            for (int i = 0; i < 8; ++i) {
                const auto rotation = graphics.Save();
                graphics.TranslateTransform(x, center);
                graphics.RotateTransform(45.f * i);
                graphics.DrawLine(&pen, 0.f, 6.f, 0.f, 7.3f);
                graphics.Restore(rotation);
            }
        } else {
            constexpr float radius = 6.5f;
            GraphicsPath moon;
            moon.AddArc(x-radius, center-radius, 2*radius, 2*radius, 0.f, 270.f);
            moon.AddBezier(x, center-radius, x-1.6f, center-2.f, x+2.f, center+1.6f, x+radius, center);
            moon.CloseFigure();
            graphics.DrawPath(&pen, &moon);
        }
    }
    if (GetFocus() == button && !(SendMessageW(button, WM_QUERYUISTATE, 0, 0) & UISF_HIDEFOCUS)) {
        pen.SetColor(id == Submit ? Color(255,255,255) : accent);
        pen.SetDashStyle(DashStyleDot);
        graphics.DrawRectangle(&pen, 2.f, 2.f, w-4, h-4);
    }
}

LRESULT CALLBACK buttonProcedure(HWND button, UINT message, WPARAM wparam, LPARAM lparam, UINT_PTR, DWORD_PTR) {
    switch (message) {
    case WM_MOUSEMOVE:
        if (!GetPropW(button, L"ChertHover")) {
            TRACKMOUSEEVENT tracking{sizeof(TRACKMOUSEEVENT), TME_LEAVE, button, 0};
            TrackMouseEvent(&tracking);
            SetPropW(button, L"ChertHover", button);
            InvalidateRect(button, nullptr, FALSE);
        }
        break;
    case WM_NCDESTROY:
        RemovePropW(button, L"ChertHover");
        RemoveWindowSubclass(button, buttonProcedure, 1);
        break;
    case WM_MOUSELEAVE:
        RemovePropW(button, L"ChertHover");
        InvalidateRect(button, nullptr, FALSE);
        break;
    case WM_SETCURSOR:
        SetCursor(LoadCursorW(nullptr, IDC_HAND));
        return TRUE;
    case WM_ERASEBKGND:
        return TRUE;
    case WM_PRINTCLIENT:
        paintButton(button, reinterpret_cast<HDC>(wparam));
        return 0;
    case BM_GETCHECK:
        return isChecked(GetDlgCtrlID(button)) ? BST_CHECKED : BST_UNCHECKED;
    }
    return DefSubclassProc(button, message, wparam, lparam);
}

void button(int id, const wchar_t* title, int x, int y, int w, int h) {
    // BUTTON also paints during focus and press messages, outside WM_PAINT.
    HWND child = CreateWindowExW(0, L"BUTTON", title, WS_CHILD | WS_VISIBLE | WS_TABSTOP |
        BS_OWNERDRAW, view.pixels(x), view.pixels(y),
        view.pixels(w), view.pixels(h), view.window, reinterpret_cast<HMENU>(INT_PTR(id)), nullptr, nullptr);
    SetWindowSubclass(child, buttonProcedure, 1, 0);
}

void layout(Page page) {
    view.page = page;
    while (auto child = GetWindow(view.window, GW_CHILD)) DestroyWindow(child);
    if (page == Page::Home && view.uninstall) {
        button(DeleteProfile, L"同时删除个人配置和本地数据", 237, 201, 351, 33);
    } else if (page == Page::Home) {
        button(Location, view.folder.c_str(), 237, 166, 351, 38);
        button(Desktop, L"创建桌面快捷方式", 237, 215, 194, 32);
        button(More, L"更多选项", 499, 215, 91, 32);
    } else if (page == Page::Options) {
        button(Back, L"返回", 229, 38, 32, 34);
        button(Location, view.folder.c_str(), 237, 115, 351, 37);
        button(Desktop, L"创建桌面快捷方式", 237, 164, 182, 34);
        button(Menu, L"添加到右键菜单", 429, 164, 163, 34);
        button(PathOption, L"添加到用户 PATH", 237, 205, 182, 34);
        button(Associations, L"文件关联", 490, 205, 100, 34);
    } else if (page == Page::Types) {
        button(Back, L"返回安装选项", 229, 38, 32, 34);
        button(Source, L"源码与脚本", 237, 102, 351, 31);
        button(Configuration, L"配置与工程", 237, 133, 351, 31);
        button(Documents, L"文档与表格", 237, 164, 351, 31);
        button(Images, L"图片", 237, 195, 351, 31);
        button(Firmware, L"固件", 237, 226, 351, 31);
    } else if (page == Page::Done && !view.uninstall) {
        button(Launch, L"启动 Chert", 237, 201, 145, 33);
        if (view.flags & 248) button(Defaults, L"选择默认应用", 450, 201, 140, 33);
    }
    if (page != Page::Working) {
        const auto action = page == Page::Error ? L"关闭" : page == Page::Done ? L"完成" :
            page == Page::Types ? L"返回安装选项" : view.uninstall ? L"确认卸载" : L"立即安装";
        button(Submit, action, 237, 271, 351, 41);
        button(Close, L"关闭", 580, 3, 36, 30);
    }
    button(Theme, view.dark ? L"切换到浅色" : L"切换到深色", 544, 3, 36, 30);
    SendMessageW(view.window, WM_CHANGEUISTATE, MAKEWPARAM(UIS_SET, UISF_HIDEFOCUS), 0);
    SetFocus(GetDlgItem(view.window, page == Page::Working ? Theme : Submit));
    RedrawWindow(view.window, nullptr, nullptr, RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW);
}

void theme(bool system) {
    DWORD light = 1, size = sizeof(light);
    if (system) RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        L"AppsUseLightTheme", RRF_RT_REG_DWORD, nullptr, &light, &size);
    view.dark = system ? !light : !view.dark;
    view.followSystem = system;
    if (view.window) {
        SetDlgItemTextW(view.window, Theme, view.dark ? L"切换到浅色" : L"切换到深色");
        RedrawWindow(view.window, nullptr, nullptr, RDW_INVALIDATE | RDW_ALLCHILDREN);
    }
}

void chooseFolder() {
    ComPtr<IFileOpenDialog> dialog;
    if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dialog)))) {
        MessageBoxW(view.window, L"无法打开系统目录选择器。", L"Chert", MB_ICONWARNING);
        return;
    }
    dialog->SetOptions(FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_DONTADDTORECENT);
    dialog->SetTitle(L"选择安装位置");
    ComPtr<IShellItem> initial, selected;
    const wstring parent = view.folder.substr(0, view.folder.find_last_of(L'\\')+1);
    if (SUCCEEDED(SHCreateItemFromParsingName(parent.c_str(), nullptr, IID_PPV_ARGS(&initial))))
        dialog->SetFolder(initial.Get());
    if (FAILED(dialog->Show(view.window)) || FAILED(dialog->GetResult(&selected))) return;
    PWSTR raw = nullptr;
    if (FAILED(selected->GetDisplayName(SIGDN_FILESYSPATH, &raw))) return;
    wstring directory(raw);
    CoTaskMemFree(raw);
    if (_wcsicmp(PathFindFileNameW(directory.c_str()), L"Chert") != 0) {
        if (directory.back() != L'\\') directory += L'\\';
        directory += L"Chert";
    }
    view.folder = directory;
    SetDlgItemTextW(view.window, Location, view.folder.c_str());
    InvalidateRect(GetDlgItem(view.window, Location), nullptr, FALSE);
}

void action(int id) {
    if (id == Theme) theme(false);
    else if (view.page == Page::Working) return;
    else if (id == Close) {
        view.launch = false;
        DestroyWindow(view.window);
    } else if (id == Back) layout(view.page == Page::Types ? Page::Options : Page::Home);
    else if (id == Location) chooseFolder();
    else if (id == More) layout(Page::Options);
    else if (id == Associations) layout(Page::Types);
    else if (isCheckbox(id)) {
        if (id == Launch) view.launch = !view.launch;
        else view.flags ^= 1 << (id-Desktop);
        const auto control = GetDlgItem(view.window, id);
        InvalidateRect(control, nullptr, FALSE);
        NotifyWinEvent(EVENT_OBJECT_STATECHANGE, control, OBJID_CLIENT, CHILDID_SELF);
    } else if (id == Defaults) {
        if (INT_PTR(ShellExecuteW(view.window, L"open", L"ms-settings:defaultapps?registeredAppUser=Chert",
                                  nullptr, nullptr, SW_SHOWNORMAL)) <= 32)
            MessageBoxW(view.window, L"请在 Windows 设置的「默认应用」中搜索 Chert。", L"Chert", MB_OK);
    } else if (id == Submit) {
        if (view.page == Page::Done || view.page == Page::Error) DestroyWindow(view.window);
        else if (view.page == Page::Types) layout(Page::Options);
        else {
            if (!view.uninstall && (view.folder.empty() || view.folder.size() > 160 ||
                ((view.flags & 4) && view.folder.find(L';') != wstring::npos) ||
                (PathFileExistsW(view.folder.c_str()) && !PathIsDirectoryEmptyW(view.folder.c_str())))) {
                MessageBoxW(view.window, L"请改用较短、无分号的空目录。现有文件将保留。", L"安装位置不可用", MB_ICONWARNING);
                return;
            }
            layout(Page::Working);
            view.accepted = true;
            SetEvent(view.ready);
        }
    }
}

void resize(UINT dpi, int x, int y) {
    view.scale = dpi / 96.f;
    const int w = view.pixels(width), h = view.pixels(height);
    SetWindowPos(view.window, nullptr, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
    const int radius = view.pixels(26);
    SetWindowRgn(view.window, CreateRoundRectRgn(0, 0, w+1, h+1, radius, radius), TRUE);
}

void progress(int value) {
    if (value <= view.percent) return;
    view.percent = value;
    RECT area{view.pixels(231),view.pixels(160),view.pixels(595),view.pixels(223)};
    InvalidateRect(view.window, &area, FALSE);
}

LRESULT CALLBACK windowProcedure(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
    switch (message) {
    case WM_ERASEBKGND:
        return TRUE;
    case WM_DRAWITEM: {
        auto item = reinterpret_cast<const DRAWITEMSTRUCT*>(lparam);
        if (!item || item->CtlType != ODT_BUTTON) break;
        paintButton(item->hwndItem, item->hDC);
        return TRUE;
    }
    case WM_PRINTCLIENT:
    case WM_PAINT: {
        PAINTSTRUCT paint{};
        auto dc = message == WM_PAINT ? BeginPaint(window, &paint) : reinterpret_cast<HDC>(wparam);
        {
            Graphics graphics(dc);
            graphics.ScaleTransform(view.scale, view.scale);
            paintPage(graphics);
        }
        if (message == WM_PAINT) EndPaint(window, &paint);
        return 0;
    }
    case WM_DPICHANGED: {
        auto rect = reinterpret_cast<RECT*>(lparam);
        resize(LOWORD(wparam), rect->left, rect->top);
        layout(view.page);
        return 0;
    }
    case WM_SETTINGCHANGE:
        if (view.followSystem) theme(true);
        return 0;
    case WM_LBUTTONDOWN:
        SendMessageW(window, WM_NCLBUTTONDOWN, HTCAPTION, GetMessagePos());
        return 0;
    case WM_COMMAND:
        if (HIWORD(wparam) == BN_CLICKED) action(LOWORD(wparam));
        return 0;
    case WM_CLOSE:
        action(Close);
        return 0;
    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    case writingFile:
        view.written = wparam;
        view.currentFile = view.folder + L"\\" + reinterpret_cast<const wchar_t*>(lparam);
        SetTimer(window, 1, 160, nullptr);
        return 0;
    case WM_TIMER: {
        WIN32_FILE_ATTRIBUTE_DATA info{};
        if (!view.currentFile.empty() && view.bytes > 0 &&
            GetFileAttributesExW(view.currentFile.c_str(), GetFileExInfoStandard, &info))
            progress(int(std::min(98LL, (view.written + info.nFileSizeLow) * 98 / view.bytes)));
        return 0;
    }
    case updateProgress:
        KillTimer(window, 1);
        view.currentFile.clear();
        progress(int(wparam));
        return 0;
    case finish:
        KillTimer(window, 1);
        view.error = reinterpret_cast<const wchar_t*>(lparam);
        layout(view.error.empty() ? Page::Done : Page::Error);
        return 0;
    }
    return DefWindowProcW(window, message, wparam, lparam);
}

// File extraction is synchronous on the NSIS thread. This loop keeps the wizard responsive while LZMA runs.
void runWizard() {
    view.day.reset(Image::FromFile((view.assets + L"\\day.png").c_str()));
    view.night.reset(Image::FromFile((view.assets + L"\\night.png").c_str()));
    if (!view.day || !view.night || view.day->GetLastStatus() != Ok || view.night->GetLastStatus() != Ok) return;
    theme(true);
    WNDCLASSW style{};
    style.lpfnWndProc = windowProcedure;
    style.lpszClassName = windowClass;
    style.hInstance = GetModuleHandleW(nullptr);
    style.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    style.hIcon = LoadIconW(style.hInstance, MAKEINTRESOURCEW(103));
    style.style = CS_DROPSHADOW;
    if (!RegisterClassW(&style)) return;
    view.window = CreateWindowExW(WS_EX_APPWINDOW | WS_EX_CONTROLPARENT | WS_EX_COMPOSITED, windowClass,
        view.uninstall ? L"卸载 Chert" : L"安装 Chert", WS_POPUP | WS_CLIPCHILDREN | WS_SYSMENU,
        0,0, width,height, nullptr,nullptr, style.hInstance, nullptr);
    if (view.window) {
        RECT area{};
        SystemParametersInfoW(SPI_GETWORKAREA, 0, &area, 0);
        const UINT dpi = GetDpiForWindow(view.window);
        resize(dpi, (area.left+area.right-MulDiv(width,dpi,96))/2, (area.top+area.bottom-MulDiv(height,dpi,96))/2);
        layout(Page::Home);
        ShowWindow(view.window, SW_SHOW);
        UpdateWindow(view.window);
        MSG message;
        while (GetMessageW(&message, nullptr, 0, 0) > 0) {
            if (message.message == WM_KEYDOWN && message.wParam == VK_ESCAPE) {
                action(view.page == Page::Options || view.page == Page::Types ? Back : Close);
                continue;
            }
            if (message.message == WM_KEYDOWN && message.wParam == VK_RETURN) {
                action(GetFocus() == view.window ? Submit : GetDlgCtrlID(GetFocus()));
                continue;
            }
            if (!IsDialogMessageW(view.window, &message)) {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
    }
    UnregisterClassW(windowClass, style.hInstance);
}

DWORD WINAPI wizardThread(void*) {
    const auto com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    GdiplusStartupInput startup;
    ULONG_PTR token = 0;
    if (GdiplusStartup(&token, &startup, nullptr) == Ok) {
        runWizard();
        view.day.reset();
        view.night.reset();
        GdiplusShutdown(token);
    }
    if (SUCCEEDED(com)) CoUninitialize();
    return 0;
}

void releaseWizard() {
    if (view.thread) {
        WaitForSingleObject(view.thread, INFINITE);
        CloseHandle(view.thread);
        view.thread = nullptr;
    }
    if (view.ready) {
        CloseHandle(view.ready);
        view.ready = nullptr;
    }
}

bool absent(DWORD error) {
    return error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND;
}

bool profileEntry(const wchar_t* name) {
    // A user may have placed a separate project or custom installation under this directory.
    static constexpr const wchar_t* entries[] = {
        L"recent.json", L"recent.json.tmp", L"project-trust.json", L"language-tools.json", L"cpp-tools.json",
        L"project-trust.json.tmp", L"language-tools.json.tmp",
        L"assistant-disabled", L"assistant-v1", L"agent-cli", L"sessions", L"file-index-v1",
        L"language-packs", L"language-support", L"blob_storage", L"Cache", L"Code Cache",
        L"DawnGraphiteCache", L"DawnWebGPUCache", L"Extension State", L"GPUCache",
        L"GPUPersistentCache", L"GrShaderCache", L"Local Storage", L"Network", L"Session Storage",
        L"ShaderCache", L"Shared Dictionary", L"declarative_performance_observer.db",
        L"declarative_performance_observer.db-journal", L"DIPS", L"DIPS-journal", L"Local State",
        L"Preferences", L"Secure Preferences", L"IndexedDB", L"Service Worker", L"WebStorage",
        L"Crashpad", L"Crash Reports", L"logs", L"SharedStorage", L"SharedStorage-wal",
        L"SharedStorage-shm", L"SharedStorage-journal", L"Partitions", L"CacheStorage",
        L"component_crx_cache", L"Local Extension Settings", L"TransportSecurity", L"Network Persistent State",
    };
    return std::any_of(std::begin(entries), std::end(entries),
                       [name](const wchar_t* entry) { return !_wcsicmp(name, entry); });
}

bool deleteData(const wstring& path, bool root) {
    const auto attributes = GetFileAttributesW(path.c_str());
    if (attributes == INVALID_FILE_ATTRIBUTES) return absent(GetLastError());
    const bool folder = (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
    const bool link = (attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
    if (root && (!folder || link)) return false;
    if (!folder) {
        if (!link && (attributes & FILE_ATTRIBUTE_READONLY) &&
            !SetFileAttributesW(path.c_str(), attributes & ~FILE_ATTRIBUTE_READONLY)) return false;
        return DeleteFileW(path.c_str()) || absent(GetLastError());
    }
    // Editor tool packages can contain junctions to locations outside the profile.
    if (!link) {
        WIN32_FIND_DATAW entry{};
        HANDLE search = FindFirstFileW((path + L"\\*").c_str(), &entry);
        if (search == INVALID_HANDLE_VALUE) {
            if (!absent(GetLastError())) return false;
        } else {
            bool success = true;
            do {
                if (wcscmp(entry.cFileName, L".") && wcscmp(entry.cFileName, L"..") &&
                    (!root || profileEntry(entry.cFileName)) &&
                    !deleteData(path + L"\\" + entry.cFileName, false)) {
                    success = false;
                    break;
                }
            } while (FindNextFileW(search, &entry));
            const auto error = GetLastError();
            FindClose(search);
            if (!success || error != ERROR_NO_MORE_FILES) return false;
        }
    }
    if (RemoveDirectoryW(path.c_str())) return true;
    const auto error = GetLastError();
    return absent(error) || (root && error == ERROR_DIR_NOT_EMPTY);
}

bool removeChertProfile() noexcept {
    try {
        for (const auto& folder : {FOLDERID_RoamingAppData, FOLDERID_LocalAppData}) {
            PWSTR location = nullptr;
            if (FAILED(SHGetKnownFolderPath(folder, KF_FLAG_DONT_VERIFY, nullptr, &location))) return false;
            std::wstring path(location);
            CoTaskMemFree(location);
            if (path.size() < 3 || path[1] != L':' || path[2] != L'\\') return false;
            path = L"\\\\?\\" + path + L"\\Chert";
            if (!deleteData(path, true)) return false;
        }
        return true;
    } catch (...) {
        return false;
    }
}

// NSIS string variables may truncate an existing PATH. Read and write the full, unexpanded value here.
int editPath(const wstring& directory, bool remove) {
    if (directory.empty() || directory.find(L';') != wstring::npos) return 0;
    DWORD type = REG_EXPAND_SZ, size = 0;
    auto status = RegGetValueW(HKEY_CURRENT_USER, L"Environment", L"Path",
        RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND, &type, nullptr, &size);
    wstring value;
    if (status == ERROR_SUCCESS) {
        std::vector<wchar_t> raw(size / sizeof(wchar_t) + 1);
        if (RegGetValueW(HKEY_CURRENT_USER, L"Environment", L"Path", RRF_RT_REG_SZ |
            RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND, &type, raw.data(), &size) != ERROR_SUCCESS) return 0;
        value = raw.data();
    } else if (status == ERROR_FILE_NOT_FOUND) type = REG_EXPAND_SZ;
    else return 0;
    if (type == REG_EXPAND_SZ && directory.find(L'%') != wstring::npos) return 0;
    size_t at = 0;
    for (;;) {
        auto delimiter = value.find(L';', at);
        auto part = value.substr(at, delimiter-at);
        if (_wcsicmp(part.c_str(), directory.c_str()) == 0) {
            if (!remove) return 2;
            if (at) value.erase(at-1, part.size()+1);
            else value.erase(0, part.size()+1);
            break;
        }
        if (delimiter == wstring::npos) {
            if (remove) return 2;
            if (!value.empty()) value += L';';
            value += directory;
            if (value.size() >= 32767) return 0;
            break;
        }
        at = delimiter+1;
    }
    if (RegSetKeyValueW(HKEY_CURRENT_USER, L"Environment", L"Path", type,
        value.c_str(), DWORD((value.size()+1) * sizeof(wchar_t))) != ERROR_SUCCESS) return 0;
    DWORD_PTR response;
    SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, 0, reinterpret_cast<LPARAM>(L"Environment"),
        SMTO_ABORTIFHUNG, 500, &response);
    return 1;
}
}

#define PLUGIN(name) extern "C" __declspec(dllexport) void __cdecl name(HWND, int capacity, wchar_t*, Argument** stack, void*)

PLUGIN(Begin) {
    Arguments args{capacity, stack};
    view.assets = args.read();
    view.folder = args.read();
    view.version = args.read();
    view.bytes = _wtoi64(args.read().c_str());
    view.uninstall = args.read() == L"remove";
    view.ready = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (view.ready) view.thread = CreateThread(nullptr, 0, wizardThread, nullptr, 0, nullptr);
    HANDLE events[]{view.ready, view.thread};
    if (!view.thread || WaitForMultipleObjects(2, events, FALSE, INFINITE) != WAIT_OBJECT_0 || !view.accepted) {
        releaseWizard();
        args.push(L"");
        args.push(view.window ? L"cancel" : L"error");
        return;
    }
    args.push(view.folder.c_str());
    args.push(std::to_wstring(view.flags).c_str());
}

PLUGIN(Progress) {
    Arguments args{capacity, stack};
    const int percent = _wtoi(args.read().c_str());
    SendMessageW(view.window, updateProgress, percent, 0);
}

PLUGIN(Writing) {
    Arguments args{capacity, stack};
    const auto file = args.read();
    const auto offset = _wtoi64(args.read().c_str());
    SendMessageW(view.window, writingFile, WPARAM(offset), reinterpret_cast<LPARAM>(file.c_str()));
}

PLUGIN(End) {
    Arguments args{capacity, stack};
    const auto error = args.read();
    if (view.thread) {
        SendMessageW(view.window, finish, 0, reinterpret_cast<LPARAM>(error.c_str()));
        releaseWizard();
    }
    args.push(view.launch && error.empty() && !view.uninstall ? L"1" : L"0");
}

PLUGIN(UserPath) {
    Arguments args{capacity, stack};
    const auto operation = args.read();
    const auto path = args.read();
    args.push(std::to_wstring(editPath(path, operation == L"remove")).c_str());
}

PLUGIN(DeleteUserData) {
    Arguments args{capacity, stack};
    args.push(removeChertProfile() ? L"1" : L"0");
}
