mod content_matcher;
mod definition;
mod git;
mod lsp;
mod path_filters;
mod replace;
mod search;
mod search_ignore;
mod syntax;
mod terminal;
mod text_encoding;

use text_encoding::decode;
mod workspace_files;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use tempfile::NamedTempFile;

const EDITABLE_FILE_LIMIT: u64 = 32 * 1024 * 1024;

type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
struct Request {
    id: u64,
    method: String,
    #[serde(default)]
    path: PathBuf,
    #[serde(default)]
    text: String,
    encoding: Option<String>,
    eol: Option<String>,
    #[serde(default)]
    line: usize,
    #[serde(default)]
    column: usize,
    #[serde(default, rename = "triggerCharacter")]
    trigger_character: Option<char>,
    #[serde(default, rename = "headerCompletion")]
    header_completion: bool,
    #[serde(default)]
    language_edit: Value,
    #[serde(default)]
    hint_range: Option<definition::HintRange>,
    #[serde(default)]
    documents: HashMap<PathBuf, String>,
    #[serde(default, rename = "diagnosticRevisions")]
    diagnostic_revisions: HashMap<PathBuf, u64>,
    #[serde(default)]
    details: bool,
    #[serde(default)]
    progress: bool,
    #[serde(default, rename = "fileListGeneration")]
    file_list_generation: Option<u64>,
    #[serde(default, rename = "fileIndexCache")]
    file_index_cache: PathBuf,
    #[serde(default, rename = "fileListBase")]
    file_list_base: Option<u64>,
    #[serde(default, rename = "fileChanges")]
    file_changes: Vec<PathBuf>,
    #[serde(default, rename = "caseSensitive")]
    case_sensitive: bool,
    #[serde(default, rename = "wholeWord")]
    whole_word: bool,
    #[serde(default)]
    regex: bool,
    #[serde(default)]
    include: String,
    #[serde(default, rename = "respectIgnoreFiles")]
    respect_ignore_files: bool,
    #[serde(default)]
    exclude: String,
    #[serde(default)]
    files: Vec<PathBuf>,
    #[serde(default)]
    target: PathBuf,
    #[serde(default)]
    directory: bool,
    #[serde(default)]
    copy: bool,
    #[serde(default)]
    version: String,
    #[serde(default)]
    replacement: String,
    #[serde(default)]
    buffer: Option<String>,
    #[serde(default)]
    snapshot: String,
    #[serde(default)]
    sites: Vec<replace::Site>,
    syntax: Option<syntax::Request>,
    #[serde(default)]
    compilation: definition::CompilationOptions,
    #[serde(default)]
    server: definition::Server,
    provider: Option<String>,
    #[serde(skip)]
    navigation_roots: Vec<PathBuf>,
}

#[derive(Default)]
struct Workspace {
    directories: search::DirectoryCache,
    roots: Vec<PathBuf>,
    opened: HashMap<PathBuf, Vec<u8>>,
    encodings: HashMap<PathBuf, String>,
}

fn absolute(path: &Path) -> Result<PathBuf> {
    let path = fs::canonicalize(path).map_err(|e| format!("无法访问 {}。{e}", path.display()))?;
    #[cfg(windows)]
    {
        let value = path.to_string_lossy();
        if let Some(rest) = value.strip_prefix(r"\\?\UNC\") {
            return Ok(PathBuf::from(format!(r"\\{rest}")));
        }
        if let Some(rest) = value.strip_prefix(r"\\?\") {
            return Ok(PathBuf::from(rest));
        }
    }
    Ok(path)
}

fn read_bytes(path: &Path) -> Result<Vec<u8>> {
    let info = fs::metadata(path).map_err(|e| e.to_string())?;
    if !info.is_file() || info.len() > EDITABLE_FILE_LIMIT {
        return Err("请选择不超过 32 MiB 的普通文件。".into());
    }
    fs::read(path).map_err(|e| format!("读取失败。{e}"))
}

fn version(bytes: &[u8]) -> String {
    let mut hasher = std::hash::DefaultHasher::new();
    bytes.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

fn persist_checked(
    path: &Path,
    previous: &[u8],
    bytes: &[u8],
    permissions: fs::Permissions,
) -> Result<()> {
    let mut temp = NamedTempFile::new_in(path.parent().ok_or("文件目录无效。")?)
        .map_err(|error| error.to_string())?;
    temp.write_all(bytes).map_err(|error| error.to_string())?;
    temp.as_file()
        .set_permissions(permissions)
        .map_err(|error| error.to_string())?;
    temp.as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    let current = fs::symlink_metadata(path)
        .map_err(|error| format!("冲突：文件已删除或无法访问。{error}"))?;
    if search_ignore::is_link(&current) || !current.is_file() {
        return Err("冲突：文件类型已改变。".into());
    }
    if current.permissions().readonly() {
        return Err("文件为只读。".into());
    }
    if read_bytes(path)? != previous {
        return Err("冲突：文件已被其他程序修改。请保留当前编辑并另存为，或重新打开文件。".into());
    }
    temp.persist(path)
        .map_err(|error| format!("保存失败。{error}"))?;
    Ok(())
}

fn streamed_format(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "pdf" => Some("PDF"),
        "bin" => Some("BIN"),
        "hex" | "ihex" => Some("HEX"),
        "s19" | "s28" | "s37" | "srec" | "mot" | "s1" | "s2" | "s3" => Some("SREC"),
        _ => None,
    }
}

fn streamed_document(path: &Path, format: &str) -> Result<Value> {
    let info = fs::metadata(path).map_err(|error| error.to_string())?;
    if !info.is_file() {
        return Err("请选择普通文件。".into());
    }
    let modified = info.modified().map_err(|error| error.to_string())?;
    let mut stamp = std::hash::DefaultHasher::new();
    (modified, info.len()).hash(&mut stamp);
    let mut data = json!({
        "path": path, "readOnly": true,
        "version": format!("{format}-{:x}", stamp.finish())
    });
    if format == "PDF" {
        data["pdf"] = Value::Bool(true);
    } else {
        data["firmware"] = Value::String(format.to_owned());
    }
    Ok(data)
}

fn image_format(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("PNG"),
        "jpg" | "jpeg" => Some("JPEG"),
        "gif" => Some("GIF"),
        "webp" => Some("WebP"),
        "avif" => Some("AVIF"),
        "svg" => Some("SVG"),
        "bmp" => Some("BMP"),
        "ico" => Some("ICO"),
        _ => None,
    }
}

fn document(path: &Path, bytes: &[u8], encoding: Option<&str>) -> Result<Value> {
    let image = image_format(path);
    if let Some(format) = image
        && format != "SVG"
    {
        return Ok(json!({"path":path,"image":format,"readOnly":true,"version":version(bytes)}));
    }
    let text_encoding::Decoded {
        text,
        encoding,
        crlf,
        mixed,
    } = decode(bytes, encoding)?;
    let eol = if mixed {
        "混合"
    } else if crlf {
        "CRLF"
    } else {
        "LF"
    };
    let permissions = fs::metadata(path)
        .map_err(|error| error.to_string())?
        .permissions();
    Ok(
        json!({"path":path,"text":text.replace("\r\n","\n"),"eol":eol,"encoding":encoding,"version":version(bytes),"readOnly":mixed || permissions.readonly(),"image":image}),
    )
}

impl Workspace {
    fn containing_root(&self, path: &Path) -> Option<&PathBuf> {
        self.roots
            .iter()
            .filter(|root| path.starts_with(root))
            .max_by_key(|root| root.components().count())
    }
    fn in_root(&self, path: &Path) -> bool {
        self.containing_root(path).is_some()
    }
    fn execute(&mut self, req: Request) -> Result<Value> {
        match req.method.as_str() {
            "root" | "addRoot" => {
                let root = absolute(&req.path)?;
                if root
                    .components()
                    .any(|component| component.as_os_str().eq_ignore_ascii_case(".git"))
                {
                    return Err("版本库元数据目录受保护。".into());
                }
                if !root.is_dir() {
                    return Err("所选路径不是文件夹。".into());
                }
                if req.method == "root" {
                    self.roots.clear();
                }
                if !self.roots.contains(&root) {
                    self.roots.push(root.clone());
                }
                Ok(json!(root))
            }
            "removeRoot" => {
                self.roots.retain(|root| root != &req.path);
                Ok(json!(self.roots))
            }
            "list" => {
                let dir = absolute(&req.path)?;
                if !self.in_root(&dir) {
                    return Err("该目录不在当前工程内。".into());
                }
                let listing = self.directories.read(&dir, req.file_list_generation);
                if listing.incomplete {
                    return Err(format!("无法完整读取目录 {}", dir.display()));
                }
                let mut entries = listing
                    .children
                    .into_iter()
                    .filter_map(|child| {
                        let name = child.file_name()?.to_string_lossy().into_owned();
                        Some((false, name, child))
                    })
                    .collect::<Vec<_>>();
                entries.extend(
                    listing
                        .files
                        .split_terminator('\0')
                        .map(|name| (true, name.to_owned(), dir.join(name))),
                );
                entries.sort_by_cached_key(|(file, name, _)| (*file, name.to_lowercase()));
                Ok(Value::Array(
                    entries
                        .into_iter()
                        .map(
                            |(file, name, path)| json!({"name":name,"path":path,"directory":!file}),
                        )
                        .collect(),
                ))
            }
            "redecode" => {
                let path = absolute(&req.path)?;
                if streamed_format(&path).is_some() {
                    return Err("此预览不支持文本编码。".into());
                }
                let bytes = self.opened.get(&path).ok_or("请先打开文件。")?;
                if version(bytes) != req.version || *bytes != read_bytes(&path)? {
                    return Err("文件已变化，请重新加载。".into());
                }
                let data = document(&path, bytes, req.encoding.as_deref())?;
                if let Some(encoding) = req.encoding {
                    self.encodings.insert(path, encoding);
                } else {
                    self.encodings.remove(&path);
                }
                Ok(data)
            }
            "open" | "chosenFile" => {
                let path = absolute(&req.path)?;
                if req.method == "open" && !self.in_root(&path) && !self.opened.contains_key(&path)
                {
                    return Err("请通过“打开文件”选择工程外的文件。".into());
                }
                if let Some(format) = streamed_format(&path) {
                    let data = streamed_document(&path, format)?;
                    // Keep the open-file authorization without buffering the file in the text backend.
                    self.opened.insert(path, Vec::new());
                    return Ok(data);
                }
                if let Some(existing) = self.opened.get(&path) {
                    return document(
                        &path,
                        existing,
                        self.encodings.get(&path).map(String::as_str),
                    );
                }
                let bytes = read_bytes(&path)?;
                let data = document(&path, &bytes, req.encoding.as_deref())?;
                if let Some(encoding) = req.encoding {
                    self.encodings.insert(path.clone(), encoding);
                }
                self.opened.insert(path, bytes);
                Ok(data)
            }
            "create" => {
                let parent = absolute(req.path.parent().ok_or("无效的目标路径。")?)?;
                let path = parent.join(req.path.file_name().ok_or("请输入文件名。")?);
                if streamed_format(&path) == Some("PDF") {
                    return Err("无法将纯文本另存为 PDF。".into());
                }
                let mut temp = NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
                let bytes = text_encoding::encode(
                    &req.text,
                    req.encoding.as_deref().unwrap_or("UTF-8"),
                    req.eol.as_deref() == Some("CRLF"),
                    None,
                )?;
                temp.write_all(&bytes).map_err(|e| e.to_string())?;
                temp.as_file().sync_all().map_err(|e| e.to_string())?;
                temp.persist_noclobber(&path)
                    .map_err(|e| format!("无法创建文件。请使用未占用的文件名。{e}"))?;
                if let Some(encoding) = req.encoding {
                    self.encodings.insert(path.clone(), encoding);
                }
                let created = json!({"path":path, "version":version(&bytes)});
                self.opened.insert(path, bytes);
                Ok(created)
            }
            "undoAgentEdit" => {
                let path = absolute(&req.path)?;
                if path != req.path || !self.in_root(&path) {
                    return Err("审阅文件位置已变化。".into());
                }
                if req.text.len().max(req.replacement.len()) > 512 * 1024
                    || req.text.contains('\0')
                    || req.replacement.contains('\0')
                {
                    return Err("仅支持撤销小型文本文件的修改。".into());
                }
                let permissions = fs::metadata(&path)
                    .map_err(|error| error.to_string())?
                    .permissions();
                persist_checked(
                    &path,
                    req.text.as_bytes(),
                    req.replacement.as_bytes(),
                    permissions,
                )?;
                Ok(Value::Null)
            }
            "save" => {
                let path = absolute(&req.path)?;
                let previous = self.opened.get(&path).ok_or("请先打开文件。")?;
                if streamed_format(&path).is_some() {
                    return Err("此文件以只读方式打开。".into());
                }
                if image_format(&path).is_some_and(|format| format != "SVG") {
                    return Err("图片文件以只读方式打开。".into());
                }
                if !req.version.is_empty() && req.version != version(previous) {
                    return Err("文件已被其他程序修改。请保留当前编辑并另存为。".into());
                }
                let text_encoding::Decoded {
                    encoding,
                    crlf,
                    mixed,
                    ..
                } = decode(previous, self.encodings.get(&path).map(String::as_str))?;
                if mixed {
                    return Err("文件使用混合换行符，当前以只读方式打开。".into());
                }
                let permissions = fs::metadata(&path)
                    .map_err(|e| e.to_string())?
                    .permissions();
                if permissions.readonly() {
                    return Err("文件为只读。".into());
                }
                let target = req.encoding.as_deref().unwrap_or(encoding);
                let bytes = text_encoding::encode(
                    &req.text,
                    target,
                    crlf,
                    (encoding == target).then_some(previous.as_slice()),
                )?;
                persist_checked(&path, previous, &bytes, permissions)?;
                if let Some(encoding) = req.encoding {
                    self.encodings.insert(path.clone(), encoding);
                }
                let saved = json!(version(&bytes));
                self.opened.insert(path, bytes);
                Ok(saved)
            }
            "previewReplace" | "applyReplace" => self.replace_matches(req),
            "editSnapshots" => {
                let source = absolute(&req.path)?;
                if !self.opened.contains_key(&source) {
                    return Err("请先打开源文件。".into());
                }
                let root = self.containing_root(&source);
                req.files
                    .iter()
                    .map(|file| {
                        let path = absolute(file)?;
                        if path != source && (root.is_none() || self.containing_root(&path) != root)
                        {
                            return Err(format!("无法编辑当前工程之外的文件。{}", path.display()));
                        }
                        document(
                            &path,
                            &read_bytes(&path)?,
                            self.encodings.get(&path).map(String::as_str),
                        )
                    })
                    .collect::<Result<Vec<_>>>()
                    .map(Value::Array)
            }
            "close" => {
                self.encodings.remove(&req.path);
                self.opened.remove(&req.path);
                Ok(Value::Null)
            }
            _ => self.file_action(req),
        }
    }
}

fn reply(id: u64, result: Result<Value>) -> io::Result<()> {
    let value = match result {
        Ok(value) => json!({"id":id,"value":value}),
        Err(error) => json!({"id":id,"error":error}),
    };
    write_message(&value)
}

fn write_message(message: &impl Serialize) -> io::Result<()> {
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, message)?;
    out.write_all(b"\n")?;
    out.flush()
}

enum LanguageTask {
    Request(PathBuf, Box<Request>),
    Close(PathBuf),
    Save(PathBuf, String),
    Roots(Vec<PathBuf>),
}

struct LanguageWorker {
    send: mpsc::Sender<LanguageTask>,
    worker: std::thread::JoinHandle<()>,
}

impl LanguageWorker {
    fn start() -> Self {
        let (send, receive) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            let mut service = definition::Service::default();
            let interval = std::time::Duration::from_secs(30);
            let mut sweep = std::time::Instant::now() + interval;
            loop {
                let now = std::time::Instant::now();
                let deadline = service.next_release().map_or(sweep, |at| at.min(sweep));
                if now >= deadline {
                    service.release_idle(now);
                    sweep = now + interval;
                    continue;
                }
                match receive.recv_timeout(deadline.duration_since(now)) {
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Ok(LanguageTask::Request(root, request)) => {
                        if let Err(error) = reply(request.id, service.request(root, *request)) {
                            eprintln!("{error}");
                            break;
                        }
                    }
                    Ok(LanguageTask::Roots(roots)) => service.retain_roots(&roots),
                    Ok(LanguageTask::Close(path)) => {
                        if let Err(error) = service.close(&path) {
                            eprintln!("关闭语言服务文档：{error}");
                        }
                    }
                    Ok(LanguageTask::Save(path, text)) => {
                        if let Err(error) = service.saved(&path, &text) {
                            eprintln!("同步保存后的语言服务文档：{error}");
                        }
                    }
                }
            }
        });
        Self { send, worker }
    }

    fn stop(self) -> Result<()> {
        drop(self.send);
        self.worker
            .join()
            .map_err(|_| "语言服务线程意外退出。".to_string())
    }
}

#[derive(Default)]
struct LanguageWorkers(HashMap<String, LanguageWorker>);

impl LanguageWorkers {
    fn request(&mut self, root: PathBuf, request: Request) -> Result<()> {
        request.server.validate()?;
        let id = request.server.id().to_owned();
        let worker = self.0.entry(id).or_insert_with(LanguageWorker::start);
        worker
            .send
            .send(LanguageTask::Request(root, Box::new(request)))
            .map_err(|_| "语言服务已退出。".to_string())
    }

    fn document_worker(&self, request: &Request) -> Option<&LanguageWorker> {
        let provider = request
            .provider
            .as_deref()
            .or_else(|| definition::supports(&request.path).then_some("clangd"))?;
        self.0.get(provider)
    }

    fn broadcast(&self, task: impl Fn() -> LanguageTask) {
        for (id, worker) in &self.0 {
            if worker.send.send(task()).is_err() {
                eprintln!("同步文档失败，{id} 已退出。");
            }
        }
    }

    fn stop(&mut self, provider: Option<&str>) -> Result<()> {
        let mut errors = Vec::new();
        for (_, worker) in self
            .0
            .extract_if(|id, _| provider.is_none_or(|name| id == name))
        {
            if let Err(error) = worker.stop() {
                errors.push(error);
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join(" "))
        }
    }
}

fn main() -> io::Result<()> {
    let mut args = std::env::args().skip(1);
    let mode = args.next();
    if mode.as_deref() == Some("--git") {
        return git::service();
    }
    if mode.as_deref() == Some("--terminal") {
        let mut dimension = || {
            args.next()
                .and_then(|value| value.parse().ok())
                .ok_or_else(|| io::Error::other("终端尺寸无效。"))
        };
        let code = terminal::run(dimension()?, dimension()?, args)?;
        std::process::exit(i32::try_from(code).unwrap_or(1));
    }
    let mut services = LanguageWorkers::default();
    let mut workspace = Workspace::default();
    let search_generation = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
    let (search_send, search_receive) = mpsc::channel::<Option<(Vec<PathBuf>, Request)>>();
    let search_worker = std::thread::spawn({
        let generation = search_generation.clone();
        let directories = workspace.directories.clone();
        move || {
            #[derive(Serialize)]
            struct Response<T> {
                id: u64,
                value: T,
            }
            let mut file_index = search::FileIndex::with_directories(directories.clone());
            while let Ok(job) = search_receive.recv() {
                let Some((roots, request)) = job else {
                    file_index = search::FileIndex::with_directories(directories.clone());
                    continue;
                };
                let id = request.id;
                let result =
                    match search::find_with_index(roots, &request, &generation, &mut file_index) {
                        Ok(value) => write_message(&Response { id, value }),
                        Err(error) => reply(id, Err(error)),
                    };
                if let Err(error) = result {
                    eprintln!("{error}");
                    break;
                }
                if request.file_list_generation.is_none()
                    && let Err(error) = file_index
                        .resume(|| generation.load(std::sync::atomic::Ordering::Relaxed) == id)
                {
                    eprintln!("继续建立文件索引失败：{error}");
                }
                file_index.save();
            }
        }
    });
    let (syntax_send, syntax_receive) = mpsc::channel::<(u64, syntax::Request)>();
    let syntax_worker = std::thread::spawn(move || {
        #[derive(Serialize)]
        struct Response<'a> {
            id: u64,
            value: syntax::Response<'a>,
        }
        let mut initialized = None;
        while let Ok((id, request)) = syntax_receive.recv() {
            let service = initialized.get_or_insert_with(syntax::Service::new);
            let result = match service {
                Ok(service) => match service.highlight(request) {
                    Ok(value) => write_message(&Response { id, value }),
                    Err(error) => reply(id, Err(error)),
                },
                Err(error) => reply(id, Err(format!("无法加载 Tree-sitter 上游查询。{error}"))),
            };
            if let Err(error) = result {
                eprintln!("{error}");
                break;
            }
        }
    });
    for line in io::stdin().lock().lines() {
        let line = line?;
        let mut request: Request = match serde_json::from_str(&line) {
            Ok(request) => request,
            Err(error) => {
                reply(0, Err(format!("请求无效。{error}")))?;
                continue;
            }
        };
        let id = request.id;
        if matches!(
            request.method.as_str(),
            "root" | "addRoot" | "removeRoot" | "cancelSearch"
        ) {
            search_generation.store(id, std::sync::atomic::Ordering::Relaxed);
        }
        if request.method == "retainLanguageRoots" {
            services.broadcast(|| LanguageTask::Roots(request.files.clone()));
            reply(id, Ok(Value::Null))?;
        } else if request.method == "stopLanguageServices" {
            reply(
                id,
                services
                    .stop(request.provider.as_deref())
                    .map(|()| Value::Null),
            )?;
        } else if request.method == "syntaxTokens" {
            if let Some(syntax) = request.syntax {
                if syntax_send.send((id, syntax)).is_err() {
                    reply(id, Err("语法着色线程已退出。".into()))?;
                }
            } else {
                reply(id, Err("语法着色请求缺少文档。".into()))?;
            }
        } else if request.method == "cancelSearch" {
            reply(id, Ok(Value::Null))?;
        } else if matches!(
            request.method.as_str(),
            "findFile" | "findContent" | "warmFiles"
        ) {
            if !workspace.roots.is_empty() {
                request.documents.retain(|path, _| {
                    workspace.in_root(path)
                        && (workspace.opened.contains_key(path) || path.is_file())
                });
                let roots = workspace.roots.clone();
                search_generation.store(id, std::sync::atomic::Ordering::Relaxed);
                if search_send.send(Some((roots, request))).is_err() {
                    reply(id, Err("工程搜索线程已退出。".into()))?;
                }
            } else {
                reply(id, Err("请先打开工程。".into()))?;
            }
        } else if matches!(
            request.method.as_str(),
            "indexCompilation" | "indexProgress" | "stopIndexing" | "workspaceSymbols"
        ) {
            let root = request.target.clone();
            let setup = (|| {
                if !workspace.roots.contains(&root) || !request.path.starts_with(&root) {
                    return Err("请先打开对应工程。".into());
                }
                if request.method == "workspaceSymbols" {
                    request.navigation_roots = vec![root.clone()];
                }
                if request.method == "indexCompilation" {
                    request.path = absolute(&request.path)?;
                    if !request.path.starts_with(&root) || !definition::supports(&request.path) {
                        return Err("找不到此编译配置中的 C/C++ 源文件。".into());
                    }
                    request.text.clear();
                }
                services.request(root, request)?;
                Ok(())
            })();
            if let Err(error) = setup {
                reply(id, Err(error))?;
            }
        } else if matches!(
            request.method.as_str(),
            "syncDocument"
                | "formatDocument"
                | "definition"
                | "implementation"
                | "hover"
                | "references"
                | "semanticTokens"
                | "compilationStatus"
                | "completion"
                | "signatureHelp"
                | "inlayHints"
                | "prepareRename"
                | "renameSymbol"
                | "codeActions"
        ) {
            let file_analysis = matches!(
                request.method.as_str(),
                "syncDocument"
                    | "formatDocument"
                    | "semanticTokens"
                    | "compilationStatus"
                    | "completion"
                    | "signatureHelp"
                    | "inlayHints"
                    | "codeActions"
            );
            let root = workspace
                .containing_root(&request.path)
                .cloned()
                .or_else(|| {
                    file_analysis
                        .then(|| request.path.parent().map(Path::to_path_buf))
                        .flatten()
                });
            match (root, &request.path) {
                (Some(root), path)
                    if workspace.opened.contains_key(path)
                        && request.server.language(path).is_some()
                        && request
                            .documents
                            .keys()
                            .chain(request.files.iter())
                            .all(|p| {
                                workspace.opened.contains_key(p)
                                    && request.server.language(p).is_some()
                                    && (file_analysis || workspace.in_root(p))
                            }) =>
                {
                    let owning_root = workspace.containing_root(path);
                    let belongs = |file: &Path| {
                        if let Some(owning_root) = owning_root {
                            workspace.containing_root(file) == Some(owning_root)
                        } else {
                            file.starts_with(&root) && workspace.containing_root(file).is_none()
                        }
                    };
                    request.navigation_roots = workspace.roots.clone();
                    request.files.retain(|file| belongs(file));
                    request.documents.retain(|file, _| belongs(file));
                    if request.method != "inlayHints" {
                        for path in request.files.iter().chain(std::iter::once(&request.path)) {
                            if !request.documents.contains_key(path)
                                && let Some(bytes) = workspace.opened.get(path)
                                && let Ok(text_encoding::Decoded { text, .. }) =
                                    decode(bytes, workspace.encodings.get(path).map(String::as_str))
                            {
                                request
                                    .documents
                                    .insert(path.clone(), text.replace("\r\n", "\n"));
                            }
                        }
                    }
                    if let Err(error) = services.request(root, request) {
                        reply(id, Err(error))?;
                    }
                }
                _ => reply(id, Err("请先打开此语言服务支持的文件。".into()))?,
            }
        } else if request.method == "save"
            && let Some(worker) = services.document_worker(&request)
        {
            let path = request.path.clone();
            let text = request.text.clone();
            let result = workspace.execute(request);
            if result.is_ok()
                && let Err(error) = worker.send.send(LanguageTask::Save(path, text))
            {
                eprintln!("同步保存后的语言服务文档：{error}");
            }
            reply(id, result)?;
        } else if request.method == "close" {
            services.broadcast(|| LanguageTask::Close(request.path.clone()));
            reply(id, workspace.execute(request))?;
        } else {
            let roots_changed =
                matches!(request.method.as_str(), "root" | "addRoot" | "removeRoot");
            let result = workspace.execute(request);
            if roots_changed && result.is_ok() {
                workspace.directories.clear();
            }
            if roots_changed && result.is_ok() && search_send.send(None).is_err() {
                eprintln!("无法重置文件索引，工程搜索线程已退出。");
            }
            if roots_changed && result.is_ok() {
                services.broadcast(|| LanguageTask::Roots(workspace.roots.clone()));
            }
            reply(id, result)?;
        }
    }
    drop(syntax_send);
    syntax_worker
        .join()
        .map_err(|_| io::Error::other("语法着色线程意外退出。"))?;
    search_generation.store(0, std::sync::atomic::Ordering::Relaxed);
    drop(search_send);
    search_worker
        .join()
        .map_err(|_| io::Error::other("工程搜索线程意外退出。"))?;
    services.stop(None).map_err(io::Error::other)
}
