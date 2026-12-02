mod content_matcher;
mod definition;
mod path_filters;
mod replace;
mod search;
mod search_ignore;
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
    #[serde(default)]
    line: usize,
    #[serde(default)]
    column: usize,
    #[serde(default)]
    documents: HashMap<PathBuf, String>,
    #[serde(default)]
    details: bool,
    #[serde(default, rename = "caseSensitive")]
    case_sensitive: bool,
    #[serde(default, rename = "wholeWord")]
    whole_word: bool,
    #[serde(default)]
    regex: bool,
    #[serde(default)]
    include: String,
    #[serde(
        default = "default_respect_ignore_files",
        rename = "respectIgnoreFiles"
    )]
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
}

fn default_respect_ignore_files() -> bool {
    true
}

#[derive(Default)]
struct Workspace {
    roots: Vec<PathBuf>,
    opened: HashMap<PathBuf, Vec<u8>>,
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
        return Err("请选择不超过 32 MiB 的普通文本文件。".into());
    }
    fs::read(path).map_err(|e| format!("读取失败。{e}"))
}

fn decode(bytes: &[u8]) -> Result<(&str, bool, bool)> {
    let data = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    let text = std::str::from_utf8(data).map_err(|_| "当前支持 UTF-8 文本，请检查文件编码。")?;
    if text.contains('\0') {
        return Err("该文件包含二进制数据。".into());
    }
    let crlf = text.matches("\r\n").count();
    let mixed = text.bytes().filter(|&c| c == b'\r').count() != crlf
        || (crlf > 0 && text.bytes().filter(|&c| c == b'\n').count() != crlf);
    Ok((text, crlf > 0, mixed))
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

fn document(path: &Path, bytes: &[u8]) -> Result<Value> {
    let (text, crlf, mixed) = decode(bytes)?;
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
        json!({"path":path,"text":text.replace("\r\n","\n"),"eol":eol,"version":version(bytes),"readOnly":mixed || permissions.readonly()}),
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
                let mut entries = Vec::new();
                for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
                    let entry = entry.map_err(|e| e.to_string())?;
                    let typ = entry.file_type().map_err(|e| e.to_string())?;
                    if !typ.is_file() && !typ.is_dir() {
                        continue;
                    }
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if name == ".git" {
                        continue;
                    }
                    entries.push((!typ.is_dir(), name, entry.path()));
                }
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
            "open" | "chosenFile" => {
                let path = absolute(&req.path)?;
                if req.method == "open" && !self.in_root(&path) && !self.opened.contains_key(&path)
                {
                    return Err("请通过“打开文件”选择工程外的文件。".into());
                }
                if let Some(existing) = self.opened.get(&path) {
                    return document(&path, existing);
                }
                let bytes = read_bytes(&path)?;
                let data = document(&path, &bytes)?;
                self.opened.insert(path, bytes);
                Ok(data)
            }
            "create" => {
                let parent = absolute(req.path.parent().ok_or("无效的目标路径。")?)?;
                let path = parent.join(req.path.file_name().ok_or("请输入文件名。")?);
                let mut temp = NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
                temp.write_all(req.text.as_bytes())
                    .map_err(|e| e.to_string())?;
                temp.as_file().sync_all().map_err(|e| e.to_string())?;
                temp.persist_noclobber(&path)
                    .map_err(|e| format!("无法创建文件。请使用未占用的文件名。{e}"))?;
                let bytes = req.text.into_bytes();
                let created = json!({"path":path, "version":version(&bytes)});
                self.opened.insert(path, bytes);
                Ok(created)
            }
            "save" => {
                let path = absolute(&req.path)?;
                let previous = self.opened.get(&path).ok_or("请先打开文件。")?;
                if !req.version.is_empty() && req.version != version(previous) {
                    return Err("文件已被其他程序修改。请保留当前编辑并另存为。".into());
                }
                let (_, crlf, mixed) = decode(previous)?;
                if mixed {
                    return Err("文件使用混合换行符，当前以只读方式打开。".into());
                }
                let permissions = fs::metadata(&path)
                    .map_err(|e| e.to_string())?
                    .permissions();
                if permissions.readonly() {
                    return Err("文件为只读。".into());
                }
                let mut bytes = Vec::new();
                if previous.starts_with(&[0xef, 0xbb, 0xbf]) {
                    bytes.extend_from_slice(&[0xef, 0xbb, 0xbf]);
                }
                if crlf {
                    bytes.extend_from_slice(req.text.replace('\n', "\r\n").as_bytes());
                } else {
                    bytes.extend_from_slice(req.text.as_bytes());
                }
                persist_checked(&path, previous, &bytes, permissions)?;
                let saved = json!(version(&bytes));
                self.opened.insert(path, bytes);
                Ok(saved)
            }
            "previewReplace" | "applyReplace" => self.replace_matches(req),
            "close" => {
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

fn main() -> io::Result<()> {
    let (send, receive) = mpsc::channel::<(PathBuf, Request)>();
    let worker = std::thread::spawn(move || {
        let mut service = definition::Service::default();
        while let Ok((root, request)) = receive.recv() {
            let id = request.id;
            if let Err(error) = reply(id, service.lookup(root, request)) {
                eprintln!("{error}");
                break;
            }
        }
    });
    let mut workspace = Workspace::default();
    let search_generation = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
    let (search_send, search_receive) = mpsc::channel::<(Vec<PathBuf>, Request)>();
    let search_worker = std::thread::spawn({
        let generation = search_generation.clone();
        move || {
            #[derive(Serialize)]
            struct Response<T> {
                id: u64,
                value: T,
            }
            while let Ok((roots, request)) = search_receive.recv() {
                let id = request.id;
                let result = match search::find(roots, &request, &generation) {
                    Ok(value) => write_message(&Response { id, value }),
                    Err(error) => reply(id, Err(error)),
                };
                if let Err(error) = result {
                    eprintln!("{error}");
                    break;
                }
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
        if request.method == "cancelSearch" {
            reply(id, Ok(Value::Null))?;
        } else if matches!(request.method.as_str(), "findFile" | "findContent") {
            if !workspace.roots.is_empty() {
                request.documents.retain(|path, _| {
                    workspace.in_root(path)
                        && (workspace.opened.contains_key(path) || path.is_file())
                });
                let roots = workspace.roots.clone();
                search_generation.store(id, std::sync::atomic::Ordering::Relaxed);
                if search_send.send((roots, request)).is_err() {
                    reply(id, Err("工程搜索线程已退出。".into()))?;
                }
            } else {
                reply(id, Err("请先打开工程。".into()))?;
            }
        } else if request.method == "definition" {
            let root = absolute(&request.path)
                .ok()
                .and_then(|path| workspace.containing_root(&path).cloned());
            match (root, &request.path) {
                (Some(root), path)
                    if workspace.opened.contains_key(path)
                        && request
                            .documents
                            .keys()
                            .chain(request.files.iter())
                            .all(|p| workspace.opened.contains_key(p) && workspace.in_root(p)) =>
                {
                    request.files.retain(|file| file.starts_with(&root));
                    request.documents.retain(|file, _| file.starts_with(&root));
                    for path in &request.files {
                        if !request.documents.contains_key(path)
                            && let Some(bytes) = workspace.opened.get(path)
                            && let Ok((text, _, _)) = decode(bytes)
                        {
                            request
                                .documents
                                .insert(path.clone(), text.replace("\r\n", "\n"));
                        }
                    }
                    if send.send((root, request)).is_err() {
                        reply(id, Err("语言服务已退出。".into()))?;
                    }
                }
                _ => reply(id, Err("请先打开工程及其中的 C/C++ 文件。".into()))?,
            }
        } else {
            reply(id, workspace.execute(request))?;
        }
    }
    drop(search_send);
    search_worker
        .join()
        .map_err(|_| io::Error::other("工程搜索线程意外退出。"))?;
    drop(send);
    worker
        .join()
        .map_err(|_| io::Error::other("语言服务线程意外退出。"))?;
    Ok(())
}
