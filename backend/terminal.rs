use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use serde::Deserialize;
use std::io::{self, BufRead, Read, Write};
use std::sync::mpsc::{SyncSender, sync_channel};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Control {
    Write { text: String },
    Resize { columns: u16, rows: u16 },
}

enum Event {
    Control(Control),
    InputClosed(io::Result<()>),
    OutputClosed(io::Result<()>),
    ShellExited(io::Result<portable_pty::ExitStatus>),
}

fn dimensions(columns: u16, rows: u16) -> io::Result<PtySize> {
    if !(2..=500).contains(&columns) || !(2..=300).contains(&rows) {
        return Err(io::Error::other("终端尺寸无效。"));
    }
    Ok(PtySize {
        rows,
        cols: columns,
        pixel_width: 0,
        pixel_height: 0,
    })
}

#[cfg(windows)]
const POWERSHELL_GIT_COMPLETION: &str = r#"
function global:TabExpansion($line, $lastWord) {
    if ($line -notmatch '(?:^|[;|])\s*(?:git(?:\.exe)?|gitk|tgit)\s') { return }
    $modulePath = $env:CHERT_POWERSHELL_GIT_MODULE
    if (!$modulePath -or !(Get-Command git -CommandType Application -ErrorAction SilentlyContinue)) { return }
    if ($line -match '^\s*git(?:\.exe)?\s+([\w-]+)$') {
        $prefix = $Matches[1]
        $commands = git.exe --list-cmds=list-mainporcelain,alias 2>$null
        if ($LASTEXITCODE -eq 0) {
            $matching = $commands.Where({ $_.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) })
            if ($matching.Count) { return $matching }
        }
    }
    $originalPrompt = (Get-Item Function:\prompt).ScriptBlock
    try {
        Import-Module -Name $modulePath -Global -Function TabExpansion -DisableNameChecking -ErrorAction Stop
        $completion = (Get-Command TabExpansion -Module posh-git -CommandType Function -ErrorAction Stop).ScriptBlock
    } catch {
        Write-Warning ('无法加载 Git 补全。' + $_.Exception.Message)
        return
    } finally {
        Set-Item Function:\global:prompt -Value $originalPrompt
    }
    & $completion $line $lastWord
}
"#;

fn shell() -> CommandBuilder {
    #[cfg(windows)]
    let mut command = {
        let system = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        let mut command = CommandBuilder::new(
            std::path::PathBuf::from(system)
                .join(r"System32\WindowsPowerShell\v1.0\powershell.exe"),
        );
        command.args(["-NoLogo", "-NoProfile"]);
        if std::env::var_os("CHERT_POWERSHELL_GIT_MODULE").is_some() {
            command.args(["-NoExit", "-Command", POWERSHELL_GIT_COMPLETION]);
        }
        command
    };
    #[cfg(not(windows))]
    let mut command = CommandBuilder::new(
        std::env::var_os("SHELL")
            .filter(|path| std::path::Path::new(path).is_absolute())
            .unwrap_or_else(|| "/bin/sh".into()),
    );
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command
}

fn read_controls(events: &SyncSender<Event>) -> io::Result<()> {
    for line in io::stdin().lock().lines() {
        let control = serde_json::from_str(&line?).map_err(io::Error::other)?;
        if events.send(Event::Control(control)).is_err() {
            break;
        }
    }
    Ok(())
}

fn forward_output(mut reader: impl Read) -> io::Result<()> {
    let mut output = io::stdout().lock();
    let mut bytes = [0; 8192];
    loop {
        match reader.read(&mut bytes) {
            Ok(0) => return Ok(()),
            Ok(count) => {
                output.write_all(&bytes[..count])?;
                output.flush()?;
            }
            Err(error) if error.kind() == io::ErrorKind::BrokenPipe => return Ok(()),
            // Unix PTYs can report EIO after the last slave closes.
            #[cfg(unix)]
            Err(error) if error.raw_os_error() == Some(libc::EIO) => return Ok(()),
            Err(error) => return Err(error),
        }
    }
}

fn send_final(events: &SyncSender<Event>, event: Event) {
    if let Err(error) = events.send(event) {
        let result = match error.0 {
            Event::InputClosed(result) | Event::OutputClosed(result) => result,
            Event::ShellExited(result) => result.map(|_| ()),
            Event::Control(_) => return,
        };
        if let Err(error) = result {
            eprintln!("终端关闭：{error}");
        }
    }
}

pub fn run(columns: u16, rows: u16, mut args: impl Iterator<Item = String>) -> io::Result<u32> {
    let pair = native_pty_system()
        .openpty(dimensions(columns, rows)?)
        .map_err(io::Error::other)?;
    let reader = pair.master.try_clone_reader().map_err(io::Error::other)?;
    let mut writer = pair.master.take_writer().map_err(io::Error::other)?;
    let mut command = if let Some(executable) = args.next() {
        if !std::path::Path::new(&executable).is_absolute() {
            return Err(io::Error::other("终端程序路径必须为绝对路径。"));
        }
        let mut command = CommandBuilder::new(executable);
        command.args(args);
        command
    } else {
        shell()
    };
    command.cwd(std::env::current_dir()?);
    let mut child = pair
        .slave
        .spawn_command(command)
        .map_err(io::Error::other)?;
    drop(pair.slave);
    let mut killer = child.clone_killer();
    let (events, incoming) = sync_channel(32);
    let input_events = events.clone();
    std::thread::spawn(move || {
        let result = read_controls(&input_events);
        send_final(&input_events, Event::InputClosed(result));
    });
    let output_events = events.clone();
    let output = std::thread::spawn(move || {
        let result = forward_output(reader);
        send_final(&output_events, Event::OutputClosed(result));
    });
    std::thread::spawn(move || send_final(&events, Event::ShellExited(child.wait())));

    let result = loop {
        match incoming.recv().map_err(io::Error::other)? {
            Event::Control(Control::Write { text }) => {
                if let Err(error) = writer.write_all(text.as_bytes()) {
                    if error.kind() != io::ErrorKind::BrokenPipe {
                        break Err(error);
                    }
                }
            }
            Event::Control(Control::Resize { columns, rows }) => {
                let result = dimensions(columns, rows)
                    .and_then(|size| pair.master.resize(size).map_err(io::Error::other));
                if let Err(error) = result {
                    eprintln!("调整终端尺寸失败：{error}");
                }
            }
            Event::InputClosed(result) => break result.map(|()| None),
            Event::OutputClosed(result) => {
                if let Err(error) = result {
                    break Err(error);
                }
            }
            Event::ShellExited(result) => break result.map(|status| Some(status.exit_code())),
        }
    };

    if !matches!(result, Ok(Some(_))) {
        if let Err(error) = killer.kill()
            && error.kind() != io::ErrorKind::InvalidInput
            && error.kind() != io::ErrorKind::NotFound
        {
            eprintln!("关闭终端进程：{error}");
        }
    }
    drop(incoming);
    drop(writer);
    drop(pair.master);
    output
        .join()
        .map_err(|_| io::Error::other("读取终端输出失败。"))?;
    result.map(|code| code.unwrap_or_default())
}
