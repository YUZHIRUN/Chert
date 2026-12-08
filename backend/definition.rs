use super::{Request, Result};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};
use url::Url;

#[derive(Default)]
pub struct Service(Option<Client>);

impl Service {
    pub fn request(&mut self, root: PathBuf, request: Request) -> Result<Value> {
        if self.0.as_ref().is_none_or(|client| client.root != root) {
            self.0 = Some(Client::start(root)?);
        }
        let result = self
            .0
            .as_mut()
            .ok_or("语言服务尚未启动。")?
            .request(request);
        if result.is_err() {
            self.0 = None;
        }
        result
    }

    pub fn close(&mut self, path: &Path) -> Result<()> {
        if let Some(client) = &mut self.0
            && client.documents.contains_key(path)
        {
            client.close(path)?;
        }
        Ok(())
    }

    pub fn saved(&mut self, path: PathBuf, text: String) -> Result<()> {
        if let Some(client) = &mut self.0
            && client.documents.contains_key(&path)
        {
            let file_uri = uri(&path)?;
            client.update_document(path, text)?;
            client.notify(
                "textDocument/didSave",
                json!({"textDocument":{"uri":file_uri}}),
            )?;
        }
        Ok(())
    }
}

struct Client {
    child: Child,
    input: ChildStdin,
    messages: Receiver<Result<Value>>,
    root: PathBuf,
    documents: HashMap<PathBuf, String>,
    serial: u64,
    document_version: u64,
    semantic_legend: Option<Value>,
}

fn uri(path: &Path) -> Result<String> {
    Url::from_file_path(path)
        .map(String::from)
        .map_err(|_| "无法解析文件位置。".into())
}

pub fn supports(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh"
            )
        })
}

fn read_message(reader: &mut impl BufRead) -> Result<Value> {
    let mut length = None;
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            return Err("clangd 已退出。".into());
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

impl Client {
    fn start(root: PathBuf) -> Result<Self> {
        let executable = std::env::var_os("CHERT_CLANGD").unwrap_or_else(|| "clangd".into());
        let mut command = Command::new(executable);
        command
            .current_dir(&root)
            .args(["--background-index", "--log=error"]);
        if let Some(database) = std::env::var_os("CHERT_CLANGD_COMPILE_COMMANDS") {
            let database = PathBuf::from(database);
            if database.is_absolute() && database.is_dir() {
                command.arg(format!("--compile-commands-dir={}", database.display()));
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| format!("无法启动 clangd，请安装后加入 PATH，或设置 CHERT_CLANGD。{e}"))?;
        let stdout = child.stdout.take().ok_or("无法读取 clangd 输出。")?;
        let input = child.stdin.take().ok_or("无法连接 clangd 输入。")?;
        let (sender, messages) = mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let result = read_message(&mut reader);
                let finished = result.is_err();
                if sender.send(result).is_err() || finished {
                    break;
                }
            }
        });
        let root_uri = uri(&root)?;
        let mut client = Self {
            child,
            input,
            messages,
            root,
            documents: HashMap::new(),
            serial: 0,
            document_version: 0,
            semantic_legend: None,
        };
        let initialized = client.call(
            "initialize",
            json!({
                "processId": std::process::id(),
                "rootUri": root_uri,
                "capabilities": {
                    "general": {"positionEncodings": ["utf-16"]},
                    "textDocument": {"semanticTokens": {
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
                    }}
                }
            }),
        )?;
        let encoding = initialized
            .pointer("/capabilities/positionEncoding")
            .or_else(|| initialized.get("offsetEncoding"))
            .and_then(Value::as_str);
        if encoding.is_some_and(|encoding| encoding != "utf-16") {
            return Err("clangd 返回了不支持的位置编码。".into());
        }
        let provider = initialized.pointer("/capabilities/semanticTokensProvider");
        if provider
            .and_then(|provider| provider.get("full"))
            .is_some_and(|full| full != false)
        {
            client.semantic_legend = provider
                .and_then(|provider| provider.get("legend"))
                .cloned();
        }
        client.notify("initialized", json!({}))?;
        Ok(client)
    }

    fn write(&mut self, value: Value) -> Result<()> {
        let message = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
        write!(self.input, "Content-Length: {}\r\n\r\n", message.len())
            .and_then(|()| self.input.write_all(&message))
            .and_then(|()| self.input.flush())
            .map_err(|e| e.to_string())
    }

    fn notify(&mut self, method: &str, params: Value) -> Result<()> {
        self.write(json!({"jsonrpc":"2.0","method":method,"params":params}))
    }

    fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        self.serial += 1;
        let id = self.serial;
        self.write(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))?;
        let deadline = Instant::now() + Duration::from_secs(12);
        loop {
            let response = self
                .messages
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|_| "语言服务器连接中断或响应超时。")??;
            if let (Some(remote_id), Some(_)) = (response.get("id"), response.get("method")) {
                self.write(json!({"jsonrpc":"2.0","id":remote_id,"error":{"code":-32601,"message":"Method not supported"}}))?;
            } else if response.get("id").and_then(Value::as_u64) == Some(id) {
                if let Some(error) = response.pointer("/error/message").and_then(Value::as_str) {
                    return Err(format!("语言服务器报告错误。{error}"));
                }
                return Ok(response.get("result").cloned().unwrap_or(Value::Null));
            }
        }
    }

    fn close(&mut self, path: &Path) -> Result<()> {
        self.notify(
            "textDocument/didClose",
            json!({"textDocument":{"uri":uri(path)?}}),
        )?;
        self.documents.remove(path);
        Ok(())
    }

    fn synchronize(&mut self, documents: HashMap<PathBuf, String>, target: &Path) -> Result<()> {
        let closed: Vec<_> = self
            .documents
            .keys()
            .filter(|path| !documents.contains_key(*path))
            .cloned()
            .collect();
        for path in closed {
            self.close(&path)?;
        }
        let mut documents: Vec<_> = documents.into_iter().collect();
        documents
            .sort_by(|(left, _), (right, _)| (left == target, left).cmp(&(right == target, right)));
        for (path, text) in documents {
            self.update_document(path, text)?;
        }
        Ok(())
    }

    fn update_document(&mut self, path: PathBuf, text: String) -> Result<()> {
        let previous = self.documents.get(&path);
        if previous == Some(&text) {
            return Ok(());
        }
        let file_uri = uri(&path)?;
        self.document_version += 1;
        let version = self.document_version;
        if previous.is_some() {
            self.notify("textDocument/didChange",
                json!({"textDocument":{"uri":file_uri,"version":version},"contentChanges":[{"text":text}]}))?;
        } else {
            let language = if path.extension().is_some_and(|s| s == "c") {
                "c"
            } else {
                "cpp"
            };
            self.notify("textDocument/didOpen",
                json!({"textDocument":{"uri":file_uri,"languageId":language,"version":version,"text":text}}))?;
        }
        self.documents.insert(path, text);
        Ok(())
    }

    fn request(&mut self, request: Request) -> Result<Value> {
        self.synchronize(request.documents, &request.path)?;
        if request.method == "semanticTokens" {
            let legend = self
                .semantic_legend
                .clone()
                .ok_or("此版本的 clangd 不支持完整语义标记。")?;
            let tokens = self.call(
                "textDocument/semanticTokens/full",
                json!({"textDocument":{"uri":uri(&request.path)?}}),
            )?;
            let data = if tokens.is_null() {
                json!([])
            } else {
                tokens
                    .get("data")
                    .cloned()
                    .ok_or("clangd 返回了无效的语义标记。")?
            };
            return Ok(json!({"legend":legend,"data":data}));
        }
        self.definition(&request.path, request.line, request.column)
    }

    fn definition(&mut self, path: &Path, line: usize, column: usize) -> Result<Value> {
        let found = self.call(
            "textDocument/definition",
            json!({"textDocument":{"uri":uri(path)?},
            "position":{"line":line,"character":column}}),
        )?;
        let Some(location) = found
            .as_array()
            .and_then(|a| a.first())
            .or_else(|| found.as_object().map(|_| &found))
        else {
            return Ok(Value::Null);
        };
        let file = location
            .get("uri")
            .or_else(|| location.get("targetUri"))
            .and_then(Value::as_str)
            .ok_or("定义缺少文件地址。")?;
        let position = location
            .pointer("/range/start")
            .or_else(|| location.pointer("/targetSelectionRange/start"))
            .ok_or("定义缺少行列。")?;
        let path = Url::parse(file)
            .map_err(|e| e.to_string())?
            .to_file_path()
            .map_err(|_| "当前位置不是本地文件。")?;
        Ok(json!({"path":path,"line":position["line"],"column":position["character"]}))
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        if let Err(e) = self.child.kill() {
            eprintln!("关闭 clangd：{e}");
        }
        if let Err(e) = self.child.wait() {
            eprintln!("回收 clangd：{e}");
        }
    }
}
