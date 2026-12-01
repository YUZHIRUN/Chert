mod definition;

use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use tempfile::NamedTempFile;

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
    files: Vec<PathBuf>,
}

#[derive(Default)]
struct Workspace {
    root: Option<PathBuf>,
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
    if !info.is_file() || info.len() > 32 * 1024 * 1024 {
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
        json!({"path":path,"text":text.replace("\r\n","\n"),"eol":eol,"readOnly":mixed || permissions.readonly()}),
    )
}

impl Workspace {
    fn in_root(&self, path: &Path) -> bool {
        self.root
            .as_ref()
            .is_some_and(|root| path.starts_with(root))
    }
    fn execute(&mut self, req: Request) -> Result<Value> {
        match req.method.as_str() {
            "root" => {
                let root = absolute(&req.path)?;
                if !root.is_dir() {
                    return Err("所选路径不是文件夹。".into());
                }
                self.root = Some(root.clone());
                Ok(json!(root))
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
                self.opened.insert(path.clone(), req.text.into_bytes());
                Ok(json!(path))
            }
            "save" => {
                let path = absolute(&req.path)?;
                let previous = self.opened.get(&path).ok_or("请先打开文件。")?;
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
                let mut temp = NamedTempFile::new_in(path.parent().ok_or("文件目录无效。")?)
                    .map_err(|e| e.to_string())?;
                temp.write_all(&bytes).map_err(|e| e.to_string())?;
                temp.as_file()
                    .set_permissions(permissions)
                    .map_err(|e| e.to_string())?;
                temp.as_file().sync_all().map_err(|e| e.to_string())?;
                if read_bytes(&path)? != *previous {
                    return Err(
                        "文件已被其他程序修改。请保留当前编辑并另存为，或重新打开文件。".into(),
                    );
                }
                temp.persist(&path).map_err(|e| format!("保存失败。{e}"))?;
                self.opened.insert(path, bytes);
                Ok(Value::Null)
            }
            "close" => {
                self.opened.remove(&req.path);
                Ok(Value::Null)
            }
            _ => Err("未知的后台操作。".into()),
        }
    }
}

fn reply(id: u64, result: Result<Value>) -> io::Result<()> {
    let value = match result {
        Ok(value) => json!({"id":id,"value":value}),
        Err(error) => json!({"id":id,"error":error}),
    };
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &value)?;
    out.write_all(b"\n")?;
    out.flush()
}

fn find_files(
    root: PathBuf,
    query: String,
    generation: &std::sync::atomic::AtomicU64,
    id: u64,
) -> Result<Value> {
    use std::sync::atomic::Ordering;
    let query = query.to_lowercase();
    let mut directories = std::collections::VecDeque::from([root]);
    let mut matches = Vec::new();
    while let Some(directory) = directories.pop_front() {
        if generation.load(Ordering::Relaxed) != id {
            break;
        }
        for entry in fs::read_dir(directory).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            let name = entry.file_name().to_string_lossy().to_string();
            if kind.is_dir()
                && !matches!(
                    name.as_str(),
                    ".git" | "node_modules" | "target" | "dist" | "dist-shell"
                )
            {
                directories.push_back(entry.path());
            } else if kind.is_file() && name.to_lowercase().contains(&query) {
                matches.push(entry.path());
                if matches.len() == 100 {
                    matches.sort();
                    return Ok(json!(matches));
                }
            }
        }
    }
    matches.sort();
    Ok(json!(matches))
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
        if request.method == "findFile" {
            if let Some(root) = workspace.root.clone() {
                search_generation.store(id, std::sync::atomic::Ordering::Relaxed);
                let generation = search_generation.clone();
                std::thread::spawn(move || {
                    if let Err(error) = reply(id, find_files(root, request.text, &generation, id)) {
                        eprintln!("{error}");
                    }
                });
            } else {
                reply(id, Err("请先打开工程。".into()))?;
            }
        } else if request.method == "definition" {
            let path = absolute(&request.path);
            match (&workspace.root, path) {
                (Some(root), Ok(path))
                    if workspace.in_root(&path)
                        && workspace.opened.contains_key(&path)
                        && request
                            .documents
                            .keys()
                            .chain(request.files.iter())
                            .all(|p| workspace.opened.contains_key(p) && workspace.in_root(p)) =>
                {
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
                    if send.send((root.clone(), request)).is_err() {
                        reply(id, Err("语言服务已退出。".into()))?;
                    }
                }
                _ => reply(id, Err("请先打开工程及其中的 C/C++ 文件。".into()))?,
            }
        } else {
            reply(id, workspace.execute(request))?;
        }
    }
    drop(send);
    worker
        .join()
        .map_err(|_| io::Error::other("语言服务线程意外退出。"))?;
    Ok(())
}
