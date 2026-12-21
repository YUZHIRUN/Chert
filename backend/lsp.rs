use super::Result;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{
    Arc, Mutex,
    mpsc::{self, Receiver},
};
use std::time::{Duration, Instant};
use url::Url;

pub fn uri(path: &Path) -> Result<String> {
    Url::from_file_path(path)
        .map(String::from)
        .map_err(|_| "无法解析文件位置。".into())
}

fn read_message(reader: &mut impl BufRead) -> Result<Value> {
    let mut length = None;
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            return Err("语言服务器已退出。".into());
        }
        if line.trim().is_empty() {
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            if key.eq_ignore_ascii_case("Content-Length") {
                length = value.trim().parse::<usize>().ok();
            }
        }
    }
    let size = length
        .filter(|size| *size <= 64 * 1024 * 1024)
        .ok_or("语言服务器返回了无效的消息长度。")?;
    let mut data = vec![0; size];
    reader.read_exact(&mut data).map_err(|e| e.to_string())?;
    serde_json::from_slice(&data).map_err(|e| e.to_string())
}

fn position(prefix: &str) -> Value {
    let line = memchr::memchr_iter(b'\n', prefix.as_bytes()).count();
    let character = prefix
        .rsplit('\n')
        .next()
        .unwrap_or_default()
        .encode_utf16()
        .count();
    json!({"line":line,"character":character})
}

pub fn ranged_change(previous: &str, text: &str) -> Value {
    let common = previous
        .bytes()
        .zip(text.bytes())
        .take_while(|(left, right)| left == right)
        .count();
    let start = previous.floor_char_boundary(common);
    let suffix = previous[start..]
        .bytes()
        .rev()
        .zip(text[start..].bytes().rev())
        .take_while(|(left, right)| left == right)
        .count();
    // Matching UTF-8 byte runs can end inside different characters.
    let end = previous.ceil_char_boundary(previous.len() - suffix);
    let inserted_end = text.len() - (previous.len() - end);
    json!({
        "range":{"start":position(&previous[..start]),"end":position(&previous[..end])},
        "text":&text[start..inserted_end]
    })
}

type Input = Arc<Mutex<ChildStdin>>;

fn send(input: &Input, value: Value) -> Result<()> {
    let message = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
    let mut input = input.lock().map_err(|error| error.to_string())?;
    write!(input, "Content-Length: {}\r\n\r\n", message.len())
        .and_then(|()| input.write_all(&message))
        .and_then(|()| input.flush())
        .map_err(|e| e.to_string())
}

fn server_response(message: &Value, settings: &Value, folders: &Value) -> Value {
    let id = &message["id"];
    let result = match message["method"].as_str() {
        Some(
            "window/workDoneProgress/create"
            | "workspace/semanticTokens/refresh"
            | "workspace/inlayHint/refresh",
        ) => Value::Null,
        Some("workspace/workspaceFolders") => folders.clone(),
        Some("workspace/configuration") => {
            let entries = message["params"]["items"].as_array().into_iter().flatten();
            Value::Array(
                entries
                    .map(
                        |item| match item["section"].as_str().filter(|s| !s.is_empty()) {
                            None => settings.clone(),
                            Some(section) => section
                                .split('.')
                                .try_fold(settings, |value, key| value.get(key))
                                .cloned()
                                .unwrap_or_default(),
                        },
                    )
                    .collect(),
            )
        }
        _ => {
            return json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not supported"}});
        }
    };
    json!({"jsonrpc":"2.0","id":id,"result":result})
}

pub struct Connection {
    child: Child,
    input: Input,
    messages: Receiver<Result<Value>>,
    serial: u64,
    capabilities: Value,
    failed: bool,
}

impl Connection {
    pub fn start(
        root: &Path,
        mut command: Command,
        options: Value,
        settings: Value,
        clangd: bool,
        mut on_notification: impl FnMut(&str, &Value) + Send + 'static,
        mut on_log: impl FnMut(&str) + Send + 'static,
    ) -> Result<Self> {
        let refresh = settings.get("rust-analyzer").is_some();
        let root_uri = uri(root)?;
        let folders =
            json!([{"uri":root_uri,"name":root.file_name().unwrap_or_default().to_string_lossy()}]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("无法启动语言服务器。{e}"))?;
        let stdout = child.stdout.take().ok_or("无法读取语言服务器输出。")?;
        let stderr = child.stderr.take().ok_or("无法读取语言服务器日志。")?;
        let input = Arc::new(Mutex::new(
            child.stdin.take().ok_or("无法连接语言服务器输入。")?,
        ));
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut bytes = Vec::new();
            loop {
                bytes.clear();
                match reader.read_until(b'\n', &mut bytes) {
                    Ok(0) => break,
                    Ok(_) => on_log(&String::from_utf8_lossy(&bytes)),
                    Err(error) => {
                        eprintln!("读取语言服务日志：{error}");
                        break;
                    }
                }
            }
        });
        let (sender, messages) = mpsc::channel();
        std::thread::spawn({
            let input = input.clone();
            let folders = folders.clone();
            move || {
                let mut reader = BufReader::new(stdout);
                loop {
                    let result = match read_message(&mut reader) {
                        Ok(message) => {
                            if let Some(method) = message["method"].as_str() {
                                // A server can query configuration even when the editor has no pending calls.
                                if message.get("id").is_some() {
                                    if matches!(
                                        method,
                                        "workspace/semanticTokens/refresh"
                                            | "workspace/inlayHint/refresh"
                                    ) {
                                        on_notification(method, &message);
                                    }
                                    match send(
                                        &input,
                                        server_response(&message, &settings, &folders),
                                    ) {
                                        Ok(()) => continue,
                                        Err(error) => Err(error),
                                    }
                                } else {
                                    on_notification(method, &message);
                                    continue;
                                }
                            } else {
                                Ok(message)
                            }
                        }
                        Err(error) => Err(error),
                    };
                    let finished = result.is_err();
                    if sender.send(result).is_err() || finished {
                        break;
                    }
                }
            }
        });
        let mut client = Self {
            child,
            input,
            messages,
            serial: 0,
            capabilities: Value::Null,
            failed: false,
        };
        let mut initialize = json!({
                "processId": std::process::id(),
                "rootUri": root_uri,
                "workspaceFolders": folders,
                "initializationOptions": options,
                "capabilities": {
                    "general": {"positionEncodings": ["utf-16"]},
                    "window": {"workDoneProgress": true, "implicitWorkDoneProgressCreate": true},
                    "workspace": {"semanticTokens":{"refreshSupport":refresh},"inlayHint":{"refreshSupport":refresh},
                        "configuration":true,"workspaceFolders":true,"workspaceEdit": {"documentChanges": true}},
                    "textDocument": {
                        "synchronization":{"didSave":true},
                        "rename": {"prepareSupport": true},
                        "codeAction": {"codeActionLiteralSupport": {"codeActionKind": {"valueSet": ["quickfix"]}}},
                        "definition": {"linkSupport": true},
                        "hover": {"contentFormat": ["markdown", "plaintext"]},
                        "completion": {
                            "contextSupport": true,
                            "completionItem": {"documentationFormat": ["plaintext"], "insertReplaceSupport": true}
                        },
                        "inlayHint": {"dynamicRegistration": false},
                        "signatureHelp": {
                            "signatureInformation": {
                                "documentationFormat": ["plaintext"],
                                "parameterInformation": {"labelOffsetSupport": true},
                                "activeParameterSupport": true
                            }
                        },
                        "publishDiagnostics": {"versionSupport": true},
                        "semanticTokens": {
                            "requests": {"full": true},
                            "tokenTypes": [
                                "namespace", "type", "class", "enum", "interface", "struct", "typeParameter",
                                "parameter", "variable", "property", "enumMember", "event", "function",
                                "method", "macro", "keyword", "modifier", "comment", "string", "number",
                                "regexp", "operator", "decorator"
                            ],
                            "tokenModifiers": [
                                "declaration", "definition", "readonly", "static", "deprecated", "abstract",
                                "async", "modification", "documentation", "defaultLibrary"
                            ],
                            "formats": ["relative"],
                            "multilineTokenSupport": false,
                            "overlappingTokenSupport": false,
                            "augmentsSyntaxTokens": true
                        }
                    }
                }
        });
        if clangd {
            initialize["capabilities"]["textDocument"]["inactiveRegionsCapabilities"] =
                json!({"inactiveRegions": true});
        }
        let initialized = client.call("initialize", initialize)?;

        let encoding = initialized
            .pointer("/capabilities/positionEncoding")
            .or_else(|| initialized.get("offsetEncoding"))
            .and_then(Value::as_str);
        if encoding.is_some_and(|encoding| encoding != "utf-16") {
            return Err("语言服务器返回了不支持的位置编码。".into());
        }
        client.capabilities = initialized
            .get("capabilities")
            .filter(|v| v.is_object())
            .cloned()
            .ok_or("语言服务器未返回能力列表。")?;
        client.notify("initialized", json!({}))?;
        Ok(client)
    }

    pub fn check(&mut self) -> Result<()> {
        if self.failed {
            return Err("语言服务器连接中断。".into());
        }
        match self.child.try_wait().map_err(|error| error.to_string())? {
            None => Ok(()),
            Some(status) => Err(format!("语言服务器已退出。{status}")),
        }
    }

    pub fn supports(&self, method: &str) -> bool {
        let key = match method {
            "definition" => "definitionProvider",
            "implementation" => "implementationProvider",
            "hover" => "hoverProvider",
            "references" => "referencesProvider",
            "completion" => "completionProvider",
            "signatureHelp" => "signatureHelpProvider",
            "codeActions" => "codeActionProvider",
            "workspaceSymbols" => "workspaceSymbolProvider",
            "renameSymbol" => "renameProvider",
            "prepareRename" => {
                return self.capabilities["renameProvider"]["prepareProvider"] == true;
            }
            "semanticTokens" => return self.legend().is_some(),
            "inactiveRegions" => "inactiveRegionsProvider",
            "inlayHints" => "inlayHintProvider",
            "formatDocument" => "documentFormattingProvider",
            _ => return false,
        };
        let value = &self.capabilities[key];
        value == true || value.is_object()
    }

    pub fn legend(&self) -> Option<&Value> {
        let provider = &self.capabilities["semanticTokensProvider"];
        let full = &provider["full"];
        (full == true || full.is_object())
            .then(|| provider.get("legend"))
            .flatten()
    }

    pub fn completion_context(&self, trigger: Option<char>) -> Value {
        if let Some(character) = trigger.map(|c| c.to_string())
            && self.capabilities["completionProvider"]["triggerCharacters"]
                .as_array()
                .is_some_and(|characters| {
                    characters
                        .iter()
                        .any(|value| value.as_str() == Some(&character))
                })
        {
            return json!({"triggerKind":2,"triggerCharacter":character});
        }
        json!({"triggerKind":1})
    }

    pub fn sync_kind(&self) -> u64 {
        let sync = &self.capabilities["textDocumentSync"];
        sync.as_u64()
            .or_else(|| sync["change"].as_u64())
            .unwrap_or_default()
    }

    pub fn open_close(&self) -> bool {
        let sync = &self.capabilities["textDocumentSync"];
        sync["openClose"]
            .as_bool()
            .unwrap_or_else(|| sync.is_number() && self.sync_kind() != 0)
    }

    pub fn saved(&mut self, path: &Path, text: &str) -> Result<()> {
        let sync = &self.capabilities["textDocumentSync"];
        let save = &sync["save"];
        if save == true || save.is_object() || (sync.is_number() && self.sync_kind() != 0) {
            let mut params = json!({"textDocument":{"uri":uri(path)?}});
            if save["includeText"] == true {
                params["text"] = json!(text);
            }
            self.notify("textDocument/didSave", params)?;
        }
        Ok(())
    }

    fn write(&mut self, value: Value) -> Result<()> {
        send(&self.input, value).inspect_err(|_| self.failed = true)
    }

    pub fn notify(&mut self, method: &str, params: Value) -> Result<()> {
        self.write(json!({"jsonrpc":"2.0","method":method,"params":params}))
    }

    pub fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        self.call_timeout(method, params, Duration::from_secs(12))
    }

    fn call_timeout(&mut self, method: &str, params: Value, timeout: Duration) -> Result<Value> {
        self.serial += 1;
        let id = self.serial;
        self.write(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))?;
        let deadline = Instant::now() + timeout;
        loop {
            let mut response = self
                .messages
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|_| String::from("语言服务器连接中断或响应超时。"))
                .and_then(|result| result)
                .inspect_err(|_| self.failed = true)?;
            if response.get("id").and_then(Value::as_u64) == Some(id) {
                if let Some(error) = response.pointer("/error/message").and_then(Value::as_str) {
                    return Err(format!("语言服务器报告错误。{error}"));
                }
                return Ok(response
                    .get_mut("result")
                    .map(Value::take)
                    .unwrap_or_default());
            }
        }
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        if !self.failed && !self.capabilities.is_null() && self.check().is_ok() {
            let shutdown = self
                .call_timeout("shutdown", Value::Null, Duration::from_millis(300))
                .and_then(|_| self.notify("exit", Value::Null));
            if let Err(error) = shutdown {
                eprintln!("关闭语言服务器：{error}");
            } else {
                let until = Instant::now() + Duration::from_millis(150);
                while Instant::now() < until {
                    if matches!(self.child.try_wait(), Ok(Some(_))) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
        }
        if let Err(error) = self.child.kill() {
            eprintln!("终止语言服务器：{error}");
        }
        if let Err(error) = self.child.wait() {
            eprintln!("回收语言服务器：{error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changes_use_utf16_columns_and_keep_code_point_boundaries() {
        assert_eq!(
            ranged_change("日🚀a\n尾", "日🚀x\n尾"),
            json!({"range":{"start":{"line":0,"character":3},"end":{"line":0,"character":4}},"text":"x"})
        );
        assert_eq!(
            ranged_change("a\n🚀\nabc", "a\n🚁\nabc"),
            json!({"range":{"start":{"line":1,"character":0},"end":{"line":1,"character":2}},"text":"🚁"})
        );
        assert_eq!(
            ranged_change("你\n中", "你\n文"),
            json!({"range":{"start":{"line":1,"character":0},"end":{"line":1,"character":1}},"text":"文"})
        );
        assert_eq!(
            ranged_change("abc\n", "abc\n后"),
            json!({"range":{"start":{"line":1,"character":0},"end":{"line":1,"character":0}},"text":"后"})
        );
        assert_eq!(
            ranged_change("abc\n", ""),
            json!({"range":{"start":{"line":0,"character":0},"end":{"line":1,"character":0}},"text":""})
        );
        assert_eq!(ranged_change("Á", "ā")["text"], "ā");
    }

    #[test]
    fn unsupported_server_requests_cannot_edit_files() {
        let reply = server_response(
            &json!({"method":"workspace/applyEdit","id":"test"}),
            &Value::Null,
            &Value::Null,
        );
        assert_eq!(reply["id"], "test");
        assert_eq!(reply["error"]["code"], -32601);
    }
}
