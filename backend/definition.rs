use super::{Request, Result, absolute, decode, read_bytes, write_message};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use url::Url;

#[derive(Clone, Default, PartialEq, Eq, Deserialize, Serialize)]
pub struct CompilationOptions {
    database: Option<PathBuf>,
    #[serde(skip_serializing)]
    clangd: Option<PathBuf>,
    #[serde(default)]
    generation: u64,
}

#[derive(Deserialize)]
pub struct HintRange {
    start: usize,
    end: usize,
    revision: u64,
}

#[derive(Default)]
struct CompilationLog {
    databases: BTreeSet<String>,
    commands: HashMap<String, CompilationCommand>,
    diagnostics: HashMap<String, DocumentDiagnostics>,
    index_progress: Option<Value>,
}

#[derive(Debug, PartialEq, Eq)]
enum CompilationCommand {
    Database,
    Inferred(String),
    Fallback,
}

#[derive(Serialize)]
struct MissingHeader {
    line: u64,
    message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Diagnostic {
    line: u64,
    column: u64,
    end_line: u64,
    end_column: u64,
    severity: u64,
    message: String,
    code: Option<String>,
}

impl Diagnostic {
    fn from_lsp(value: &Value) -> Option<Self> {
        Some(Self {
            line: value.pointer("/range/start/line")?.as_u64()?,
            column: value.pointer("/range/start/character")?.as_u64()?,
            end_line: value.pointer("/range/end/line")?.as_u64()?,
            end_column: value.pointer("/range/end/character")?.as_u64()?,
            severity: value.get("severity").and_then(Value::as_u64).unwrap_or(1),
            message: value.get("message")?.as_str()?.to_owned(),
            code: value.get("code").and_then(Value::as_str).map(str::to_owned),
        })
    }

    fn missing_header(&self) -> Option<MissingHeader> {
        matches!(
            self.code.as_deref(),
            Some("pp_file_not_found" | "err_pp_file_not_found" | "file_not_found")
        )
        .then(|| MissingHeader {
            line: self.line,
            message: self.message.clone(),
        })
    }
}

struct DocumentDiagnostics {
    path: PathBuf,
    version: u64,
    revision: Option<u64>,
    items: Option<Vec<Diagnostic>>,
    raw_items: Vec<Value>,
}

impl DocumentDiagnostics {
    fn publish(&self, compilation: &CompilationOptions) {
        if let (Some(revision), Some(items)) = (self.revision, &self.items)
            && let Err(error) = write_message(&json!({
                "event": "diagnostics", "path": self.path,
                "compilation": compilation, "revision": revision, "items": items,
            }))
        {
            eprintln!("发送语言服务诊断：{error}");
        }
    }
}

struct OpenDocument {
    text: String,
    version: u64,
}

fn log_path_key(path: &str) -> String {
    if cfg!(windows) {
        path.replace('\\', "/").to_ascii_lowercase()
    } else {
        path.to_owned()
    }
}

impl CompilationLog {
    fn record_diagnostics(&mut self, message: &Value, compilation: &CompilationOptions) -> bool {
        let Some(params) = message.get("params") else {
            return false;
        };
        let Some(path) = params
            .get("uri")
            .and_then(Value::as_str)
            .and_then(|uri| Url::parse(uri).ok())
            .and_then(|uri| uri.to_file_path().ok())
        else {
            return false;
        };
        let Some(document) = self
            .diagnostics
            .get_mut(&log_path_key(&path.to_string_lossy()))
        else {
            return false;
        };
        if params
            .get("version")
            .and_then(Value::as_u64)
            .is_some_and(|version| version != document.version)
        {
            return false;
        }
        let Some(items) = params.get("diagnostics").and_then(Value::as_array) else {
            return false;
        };
        document.items = Some(items.iter().filter_map(Diagnostic::from_lsp).collect());
        document.raw_items.clone_from(items);
        document.publish(compilation);
        true
    }

    fn record(&mut self, line: &str) -> bool {
        let Some(message) = line.split_once("] ").map(|(_, message)| message) else {
            return false;
        };
        if let Some(path) = message.strip_prefix("Loaded compilation database from ") {
            return self.databases.insert(path.trim().to_owned());
        }
        if let Some((path, command)) = message
            .strip_prefix("ASTWorker building file ")
            .and_then(|line| line.split_once(" with command"))
            .and_then(|(prefix, command)| {
                prefix
                    .rsplit_once(" version ")
                    .map(|(path, _)| (path, command.trim()))
            })
        {
            let command = if command.starts_with("clangd fallback") {
                CompilationCommand::Fallback
            } else if let Some(source) = command.strip_prefix("inferred from ") {
                CompilationCommand::Inferred(source.trim_end_matches(':').trim_end().to_owned())
            } else {
                CompilationCommand::Database
            };
            self.commands.insert(log_path_key(path), command);
            return true;
        }
        if let Some(path) = message.strip_prefix("Failed to find compilation database for ") {
            self.commands
                .insert(log_path_key(path.trim()), CompilationCommand::Fallback);
            return true;
        }
        false
    }
}

type CompilationObserver = Arc<(Mutex<CompilationLog>, Condvar)>;

fn should_log_clangd_error(line: &str, unresolved_includes: &mut BTreeSet<String>) -> bool {
    let Some((_, message)) = line
        .strip_prefix("E[")
        .and_then(|line| line.split_once("] "))
    else {
        return false;
    };
    let message = message.trim_end();
    if !message
        .starts_with("IncludeCleaner: Failed to get an entry for resolved path '' from include ")
    {
        return true;
    }
    // AUTOSAR headers can be included many times per translation unit.
    if unresolved_includes.contains(message) {
        return false;
    }
    if unresolved_includes.len() < 128 {
        unresolved_includes.insert(message.to_owned());
    }
    true
}

const REFERENCE_LIMIT: usize = 2000;
const REFERENCE_PREVIEW_BUDGET: u64 = 16 * 1024 * 1024;
const REFERENCE_PREVIEW_FILE_LIMIT: u64 = 2 * 1024 * 1024;

#[derive(Default)]
pub struct Service {
    editor: Option<Client>,
    indexes: HashMap<PathBuf, Client>,
}

impl Service {
    pub fn request(&mut self, root: PathBuf, request: Request) -> Result<Value> {
        if request.method == "inlayHints" {
            // Scrolling must not start a second server or resynchronize all open files.
            let client = self
                .indexes
                .get_mut(&root)
                .filter(|client| client.compilation == request.compilation)
                .or_else(|| {
                    self.editor.as_mut().filter(|client| {
                        client.root == root && client.compilation == request.compilation
                    })
                });
            return match client {
                Some(client) => client.inlay_hints(&request),
                None => Ok(Value::Null),
            };
        }
        match request.method.as_str() {
            "stopIndexing" => {
                self.indexes.remove(&root);
                return Ok(Value::Null);
            }
            "indexProgress" => {
                return self
                    .indexes
                    .get_mut(&root)
                    .filter(|client| client.compilation == request.compilation)
                    .ok_or("当前编译配置的后台索引已停止。".into())
                    .and_then(|client| client.index_status());
            }
            "indexCompilation" => {
                if self
                    .indexes
                    .get(&root)
                    .is_none_or(|client| client.compilation != request.compilation)
                {
                    let mut client = Client::start(root.clone(), request.compilation)?;
                    client.warm_index(request.path)?;
                    self.indexes.insert(root.clone(), client);
                    if self
                        .editor
                        .as_ref()
                        .is_some_and(|client| client.root == root)
                    {
                        self.editor = None;
                    }
                }
                return self
                    .indexes
                    .get_mut(&root)
                    .ok_or("语言服务尚未启动。".into())
                    .and_then(|client| client.index_status());
            }
            _ => {}
        }
        if let Some(client) = self.indexes.get_mut(&root)
            && client.compilation == request.compilation
        {
            return client.request(request);
        }
        if self
            .editor
            .as_ref()
            .is_none_or(|client| client.root != root || client.compilation != request.compilation)
        {
            self.editor = Some(Client::start(root, request.compilation.clone())?);
        }
        let result = self
            .editor
            .as_mut()
            .ok_or("语言服务尚未启动。")?
            .request(request);
        if result.is_err() {
            self.editor = None;
        }
        result
    }

    pub fn retain_roots(&mut self, roots: &[PathBuf]) {
        self.indexes.retain(|root, _| roots.contains(root));
    }

    pub fn close(&mut self, path: &Path) -> Result<()> {
        for client in self.editor.iter_mut().chain(self.indexes.values_mut()) {
            if client.documents.contains_key(path) {
                client.close(path)?;
            }
        }
        Ok(())
    }

    pub fn saved(&mut self, path: PathBuf, text: String) -> Result<()> {
        for client in self.editor.iter_mut().chain(self.indexes.values_mut()) {
            if client.documents.contains_key(&path) {
                let file_uri = uri(&path)?;
                client.update_document(path.clone(), text.clone(), None)?;
                client.notify(
                    "textDocument/didSave",
                    json!({"textDocument":{"uri":file_uri}}),
                )?;
            }
        }
        Ok(())
    }
}

struct Client {
    child: Child,
    symbol_index_checked: bool,
    input: ChildStdin,
    messages: Receiver<Result<Value>>,
    root: PathBuf,
    documents: HashMap<PathBuf, OpenDocument>,
    serial: u64,
    document_version: u64,
    semantic_legend: Option<Value>,
    supports_inlay_hints: bool,
    compilation: CompilationOptions,
    compilation_observer: CompilationObserver,
}

fn workspace_edits(edit: &Value) -> Result<Value> {
    fn file(uri: &str, edits: &Value) -> Result<Value> {
        let path = Url::parse(uri)
            .ok()
            .and_then(|uri| uri.to_file_path().ok())
            .ok_or("语言服务返回了无效的文件路径。")?;
        if !edits.is_array() {
            return Err("语言服务返回了无效的文本编辑。".into());
        }
        Ok(json!({"path":path,"edits":edits}))
    }

    let mut files = Vec::new();
    if let Some(changes) = edit.get("documentChanges").and_then(Value::as_array) {
        for change in changes {
            let uri = change
                .pointer("/textDocument/uri")
                .and_then(Value::as_str)
                .ok_or("当前操作只支持修改已有文本文件。")?;
            files.push(file(uri, &change["edits"])?);
        }
    } else if let Some(changes) = edit.get("changes").and_then(Value::as_object) {
        for (uri, edits) in changes {
            files.push(file(uri, edits)?);
        }
    }
    Ok(Value::Array(files))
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
    fn start(root: PathBuf, compilation: CompilationOptions) -> Result<Self> {
        let executable = compilation
            .clangd
            .clone()
            .or_else(|| std::env::var_os("CHERT_CLANGD").map(PathBuf::from))
            .unwrap_or_else(|| "clangd".into());
        let mut command = Command::new(executable);
        command
            .current_dir(&root)
            .args(["--background-index", "--log=info"])
            .arg(format!("--limit-references={}", REFERENCE_LIMIT + 1));
        if let Some(file) = &compilation.database {
            if !file.is_absolute()
                || file
                    .file_name()
                    .is_none_or(|name| name != "compile_commands.json")
                || !file.is_file()
            {
                return Err(
                    "找不到所选的 compile_commands.json，请重新选择或使用自动查找。".into(),
                );
            }
            let directory = file.parent().ok_or("无法确定编译数据库目录。")?;
            command.arg(format!("--compile-commands-dir={}", directory.display()));
        } else if let Some(database) = std::env::var_os("CHERT_CLANGD_COMPILE_COMMANDS") {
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
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("无法启动 clangd，请在设置的 C/C++ 工具链中选择 clangd。{e}"))?;
        let stdout = child.stdout.take().ok_or("无法读取 clangd 输出。")?;
        let input = child.stdin.take().ok_or("无法连接 clangd 输入。")?;
        let stderr = child.stderr.take().ok_or("无法读取 clangd 日志。")?;
        let compilation_observer: CompilationObserver = Arc::default();
        std::thread::spawn({
            let compilation_observer = compilation_observer.clone();
            move || {
                let (log, signal) = compilation_observer.as_ref();
                let mut reader = BufReader::new(stderr);
                let mut unresolved_includes = BTreeSet::new();
                let mut bytes = Vec::new();
                loop {
                    bytes.clear();
                    match reader.read_until(b'\n', &mut bytes) {
                        Ok(0) => break,
                        Ok(_) => {
                            let line = String::from_utf8_lossy(&bytes);
                            if let Ok(mut log) = log.lock()
                                && log.record(line.trim_end())
                            {
                                signal.notify_all();
                            }
                            if should_log_clangd_error(&line, &mut unresolved_includes) {
                                eprint!("{line}");
                            }
                        }
                        Err(error) => {
                            eprintln!("读取 clangd 日志：{error}");
                            break;
                        }
                    }
                }
            }
        });
        let (sender, messages) = mpsc::channel();
        std::thread::spawn({
            let compilation = compilation.clone();
            let compilation_observer = compilation_observer.clone();
            move || {
                let (log, signal) = compilation_observer.as_ref();
                let mut reader = BufReader::new(stdout);
                loop {
                    let result = read_message(&mut reader);
                    if let Ok(message) = &result
                        && message.get("method").and_then(Value::as_str)
                            == Some("textDocument/publishDiagnostics")
                    {
                        if let Ok(mut log) = log.lock()
                            && log.record_diagnostics(message, &compilation)
                        {
                            signal.notify_all();
                        }
                        continue;
                    }
                    if let Ok(message) = &result
                        && message.get("method").and_then(Value::as_str) == Some("$/progress")
                    {
                        let index = message
                            .pointer("/params/token")
                            .and_then(Value::as_str)
                            .is_some_and(|token| token == "backgroundIndexProgress");
                        if index && let Ok(mut log) = log.lock() {
                            log.index_progress = message.pointer("/params/value").cloned();
                            signal.notify_all();
                        }
                        continue;
                    }
                    let finished = result.is_err();
                    if sender.send(result).is_err() || finished {
                        break;
                    }
                }
            }
        });
        let root_uri = uri(&root)?;
        let mut client = Self {
            child,
            symbol_index_checked: false,
            input,
            messages,
            root,
            documents: HashMap::new(),
            serial: 0,
            document_version: 0,
            semantic_legend: None,
            supports_inlay_hints: false,
            compilation,
            compilation_observer,
        };
        let initialized = client.call(
            "initialize",
            json!({
                "processId": std::process::id(),
                "rootUri": root_uri,
                "capabilities": {
                    "general": {"positionEncodings": ["utf-16"]},
                    "window": {"workDoneProgress": true, "implicitWorkDoneProgressCreate": true},
                    "workspace": {"workspaceEdit": {"documentChanges": true}},
                    "textDocument": {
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
        client.supports_inlay_hints = initialized
            .pointer("/capabilities/inlayHintProvider")
            .is_some_and(|value| value == true || value.is_object());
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
                if response.get("method").and_then(Value::as_str)
                    == Some("window/workDoneProgress/create")
                {
                    self.write(json!({"jsonrpc":"2.0","id":remote_id,"result":null}))?;
                } else {
                    self.write(json!({"jsonrpc":"2.0","id":remote_id,"error":{"code":-32601,"message":"Method not supported"}}))?;
                }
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
        if let Ok(mut log) = self.compilation_observer.0.lock() {
            log.diagnostics
                .remove(&log_path_key(&path.to_string_lossy()));
        }
        Ok(())
    }

    fn warm_index(&mut self, path: PathBuf) -> Result<()> {
        // An empty overlay hides this translation unit’s own symbols from the dynamic index.
        let bytes = read_bytes(&path)?;
        let text = String::from_utf8_lossy(&bytes).into_owned();
        self.update_document(path.clone(), text, None)?;
        // This request lets clangd load the selected database and queues the background work.
        self.call(
            "textDocument/documentSymbol",
            json!({"textDocument":{"uri":uri(&path)?}}),
        )?;
        self.close(&path)
    }

    fn index_status(&mut self) -> Result<Value> {
        if let Some(status) = self.child.try_wait().map_err(|error| error.to_string())? {
            return Err(format!("clangd 已退出。{status}"));
        }
        let log = self
            .compilation_observer
            .0
            .lock()
            .map_err(|error| error.to_string())?;
        let status = match log
            .index_progress
            .as_ref()
            .and_then(|progress| progress.get("kind"))
            .and_then(Value::as_str)
        {
            Some("end") => "complete",
            Some("begin" | "report") => "indexing",
            _ if !log.databases.is_empty() => "started",
            _ => "waiting",
        };
        Ok(json!({
            "status": status,
            "percentage": log.index_progress.as_ref().and_then(|progress| progress.get("percentage")),
            "files": log.databases,
        }))
    }

    fn synchronize(
        &mut self,
        documents: HashMap<PathBuf, String>,
        revisions: &HashMap<PathBuf, u64>,
        target: &Path,
    ) -> Result<()> {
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
            let revision = revisions.get(&path).copied();
            self.update_document(path, text, revision)?;
        }
        Ok(())
    }

    fn update_document(
        &mut self,
        path: PathBuf,
        text: String,
        revision: Option<u64>,
    ) -> Result<()> {
        let previous = self.documents.get(&path);
        let key = log_path_key(&path.to_string_lossy());
        if previous.is_some_and(|previous| previous.text == text) {
            if let Some(revision) = revision
                && let Ok(mut log) = self.compilation_observer.0.lock()
                && let Some(document) = log.diagnostics.get_mut(&key)
                && document.revision != Some(revision)
            {
                document.revision = Some(revision);
                document.publish(&self.compilation);
            }
            return Ok(());
        }
        let file_uri = uri(&path)?;
        self.document_version += 1;
        let version = self.document_version;
        if let Ok(mut log) = self.compilation_observer.0.lock() {
            log.diagnostics.insert(
                key,
                DocumentDiagnostics {
                    path: path.clone(),
                    version,
                    revision,
                    items: None,
                    raw_items: Vec::new(),
                },
            );
        }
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
        self.documents.insert(path, OpenDocument { text, version });
        Ok(())
    }

    fn inlay_hints(&mut self, request: &Request) -> Result<Value> {
        if !self.supports_inlay_hints {
            return Err("当前 clangd 不支持行内提示，请在 C/C++ 设置中更换版本。".into());
        }
        let range = request.hint_range.as_ref().ok_or("缺少行内提示范围。")?;
        if range.end <= range.start || range.end - range.start > 1000 {
            return Err("无效的行内提示范围。".into());
        }
        let key = log_path_key(&request.path.to_string_lossy());
        let revision = self
            .compilation_observer
            .0
            .lock()
            .map_err(|error| error.to_string())?
            .diagnostics
            .get(&key)
            .and_then(|doc| doc.revision);
        if revision != Some(range.revision) {
            return Ok(Value::Null);
        }
        self.call(
            "textDocument/inlayHint",
            json!({
                "textDocument": {"uri":uri(&request.path)?},
                "range":{"start":{"line":range.start,"character":0},
                         "end":{"line":range.end,"character":0}}
            }),
        )
    }

    fn request(&mut self, mut request: Request) -> Result<Value> {
        if request.method == "workspaceSymbols" {
            return self.workspace_symbols(&request);
        }
        self.synchronize(
            std::mem::take(&mut request.documents),
            &request.diagnostic_revisions,
            &request.path,
        )?;
        if request.method == "compilationStatus" {
            // Hover waits for the current AST without computing semantic decorations.
            self.symbol_request("textDocument/hover", &request)?;
            return Ok(json!({"compilation": self.compilation_status(&request.path)}));
        }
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
            return Ok(json!({
                "legend": legend,
                "data": data,
                "compilation": self.compilation_status(&request.path),
            }));
        }
        match request.method.as_str() {
            "definition" => self.definition(&request),
            "implementation" => {
                let result = self.symbol_request("textDocument/implementation", &request)?;
                Ok(json!(
                    symbol_locations(&result)
                        .into_iter()
                        .filter(|location| location.in_workspace(&request.navigation_roots))
                        .collect::<Vec<_>>()
                ))
            }
            "hover" => self.symbol_request("textDocument/hover", &request),
            "references" => self.references(&request),
            "completion" => {
                let reply = self.symbol_request("textDocument/completion", &request)?;
                let items = reply.as_array().or_else(|| reply["items"].as_array());
                if request.header_completion
                    && items.is_none_or(|entries| {
                        !entries
                            .iter()
                            .any(|item| matches!(item["kind"].as_u64(), Some(17 | 19)))
                    })
                {
                    // clangd may use the previous preamble immediately after inserting an include.
                    self.call(
                        "textDocument/documentSymbol",
                        json!({"textDocument":{"uri":uri(&request.path)?}}),
                    )?;
                    return self.symbol_request("textDocument/completion", &request);
                }
                Ok(reply)
            }
            "signatureHelp" => self.symbol_request("textDocument/signatureHelp", &request),
            "prepareRename" => match self.symbol_request("textDocument/prepareRename", &request) {
                Err(error) if error.ends_with("there is no symbol at the given location") => {
                    Ok(Value::Null)
                }
                result => result,
            },
            "renameSymbol" => {
                let edit = self.symbol_request("textDocument/rename", &request)?;
                workspace_edits(&edit)
            }
            "codeActions" => self.code_actions(&request),
            _ => Err("不支持此语言服务操作。".into()),
        }
    }

    fn compilation_status(&self, path: &Path) -> Value {
        let key = log_path_key(&path.to_string_lossy());
        let version = self.documents.get(path).map(|document| document.version);
        let current_diagnostics = |diagnostics: &DocumentDiagnostics| {
            Some(diagnostics.version) == version && diagnostics.items.is_some()
        };
        let (log, signal) = self.compilation_observer.as_ref();
        let Ok(log) = log.lock() else {
            return json!({"files":[],"status":"unknown"});
        };
        // Compilation logs and diagnostics may arrive on either stream after the AST response.
        let Ok((log, _)) = signal.wait_timeout_while(log, Duration::from_millis(180), |log| {
            !log.commands.contains_key(&key)
                || !log.diagnostics.get(&key).is_some_and(current_diagnostics)
        }) else {
            return json!({"files":[],"status":"unknown"});
        };
        let missing = log
            .diagnostics
            .get(&key)
            .filter(|diagnostics| current_diagnostics(diagnostics))
            .and_then(|diagnostics| diagnostics.items.as_ref())
            .into_iter()
            .flatten()
            .filter_map(Diagnostic::missing_header)
            .collect::<Vec<_>>();
        let command = log.commands.get(&key);
        let inferred_from = match command {
            Some(CompilationCommand::Inferred(source)) => Some(source),
            _ => None,
        };
        match command {
            Some(CompilationCommand::Fallback) => {
                json!({"files":[],"status":"fallback","missingHeaders":missing})
            }
            Some(_) if !log.databases.is_empty() => json!({
                "files": log.databases, "status": "loaded",
                "missingHeaders": missing, "inferredFrom": inferred_from,
            }),
            _ => json!({
                "files": [], "status": "unknown",
                "missingHeaders": missing, "inferredFrom": inferred_from,
            }),
        }
    }

    fn symbol_request(&mut self, method: &str, request: &Request) -> Result<Value> {
        let mut params = json!({
            "textDocument":{"uri":uri(&request.path)?},
            "position":{"line":request.line,"character":request.column}
        });
        match method {
            "textDocument/references" => params["context"] = json!({"includeDeclaration":true}),
            "textDocument/rename" => params["newName"] = request.language_edit.clone(),
            "textDocument/completion" => {
                params["context"] = match request.trigger_character {
                    Some(character @ ('.' | '>' | ':' | '"' | '<' | '/')) => {
                        json!({"triggerKind":2,"triggerCharacter":character})
                    }
                    _ => json!({"triggerKind":1}),
                };
            }
            _ => {}
        }
        self.call(method, params)
    }

    fn code_actions(&mut self, request: &Request) -> Result<Value> {
        let start = (request.line as u64, request.column as u64);
        let end = (
            request.language_edit["endLine"].as_u64().unwrap_or(start.0),
            request.language_edit["endColumn"]
                .as_u64()
                .unwrap_or(start.1),
        );
        let range = json!({
            "start":{"line":start.0,"character":start.1},
            "end":{"line":end.0,"character":end.1},
        });
        let diagnostics = self
            .compilation_observer
            .0
            .lock()
            .ok()
            .and_then(|log| {
                let key = log_path_key(&request.path.to_string_lossy());
                let document = log.diagnostics.get(&key)?;
                Some(
                    document
                        .raw_items
                        .iter()
                        .filter(|item| {
                            Diagnostic::from_lsp(item).is_some_and(|item| {
                                (item.line, item.column) == start
                                    && (item.end_line, item.end_column) == end
                                    && request.language_edit["message"].as_str()
                                        == Some(item.message.as_str())
                                    && request.language_edit["code"].as_str()
                                        == item.code.as_deref()
                            })
                        })
                        .cloned()
                        .collect::<Vec<_>>(),
                )
            })
            .unwrap_or_default();
        let result = self.call(
            "textDocument/codeAction",
            json!({
                "textDocument":{"uri":uri(&request.path)?},
                "range":range,
                "context":{"diagnostics":diagnostics,"only":["quickfix"]},
            }),
        )?;
        let actions = result
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|action| {
                if action.get("disabled").is_some() || action.get("command").is_some() {
                    return None;
                }
                let title = action.get("title")?.as_str()?;
                let edits = workspace_edits(action.get("edit")?).ok()?;
                Some(json!({"title":title,"files":edits}))
            })
            .collect::<Vec<_>>();
        Ok(json!(actions))
    }

    fn references(&mut self, request: &Request) -> Result<Value> {
        let found = self.symbol_request("textDocument/references", request)?;
        let reported = found.as_array().map_or(0, Vec::len);
        let mut locations = symbol_locations(&found);
        locations.retain(|location| location.in_workspace(&request.navigation_roots));
        locations.sort_by(|left, right| {
            (left.path != request.path, left).cmp(&(right.path != request.path, right))
        });
        let truncated = reported > REFERENCE_LIMIT || locations.len() > REFERENCE_LIMIT;
        locations.truncate(REFERENCE_LIMIT);
        let mut references = Vec::with_capacity(locations.len());
        let mut preview_budget = REFERENCE_PREVIEW_BUDGET;
        for file_locations in locations.chunk_by(|left, right| left.path == right.path) {
            let Some(first) = file_locations.first() else {
                continue;
            };
            let contents = self
                .documents
                .get(&first.path)
                .map(|document| document.text.as_str());
            let disk = if contents.is_none() {
                reference_preview_bytes(&first.path, &request.navigation_roots, &mut preview_budget)
            } else {
                None
            };
            let contents = contents.or_else(|| {
                disk.as_deref()
                    .and_then(|bytes| decode(bytes).ok().map(|(text, _, _)| text))
            });
            let mut lines = contents.unwrap_or_default().lines();
            let mut next_line = 0;
            let mut current_line = Vec::new();
            for location in file_locations {
                let line = location.line as usize;
                if line >= next_line {
                    current_line = lines
                        .nth(line - next_line)
                        .unwrap_or_default()
                        .encode_utf16()
                        .collect();
                    next_line = line.saturating_add(1);
                }
                let preview = location.preview(&current_line);
                references.push(json!({
                    "path": location.path,
                    "line": location.line,
                    "column": location.column,
                    "preview": preview,
                }));
            }
        }
        let indexing = self.compilation_observer.0.lock().ok().is_some_and(|log| {
            matches!(
                log.index_progress
                    .as_ref()
                    .and_then(|progress| progress.get("kind"))
                    .and_then(Value::as_str),
                Some("begin" | "report")
            )
        });
        Ok(json!({"locations": references, "truncated": truncated, "indexing": indexing}))
    }

    fn workspace_symbols(&mut self, request: &Request) -> Result<Value> {
        let query = request.text.trim();
        if query.is_empty() {
            return Ok(json!({"rows": [], "indexing": false}));
        }
        if !self.symbol_index_checked {
            if self.documents.is_empty() && self.index_status()?["status"] == "waiting" {
                let database = self.compilation.database.clone().or_else(|| {
                    ["compile_commands.json", "build/compile_commands.json"]
                        .iter()
                        .map(|name| self.root.join(name))
                        .find(|path| path.is_file())
                });
                if let Some(database) = database {
                    // With only the project open, clangd first needs a real translation unit to discover the database.
                    let bytes = read_bytes(&database)?;
                    let commands: Vec<Value> = serde_json::from_slice(&bytes)
                        .map_err(|e| format!("无法读取编译数据库。{e}"))?;
                    let base = database.parent().unwrap_or(&self.root);
                    let source = commands
                        .iter()
                        .filter_map(|command| {
                            let directory = base.join(command["directory"].as_str()?);
                            absolute(&directory.join(command["file"].as_str()?)).ok()
                        })
                        .find(|file| file.starts_with(&self.root) && supports(file));
                    if let Some(path) = source {
                        self.warm_index(path)?;
                    }
                }
            }
            self.symbol_index_checked = true;
        }
        let reply = self.call("workspace/symbol", json!({"query":query}))?;
        let mut seen = BTreeSet::new();
        let rows: Vec<_> = reply
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| {
                let location = document_location(&item["location"])?;
                let name = item["name"].as_str()?;
                if !location.in_workspace(&request.navigation_roots)
                    || !seen.insert((location.path.clone(), location.line, location.column, name))
                {
                    return None;
                }
                Some(
                    json!({"name":name, "kind":item["kind"], "scope":item["containerName"],
                "path":location.path, "line":location.line, "column":location.column}),
                )
            })
            .collect();
        let status = self.index_status()?;
        Ok(
            json!({"rows":rows, "indexing":matches!(status["status"].as_str(), Some("started" | "indexing"))}),
        )
    }

    fn definition(&mut self, request: &Request) -> Result<Value> {
        let found = self.symbol_request("textDocument/definition", request)?;
        let locations = symbol_locations(&found);
        let available: Vec<_> = locations
            .iter()
            .filter(|location| location.in_workspace(&request.navigation_roots))
            .collect();
        let Some(primary) = available.first().copied().or_else(|| locations.first()) else {
            return Ok(Value::Null);
        };
        Ok(
            json!({"path":primary.path,"line":primary.line,"column":primary.column,"locations":available}),
        )
    }
}

#[derive(PartialEq, Eq, PartialOrd, Ord, Serialize)]
struct SymbolLocation {
    path: PathBuf,
    line: u32,
    column: u32,
    #[serde(skip)]
    end_column: Option<u32>,
}

impl SymbolLocation {
    fn in_workspace(&self, roots: &[PathBuf]) -> bool {
        roots.iter().any(|root| self.path.starts_with(root))
            || (cfg!(windows)
                && roots.iter().any(|root| {
                    let root = log_path_key(&root.to_string_lossy());
                    log_path_key(&self.path.to_string_lossy())
                        .strip_prefix(root.trim_end_matches('/'))
                        .is_some_and(|rest| rest.starts_with('/'))
                }))
    }

    fn preview(&self, line: &[u16]) -> Option<Value> {
        let start = self.column as usize;
        if start >= line.len() {
            return None;
        }
        let end = (self.end_column.unwrap_or(self.column.saturating_add(1)) as usize)
            .clamp(start + 1, line.len());
        let first = start.saturating_sub(64);
        let last = line.len().min(end + 100);
        let prefix = if first > 0 { "…" } else { "" };
        let suffix = if last < line.len() { "…" } else { "" };
        Some(json!({
            "before": format!("{prefix}{}", String::from_utf16_lossy(&line[first..start])),
            "match": String::from_utf16_lossy(&line[start..end]),
            "after": format!("{}{suffix}", String::from_utf16_lossy(&line[end..last])),
        }))
    }
}

fn symbol_locations(reply: &Value) -> Vec<SymbolLocation> {
    let items = reply
        .as_array()
        .map(Vec::as_slice)
        .or_else(|| reply.is_object().then(|| std::slice::from_ref(reply)))
        .unwrap_or_default();
    let mut seen = BTreeSet::new();
    items
        .iter()
        .filter_map(document_location)
        .filter(|location| {
            seen.insert((
                log_path_key(&location.path.to_string_lossy()),
                location.line,
                location.column,
            ))
        })
        .collect()
}

fn reference_preview_bytes(path: &Path, roots: &[PathBuf], budget: &mut u64) -> Option<Vec<u8>> {
    let path = absolute(path).ok()?;
    if !roots.iter().any(|root| path.starts_with(root)) {
        return None;
    }
    let metadata = std::fs::metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > (*budget).min(REFERENCE_PREVIEW_FILE_LIMIT) {
        return None;
    }
    let bytes = read_bytes(&path).ok()?;
    *budget = budget.saturating_sub(bytes.len() as u64);
    Some(bytes)
}

fn document_location(location: &Value) -> Option<SymbolLocation> {
    let file = location
        .get("uri")
        .or_else(|| location.get("targetUri"))?
        .as_str()?;
    let path = Url::parse(file).ok()?.to_file_path().ok()?;
    let range = location
        .get("targetSelectionRange")
        .or_else(|| location.get("range"))?;
    let line = u32::try_from(range.pointer("/start/line")?.as_u64()?).ok()?;
    let column = u32::try_from(range.pointer("/start/character")?.as_u64()?).ok()?;
    let end_column = (range.pointer("/end/line")?.as_u64()? == u64::from(line))
        .then(|| {
            range
                .pointer("/end/character")?
                .as_u64()
                .and_then(|column| u32::try_from(column).ok())
        })
        .flatten();
    Some(SymbolLocation {
        path,
        line,
        column,
        end_column,
    })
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
