mod clangd;

use crate::{
    Request, Result, absolute, decode,
    lsp::{Connection, uri},
    read_bytes, write_message,
};
pub use clangd::CompilationOptions;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use url::Url;

#[derive(Clone, Default, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Server {
    #[default]
    Clangd,
    Standard {
        id: String,
        executable: PathBuf,
        #[serde(default)]
        cargo: Option<PathBuf>,
        #[serde(default)]
        rustfmt: Option<PathBuf>,
        #[serde(default, rename = "electronNode")]
        electron_node: bool,
        #[serde(default)]
        arguments: Vec<String>,
        languages: HashMap<String, String>,
        #[serde(default, rename = "initializationOptions")]
        initialization_options: Value,
        #[serde(default)]
        settings: Value,
    },
}

fn rust_sysroot(root: &Path, cargo: Option<&Path>) -> Option<PathBuf> {
    let compiler = cargo
        .and_then(Path::parent)
        .map(|directory| directory.join(format!("rustc{}", std::env::consts::EXE_SUFFIX)))
        .filter(|path| path.is_file())
        .unwrap_or_else(|| PathBuf::from("rustc"));
    let mut probe = Command::new(compiler);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        probe.creation_flags(0x08000000);
    }
    let output = probe
        .current_dir(root)
        .env("RUSTUP_AUTO_INSTALL", "0")
        .args(["--print", "sysroot"])
        .output()
        .ok()?;
    let path = PathBuf::from(std::str::from_utf8(&output.stdout).ok()?.trim());
    (output.status.success() && path.is_absolute()).then_some(path)
}

impl Server {
    pub fn id(&self) -> &str {
        match self {
            Self::Clangd => "clangd",
            Self::Standard { id, .. } => id,
        }
    }

    pub fn language(&self, path: &Path) -> Option<&str> {
        match self {
            Self::Clangd => clangd::language(path),
            Self::Standard { languages, .. } => languages
                .get(&path.extension()?.to_str()?.to_ascii_lowercase())
                .map(String::as_str),
        }
    }

    pub fn validate(&self) -> Result<()> {
        if let Self::Standard {
            id,
            executable,
            languages,
            ..
        } = self
            && (id.trim().is_empty()
                || id == "clangd"
                || !executable.is_absolute()
                || languages.is_empty()
                || languages
                    .values()
                    .any(|language| language.trim().is_empty()))
        {
            return Err("无效的语言服务配置。".into());
        }
        Ok(())
    }

    fn launch(
        &self,
        root: &Path,
        compilation: &CompilationOptions,
    ) -> Result<(Command, Value, Value)> {
        match self {
            Self::Clangd => Ok((clangd::command(compilation)?, Value::Null, Value::Null)),
            Self::Standard {
                executable,
                cargo,
                rustfmt,
                electron_node,
                arguments,
                initialization_options,
                settings,
                ..
            } => {
                let mut command = Command::new(executable);
                if *electron_node {
                    command.env("ELECTRON_RUN_AS_NODE", "1");
                }
                command.env_remove("NODE_OPTIONS").env_remove("NODE_PATH");
                command.args(arguments);
                if self.id() == "rust-analyzer" {
                    command
                        .env("RUSTUP_AUTO_INSTALL", "0")
                        .env("CARGO_NET_OFFLINE", "true");
                    if let Some(path) = cargo {
                        command.env("CARGO", path);
                    }
                    if let Some(path) = rustfmt {
                        command.env("RUSTFMT", path);
                    }
                    let mut options = initialization_options.clone();
                    // Auto-discovery can install rust-src via rustup. An explicit sysroot
                    // lets the server use existing sources without changing the toolchain.
                    options["cargo"]["sysroot"] = json!(rust_sysroot(root, cargo.as_deref()));
                    return Ok((command, options.clone(), json!({"rust-analyzer":options})));
                }
                Ok((command, initialization_options.clone(), settings.clone()))
            }
        }
    }
}

pub fn supports(path: &Path) -> bool {
    clangd::language(path).is_some()
}

#[derive(Deserialize)]
pub struct HintRange {
    start: usize,
    end: usize,
    #[serde(rename = "lastColumn")]
    last_column: Option<usize>,
    revision: u64,
}

#[derive(Default)]
struct Events {
    diagnostics: HashMap<String, DocumentDiagnostics>,
    compilation: clangd::CompilationLog,
}

type Observer = Arc<(Mutex<Events>, Condvar)>;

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
    fn rust_error_key(&self) -> Option<(u64, u64, u64, u64, u16)> {
        let code = self.code.as_deref()?.strip_prefix('E')?;
        if self.severity != 1 || code.len() != 4 {
            return None;
        }
        Some((
            self.line,
            self.column,
            self.end_line,
            self.end_column,
            code.parse().ok()?,
        ))
    }

    fn for_display(provider: &str, items: &[Value]) -> Vec<Self> {
        if provider != "rust-analyzer" {
            return items.iter().filter_map(Self::from_lsp).collect();
        }
        // Native analysis and rustc can report the same error in one publication.
        // Keep the compiler report and keep both originals available for code actions.
        let mut compiler_errors = BTreeSet::new();
        let mut lints = BTreeSet::new();
        let mut reports: Vec<_> = items
            .iter()
            .filter_map(|raw| {
                let item = Self::from_lsp(raw)?;
                let source = raw["source"].as_str();
                if source == Some("rustc") {
                    if let Some(key) = item.rust_error_key() {
                        compiler_errors.insert(key);
                    }
                    if item.severity <= 2
                        && let Some(code) = raw["code"].as_str()
                    {
                        lints.insert((item.line, item.column, code));
                    }
                }
                Some((source, item))
            })
            .collect();
        reports.retain(|(source, item)| match *source {
            Some("rust-analyzer") => !item
                .rust_error_key()
                .is_some_and(|key| compiler_errors.contains(&key)),
            // rustc also publishes fix suggestions as hints at the lint's location.
            // The quick fix menu already shows these; don't count them twice.
            Some("rustc") if item.severity == 4 => !item
                .code
                .as_deref()
                .is_some_and(|code| lints.contains(&(item.line, item.column, code))),
            _ => true,
        });
        reports.into_iter().map(|(_, item)| item).collect()
    }

    fn from_lsp(value: &Value) -> Option<Self> {
        Some(Self {
            line: value.pointer("/range/start/line")?.as_u64()?,
            column: value.pointer("/range/start/character")?.as_u64()?,
            end_line: value.pointer("/range/end/line")?.as_u64()?,
            end_column: value.pointer("/range/end/character")?.as_u64()?,
            severity: value.get("severity").and_then(Value::as_u64).unwrap_or(1),
            message: value.get("message")?.as_str()?.to_owned(),
            code: value.get("code").and_then(|code| match code {
                Value::String(code) => Some(code.clone()),
                Value::Number(code) => Some(code.to_string()),
                _ => None,
            }),
        })
    }
}

#[derive(Deserialize, PartialEq, Serialize)]
struct RegionPosition {
    line: u32,
    character: u32,
}

#[derive(Deserialize, PartialEq, Serialize)]
struct InactiveRegion {
    start: RegionPosition,
    end: RegionPosition,
}

struct DocumentDiagnostics {
    path: PathBuf,
    version: u64,
    revision: Option<u64>,
    items: Option<Vec<Diagnostic>>,
    raw_items: Vec<Value>,
    inactive_regions: Option<Vec<InactiveRegion>>,
}

impl DocumentDiagnostics {
    fn publish_regions(&self, root: &Path, compilation: &CompilationOptions) {
        if let (Some(revision), Some(regions)) = (self.revision, &self.inactive_regions)
            && let Err(error) = write_message(&json!({
                "event":"inactiveRegions", "provider":"clangd", "root":root, "path":self.path,
                "compilation":compilation, "revision":revision, "regions":regions,
            }))
        {
            eprintln!("发送非活跃代码区域：{error}");
        }
    }

    fn publish(&self, provider: &str, root: &Path, compilation: &CompilationOptions) {
        if let (Some(revision), Some(items)) = (self.revision, &self.items)
            && let Err(error) = write_message(&json!({
                "event": "diagnostics","provider":provider,"root":root, "path": self.path,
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

impl Events {
    fn current_document(&mut self, identifier: &Value) -> Option<&mut DocumentDiagnostics> {
        let path = Url::parse(identifier.get("uri")?.as_str()?)
            .ok()?
            .to_file_path()
            .ok()?;
        let document = self
            .diagnostics
            .get_mut(&log_path_key(&path.to_string_lossy()))?;
        if identifier
            .get("version")
            .and_then(Value::as_u64)
            .is_some_and(|version| version != document.version)
        {
            return None;
        }
        Some(document)
    }

    fn record_regions(&mut self, message: &Value, root: &Path, compilation: &CompilationOptions) {
        let params = &message["params"];
        let Some(document) = self.current_document(&params["textDocument"]) else {
            return;
        };
        let Ok(regions) = Vec::<InactiveRegion>::deserialize(&params["regions"]) else {
            return;
        };
        if document.inactive_regions.as_ref() != Some(&regions) {
            document.inactive_regions = Some(regions);
            document.publish_regions(root, compilation);
        }
    }

    fn record_diagnostics(
        &mut self,
        message: &Value,
        provider: &str,
        root: &Path,
        compilation: &CompilationOptions,
    ) -> bool {
        let Some(params) = message.get("params") else {
            return false;
        };
        let Some(document) = self.current_document(params) else {
            return false;
        };
        let Some(items) = params.get("diagnostics").and_then(Value::as_array) else {
            return false;
        };
        document.items = Some(Diagnostic::for_display(provider, items));
        document.raw_items.clone_from(items);
        document.publish(provider, root, compilation);
        true
    }
}

const REFERENCE_LIMIT: usize = 2000;
const REFERENCE_PREVIEW_BUDGET: u64 = 16 * 1024 * 1024;
const REFERENCE_PREVIEW_FILE_LIMIT: u64 = 2 * 1024 * 1024;

#[derive(Default)]
pub struct Service {
    clients: HashMap<PathBuf, Client>,
}

impl Service {
    pub fn request(&mut self, root: PathBuf, request: Request) -> Result<Value> {
        if request.server != Server::Clangd
            && matches!(
                request.method.as_str(),
                "indexCompilation" | "stopIndexing" | "indexProgress" | "compilationStatus"
            )
        {
            return Err("此服务不支持编译数据库操作。".into());
        }
        if request.method == "stopIndexing" {
            self.clients.remove(&root);
            return Ok(Value::Null);
        }
        let current = self.clients.get_mut(&root).and_then(|client| {
            (client.server == request.server
                && client.compilation == request.compilation
                && client.connection.check().is_ok())
            .then_some(client)
        });
        if request.method == "inlayHints" {
            return match current {
                Some(client) => client.inlay_hints(&request),
                None => Ok(Value::Null),
            };
        }
        if request.method == "indexProgress" {
            let client = current.ok_or("当前编译配置的后台索引已停止。")?;
            client.last_use = Instant::now();
            return client.index_status();
        }
        if current.is_none() {
            self.clients.remove(&root);
            let client = Client::start(
                root.clone(),
                request.server.clone(),
                request.compilation.clone(),
            )?;
            self.clients.insert(root.clone(), client);
        }
        let client = self.clients.get_mut(&root).ok_or("语言服务尚未启动。")?;
        let result = if request.method == "indexCompilation" {
            if client.documents.is_empty() && !client.warmed {
                client.warm_index(request.path).and_then(|()| {
                    client.warmed = true;
                    client.index_status()
                })
            } else {
                client.index_status()
            }
        } else {
            client.request(request)
        };
        client.last_use = Instant::now();
        if result.is_err() && client.connection.check().is_err() {
            self.clients.remove(&root);
        }
        result
    }

    pub fn next_release(&self) -> Option<Instant> {
        self.clients.values().filter_map(Client::release_at).min()
    }

    pub fn release_idle(&mut self, now: Instant) {
        self.clients.retain(|_, client| {
            client.release_at().is_none_or(|at| at > now) && client.connection.check().is_ok()
        });
    }

    pub fn retain_roots(&mut self, roots: &[PathBuf]) {
        self.clients.retain(|root, _| roots.contains(root));
    }

    pub fn close(&mut self, path: &Path) -> Result<()> {
        for client in self.clients.values_mut() {
            if client.documents.contains_key(path) {
                client.close(path)?;
                client.last_use = Instant::now();
            }
        }
        Ok(())
    }

    pub fn saved(&mut self, path: &Path, text: &str) -> Result<()> {
        for client in self.clients.values_mut() {
            if let Some(document) = client.documents.get(path) {
                if document.text != text {
                    client.update_document(path.to_owned(), text.to_owned(), None)?;
                }
                client.connection.saved(path, text)?;
            }
        }
        Ok(())
    }
}

struct Client {
    connection: Connection,
    server: Server,
    last_use: Instant,
    warmed: bool,
    symbol_index_checked: bool,
    root: PathBuf,
    documents: HashMap<PathBuf, OpenDocument>,
    document_version: u64,
    compilation: CompilationOptions,
    events: Observer,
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

impl Client {
    fn release_at(&self) -> Option<Instant> {
        // Keep a short grace period for tab replacement. Index progress renews the lease.
        self.documents
            .is_empty()
            .then(|| self.last_use + Duration::from_secs(5))
    }

    fn start(root: PathBuf, server: Server, compilation: CompilationOptions) -> Result<Self> {
        let (command, options, settings) = server.launch(&root, &compilation)?;
        let events: Observer = Arc::default();
        let clangd = server == Server::Clangd;
        let connection = Connection::start(
            &root,
            command,
            options,
            settings,
            clangd,
            {
                let provider = server.id().to_owned();
                let root = root.clone();
                let compilation = compilation.clone();
                let events = events.clone();
                move |method, message| {
                    let (log, signal) = events.as_ref();
                    if let Ok(mut log) = log.lock() {
                        match method {
                            "textDocument/inactiveRegions" if clangd => {
                                log.record_regions(message, &root, &compilation);
                            }
                            "textDocument/publishDiagnostics" => {
                                if log.record_diagnostics(message, &provider, &root, &compilation) {
                                    signal.notify_all();
                                }
                            }
                            "workspace/semanticTokens/refresh" | "workspace/inlayHint/refresh" => {
                                if let Err(error) = write_message(&json!({
                                    "event":"languageRefresh", "root":root, "provider":provider,
                                    "compilation":compilation
                                })) {
                                    eprintln!("发送语言标记刷新请求：{error}");
                                }
                            }
                            "$/progress"
                                if clangd
                                    && message["params"]["token"] == "backgroundIndexProgress" =>
                            {
                                log.compilation.index_progress =
                                    message.pointer("/params/value").cloned();
                                signal.notify_all();
                            }
                            _ => {}
                        }
                    }
                }
            },
            {
                let events = events.clone();
                let mut unresolved = BTreeSet::new();
                move |line| {
                    if clangd {
                        let (log, signal) = events.as_ref();
                        if let Ok(mut log) = log.lock()
                            && log.compilation.record(line.trim_end())
                        {
                            signal.notify_all();
                        }
                        if !clangd::should_log_clangd_error(line, &mut unresolved) {
                            return;
                        }
                    }
                    eprint!("{line}");
                }
            },
        )
        .map_err(|error| format!("{}：{error}", server.id()))?;
        Ok(Self {
            connection,
            server,
            last_use: Instant::now(),
            warmed: false,
            symbol_index_checked: false,
            root,
            documents: HashMap::new(),
            document_version: 0,
            compilation,
            events,
        })
    }

    fn close(&mut self, path: &Path) -> Result<()> {
        self.documents.remove(path);
        if let Ok(mut log) = self.events.0.lock() {
            log.diagnostics
                .remove(&log_path_key(&path.to_string_lossy()));
        }
        if self.connection.open_close() {
            self.connection.notify(
                "textDocument/didClose",
                json!({"textDocument":{"uri":uri(path)?}}),
            )?;
        }
        Ok(())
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
                && let Ok(mut log) = self.events.0.lock()
                && let Some(document) = log.diagnostics.get_mut(&key)
                && document.revision != Some(revision)
            {
                document.revision = Some(revision);
                document.publish(self.server.id(), &self.root, &self.compilation);
                document.publish_regions(&self.root, &self.compilation);
            }
            return Ok(());
        }
        if !self.connection.open_close() && previous.is_none() {
            return Err("此语言服务器未启用文档同步。".into());
        }
        let file_uri = uri(&path)?;
        self.document_version += 1;
        let version = self.document_version;
        if let Ok(mut log) = self.events.0.lock() {
            log.diagnostics.insert(
                key,
                DocumentDiagnostics {
                    path: path.clone(),
                    version,
                    revision,
                    items: None,
                    raw_items: Vec::new(),
                    inactive_regions: None,
                },
            );
        }

        if let Some(previous) = previous {
            let change = match self.connection.sync_kind() {
                1 => json!({"text":text}),
                2 => crate::lsp::ranged_change(&previous.text, &text),
                _ => return Err("此语言服务器无法同步未保存的修改。".into()),
            };
            self.connection.notify(
                "textDocument/didChange",
                json!({"textDocument":{"uri":file_uri,"version":version},"contentChanges":[change]}),
            )?;
        } else {
            let language = self
                .server
                .language(&path)
                .ok_or("语言服务不支持此文档。")?;
            self.connection.notify(
                "textDocument/didOpen",
                json!({"textDocument":{"uri":file_uri,"languageId":language,"version":version,"text":text}}),
            )?;
        }
        self.documents.insert(path, OpenDocument { text, version });
        Ok(())
    }

    fn inlay_hints(&mut self, request: &Request) -> Result<Value> {
        if !self.connection.supports("inlayHints") {
            return Err("当前语言服务不支持行内提示。".into());
        }
        let range = request.hint_range.as_ref().ok_or("缺少行内提示范围。")?;
        if range.end <= range.start || range.end - range.start > 1000 {
            return Err("无效的行内提示范围。".into());
        }
        let key = log_path_key(&request.path.to_string_lossy());
        let revision = self
            .events
            .0
            .lock()
            .map_err(|error| error.to_string())?
            .diagnostics
            .get(&key)
            .and_then(|doc| doc.revision);
        if revision != Some(range.revision) {
            return Ok(Value::Null);
        }
        let (end_line, end_column) = match range.last_column {
            Some(column) => (range.end - 1, column),
            None => (range.end, 0),
        };
        self.connection.call(
            "textDocument/inlayHint",
            json!({
                "textDocument": {"uri":uri(&request.path)?},
                "range":{"start":{"line":range.start,"character":0},
                         "end":{"line":end_line,"character":end_column}}
            }),
        )
    }

    fn request(&mut self, mut request: Request) -> Result<Value> {
        if !matches!(
            request.method.as_str(),
            "compilationStatus" | "syncDocument"
        ) && !self.connection.supports(&request.method)
        {
            return Err(format!("{} 不支持此语言服务操作。", self.server.id()));
        }
        if request.method == "workspaceSymbols" {
            return self.workspace_symbols(&request);
        }
        self.synchronize(
            std::mem::take(&mut request.documents),
            &request.diagnostic_revisions,
            &request.path,
        )?;
        if request.method == "syncDocument" {
            return Ok(Value::Null);
        }
        if request.method == "formatDocument" {
            let width = request.language_edit["tabSize"]
                .as_u64()
                .filter(|n| (1..=16).contains(n))
                .ok_or("无效的缩进宽度。")?;
            let spaces = request.language_edit["insertSpaces"]
                .as_bool()
                .ok_or("未指定缩进方式。")?;
            return self.connection.call(
                "textDocument/formatting",
                json!({
                    "textDocument":{"uri":uri(&request.path)?},
                    "options":{"tabSize":width,"insertSpaces":spaces}
                }),
            );
        }
        if request.method == "compilationStatus" {
            // Hover waits for the current AST without computing semantic decorations.
            self.symbol_request("textDocument/hover", &request)?;
            return Ok(json!({"compilation": self.compilation_status(&request.path)}));
        }
        if request.method == "semanticTokens" {
            let legend = self
                .connection
                .legend()
                .cloned()
                .ok_or("此语言服务不支持完整语义标记。")?;
            let tokens = self.connection.call(
                "textDocument/semanticTokens/full",
                json!({"textDocument":{"uri":uri(&request.path)?}}),
            )?;
            let data = if tokens.is_null() {
                json!([])
            } else {
                tokens
                    .get("data")
                    .cloned()
                    .ok_or("语言服务器返回了无效的语义标记。")?
            };
            return Ok(json!({
                "legend": legend,
                "data": data,
                "inactiveRegionsProvider": self.server == Server::Clangd && self.connection.supports("inactiveRegions"),
                "compilation": (self.server==Server::Clangd).then(||self.compilation_status(&request.path)),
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
                if self.server == Server::Clangd
                    && let Some(result) = self.retry_header_completion(&request, &reply)?
                {
                    return Ok(result);
                }
                Ok(reply)
            }
            "signatureHelp" => self.symbol_request("textDocument/signatureHelp", &request),
            "prepareRename" => match self.symbol_request("textDocument/prepareRename", &request) {
                Err(error)
                    if self.server == Server::Clangd
                        && error.ends_with("there is no symbol at the given location") =>
                {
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

    fn symbol_request(&mut self, method: &str, request: &Request) -> Result<Value> {
        let mut params = json!({
            "textDocument":{"uri":uri(&request.path)?},
            "position":{"line":request.line,"character":request.column}
        });
        match method {
            "textDocument/references" => params["context"] = json!({"includeDeclaration":true}),
            "textDocument/rename" => params["newName"] = request.language_edit.clone(),
            "textDocument/completion" => {
                params["context"] = self
                    .connection
                    .completion_context(request.trigger_character);
            }
            _ => {}
        }
        self.connection.call(method, params)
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
            .events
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
        let result = self.connection.call(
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
            let decoded = disk.as_deref().and_then(|bytes| decode(bytes, None).ok());
            let contents = contents.or_else(|| decoded.as_ref().map(|data| data.text.as_ref()));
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
        let indexing = self.events.0.lock().ok().is_some_and(|log| {
            matches!(
                log.compilation
                    .index_progress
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
        if self.server == Server::Clangd {
            self.prepare_symbols()?;
        }
        let reply = self
            .connection
            .call("workspace/symbol", json!({"query":query}))?;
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
        let status = if self.server == Server::Clangd {
            self.index_status()?
        } else {
            Value::Null
        };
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rust_diagnostics_keep_distinct_locations_codes_and_lints() {
        let report = |source: &str, code: &str, line: usize, severity: usize| {
            json!({
                "source": source, "message": source, "code": code, "severity": severity,
                "range": {"start": {"line":line, "character":1}, "end": {"line":line, "character":4}},
            })
        };
        let items = [
            report("rust-analyzer", "E0308", 4, 1),
            report("rustc", "E0308", 4, 1),
            report("rust-analyzer", "E0308", 5, 1),
            report("rust-analyzer", "E0063", 4, 1),
            report("rustc", "unused_mut", 4, 2),
            report("rustc", "unused_variables", 4, 2),
            report("rustc", "unused_variables", 4, 4),
            report("rustc", "unused_variables", 8, 4),
        ];
        let displayed = Diagnostic::for_display("rust-analyzer", &items);
        assert_eq!(displayed.len(), 6);
        assert_eq!(
            displayed.first().map(|item| item.message.as_str()),
            Some("rustc")
        );
        assert_eq!(Diagnostic::for_display("clangd", &items).len(), items.len());
    }
}
