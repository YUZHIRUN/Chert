param([Parameter(Mandatory = $true)][string]$Package)
$ErrorActionPreference = 'Stop'
$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Chert'
if (Test-Path -LiteralPath $registration) { throw 'Run on a desktop without an installed copy of Chert.' }

Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Text;
using System.Runtime.InteropServices;
using System.Threading;

public static class SetupButtons {
    [StructLayout(LayoutKind.Sequential)]
    struct Bounds { public int left, top, right, bottom; }
    delegate bool Visitor(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor callback, IntPtr parameter);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int capacity);
    [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr parent, int id);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Bounds bounds);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr context, uint flags);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr window, int message, IntPtr first, IntPtr second, int flags, int timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window, IntPtr context);
    [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dest, int x, int y, int width, int height, IntPtr source, int sx, int sy, int flags);

    public static IntPtr Find(int process) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((window, parameter) => {
            int owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner != process) return true;
            var name = new StringBuilder(128);
            GetClassName(window, name, name.Capacity);
            if (name.ToString() != "Chert.Mountain.Setup" || GetDlgItem(window, 10) == IntPtr.Zero) return true;
            found = window;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    public static string Theme(IntPtr window) {
        var text = new StringBuilder(128);
        if (GetWindowText(GetDlgItem(window, 10), text, text.Capacity) == 0) throw new Exception("Missing theme label");
        return text.ToString();
    }

    public static int Send(IntPtr window, int id, int message, int key, int point) {
        IntPtr result, target = GetDlgItem(window, id);
        if (target == IntPtr.Zero || SendMessageTimeout(target, message, (IntPtr)key, (IntPtr)point, 2, 4000, out result) == IntPtr.Zero)
            throw new Exception("Missing or unresponsive control " + id);
        return result.ToInt32();
    }

    static void Capture(IntPtr window, Bitmap image, bool repaint) {
        using (var graphics = Graphics.FromImage(image)) {
            var target = graphics.GetHdc();
            try {
                if (repaint) {
                    if (!PrintWindow(window, target, 2)) throw new Exception("PrintWindow failed");
                } else {
                    var source = GetDC(window);
                    try {
                        if (!BitBlt(target, 0, 0, image.Width, image.Height, source, 0, 0, 0x00CC0020))
                            throw new Exception("BitBlt failed");
                    } finally { ReleaseDC(window, source); }
                }
            } finally { graphics.ReleaseHdc(target); }
        }
    }

    public static void Press(IntPtr window, int id) {
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            Bounds frame, button;
            if (!GetWindowRect(window, out frame) || !GetWindowRect(GetDlgItem(window, id), out button))
                throw new Exception("Missing control " + id);
            Send(window, id, 0x201, 1, 0x000e000e);
            try {
                if ((Send(window, id, 0xf2, 0, 0) & 4) == 0) throw new Exception("Button not pressed: " + id);
                Thread.Sleep(50);
                // A physical mouse move during synthetic capture can drag the press outside the button.
                if ((Send(window, id, 0xf2, 0, 0) & 4) == 0)
                    Send(window, id, 0x200, 1, 0x000e000e);
                // PrintWindow alone repaints the control and conceals native text drawn directly on press.
                using (var live = new Bitmap(frame.right-frame.left, frame.bottom-frame.top, PixelFormat.Format24bppRgb))
                using (var expected = new Bitmap(live.Width, live.Height, live.PixelFormat)) {
                    Capture(window, live, false);
                    if ((Send(window, id, 0xf2, 0, 0) & 4) == 0) throw new Exception("Press interrupted: " + id);
                    Capture(window, expected, true);
                    for (int y = button.top-frame.top; y < button.bottom-frame.top; y++)
                        for (int x = button.left-frame.left; x < button.right-frame.left; x++)
                            if (live.GetPixel(x,y) != expected.GetPixel(x,y))
                                throw new Exception("Unexpected drawing while pressing control " + id);
                }
            } finally { Send(window, id, 0x202, 0, 0x000e000e); }
        } finally { SetThreadDpiAwarenessContext(previous); }
    }
}
'@

$setup = Start-Process -FilePath (Resolve-Path -LiteralPath $Package).Path -WindowStyle Hidden -PassThru
$window = [IntPtr]::Zero
try {
    for ($attempt = 0; $attempt -lt 300; $attempt++) {
        $window = [SetupButtons]::Find($setup.Id)
        if ($window -ne [IntPtr]::Zero) { break }
        if ($setup.HasExited) { throw "Setup exited early with $($setup.ExitCode)" }
        Start-Sleep -Milliseconds 100
    }
    if ($window -eq [IntPtr]::Zero) { throw 'Setup did not appear' }
    $initialTheme = [SetupButtons]::Theme($window)
    foreach ($state in 0, 1) {
        [SetupButtons]::Press($window, 10)
        if (([SetupButtons]::Theme($window) -eq $initialTheme) -ne [bool]$state) { throw 'Theme did not toggle' }
        [SetupButtons]::Press($window, 20)
        [SetupButtons]::Press($window, 13)
        foreach ($id in 21, 22) {
            if ([SetupButtons]::Send($window, $id, 0xf0, 0, 0) -ne (1 - $state)) { throw "Unexpected initial option $id" }
            [SetupButtons]::Press($window, $id)
            if ([SetupButtons]::Send($window, $id, 0xf0, 0, 0) -ne $state) { throw "Option $id did not toggle" }
        }
        foreach ($id in 16, 23, 24, 25, 26, 27, 14, 14) {
            [SetupButtons]::Press($window, $id)
        }
        if ([SetupButtons]::Send($window, 20, 0xf0, 0, 0) -ne $state) { throw 'Desktop checkbox lost its state' }
    }
    foreach ($state in 0, 1) {
        [void][SetupButtons]::Send($window, 20, 0x100, 32, 0)
        [void][SetupButtons]::Send($window, 20, 0x101, 32, 0)
        if ([SetupButtons]::Send($window, 20, 0xf0, 0, 0) -ne $state) { throw 'Space did not toggle the checkbox' }
    }
} finally {
    if (!$setup.HasExited -and $window -ne [IntPtr]::Zero) {
        [void][SetupButtons]::Send($window, 11, 0xf5, 0, 0)
    }
}
if (!$setup.WaitForExit(10000) -or $setup.ExitCode -ne 1 -or (Test-Path -LiteralPath $registration)) {
    throw 'Setup did not cancel cleanly'
}
'OK: 26 pressed states across both themes, keyboard toggle and cancellation.'
