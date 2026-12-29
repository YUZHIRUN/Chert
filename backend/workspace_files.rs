use crate::{Request, Result, Workspace, absolute, document, read_bytes, version};
use serde_json::{Value, json};
use std::ffi::{OsStr, OsString};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Component, Path, PathBuf};

fn plain_entry(path: &Path) -> io::Result<fs::Metadata> {
    let metadata = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err(io::Error::other("不支持操作重解析点。"));
        }
    }
    if !metadata.is_file() && !metadata.is_dir() {
        return Err(io::Error::other("不支持操作链接或特殊文件。"));
    }
    Ok(metadata)
}

fn child_name(name: &str) -> Result<&OsStr> {
    let mut components = Path::new(name).components();
    if let Some(Component::Normal(component)) = components.next()
        && components.next().is_none()
        && component == OsStr::new(name)
        && name.trim() == name
        && !name.ends_with('.')
        && !name.eq_ignore_ascii_case(".git")
        && !name.contains(['/', '\\', ':', '\0'])
    {
        return Ok(component);
    }
    Err("请输入有效的文件或文件夹名称。".into())
}

#[cfg(windows)]
fn rename_new(source: &Path, target: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileW(source: *const u16, target: *const u16) -> i32;
    }
    let encode = |path: &Path| {
        let path = path.as_os_str();
        if path.encode_wide().any(|unit| unit == 0) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "路径含空字符。",
            ));
        }
        let mut result = Vec::new();
        let text = path.to_string_lossy();
        if let Some(network) = text.strip_prefix(r"\\") {
            result.extend(r"\\?\UNC\".encode_utf16());
            result.extend(network.encode_utf16());
        } else {
            result.extend(r"\\?\".encode_utf16());
            result.extend(path.encode_wide());
        }
        result.push(0);
        Ok(result)
    };
    let source = encode(source)?;
    let target = encode(target)?;
    // MoveFileW fails if the destination exists and accepts NUL-terminated UTF-16 paths.
    if unsafe { MoveFileW(source.as_ptr(), target.as_ptr()) } == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(unix)]
fn rename_new(source: &Path, target: &Path) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let source = CString::new(source.as_os_str().as_bytes())?;
    let target = CString::new(target.as_os_str().as_bytes())?;
    #[cfg(target_os = "linux")]
    // RENAME_NOREPLACE makes the collision check atomic.
    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            source.as_ptr(),
            libc::AT_FDCWD,
            target.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    #[cfg(target_os = "macos")]
    // RENAME_EXCL applies the same no-replacement rule on macOS.
    let result = unsafe { libc::renamex_np(source.as_ptr(), target.as_ptr(), libc::RENAME_EXCL) };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn copy_entry(source: &Path, target: &Path) -> io::Result<()> {
    let metadata = plain_entry(source)?;
    if metadata.is_dir() {
        fs::create_dir(target)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            copy_entry(&entry.path(), &target.join(entry.file_name()))?;
        }
        return Ok(());
    }
    fs::copy(source, target)?;
    Ok(())
}

fn copy_name(source: &Path, is_directory: bool, index: usize) -> Result<OsString> {
    let mut name = if is_directory {
        source.file_name()
    } else {
        source.file_stem()
    }
    .ok_or("无法读取源路径名称。")?
    .to_os_string();
    if let Some(text) = name.to_str()
        && let Some((prefix, suffix)) = text.rsplit_once(" copy")
        && !prefix.is_empty()
        && let Some(prior) = if suffix.is_empty() {
            Some(1usize)
        } else {
            suffix
                .strip_prefix(' ')
                .and_then(|count| count.parse::<usize>().ok())
        }
    {
        name = OsString::from(format!("{prefix} copy {}", prior.saturating_add(index)));
    } else {
        name.push(if index == 1 {
            " copy".into()
        } else {
            format!(" copy {index}")
        });
    }
    if !is_directory && let Some(extension) = source.extension() {
        name.push(".");
        name.push(extension);
    }
    Ok(name)
}

impl Workspace {
    pub(crate) fn tree_target(&self, path: &Path, allow_root: bool) -> Result<PathBuf> {
        let target = absolute(path)?;
        let root = self
            .containing_root(&target)
            .ok_or("只能操作工程内的文件。")?;
        if !allow_root
            && self
                .roots
                .iter()
                .any(|workspace_root| workspace_root.starts_with(&target))
        {
            return Err("只能操作工程内的文件，项目根目录受保护。".into());
        }
        if target
            .strip_prefix(root)
            .map_err(|error| error.to_string())?
            .components()
            .any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
        {
            return Err("版本库元数据目录受保护。".into());
        }
        plain_entry(path).map_err(|error| error.to_string())?;
        Ok(target)
    }

    fn tree_destination(&self, path: &Path) -> Result<PathBuf> {
        let target = self.tree_target(path, true)?;
        if !target.is_dir() {
            return Err("请选择目标文件夹。".into());
        }
        Ok(target)
    }

    fn transfer(&mut self, source: PathBuf, target: PathBuf, copy: bool) -> Result<Value> {
        let is_directory = source.is_dir();
        if is_directory && target.starts_with(&source) {
            return Err("文件夹不能复制或移动到自身内部。".into());
        }
        if !copy && target == source {
            return Ok(json!({"from":source,"path":target}));
        }
        let parent = target.parent().ok_or("目标目录无效。")?;
        if copy {
            let staging = tempfile::tempdir_in(parent).map_err(|error| error.to_string())?;
            let file = staging.path().join("data");
            copy_entry(&source, &file).map_err(|error| format!("复制失败。{error}"))?;
            for index in 0..10_000 {
                let candidate = if index == 0 {
                    target.clone()
                } else {
                    parent.join(copy_name(&source, is_directory, index)?)
                };
                match rename_new(&file, &candidate) {
                    Ok(()) => return Ok(json!({"from":source,"path":candidate})),
                    Err(error)
                        if error.kind() == io::ErrorKind::AlreadyExists || candidate.exists() =>
                    {
                        continue;
                    }
                    Err(error) => return Err(format!("复制失败。{error}")),
                }
            }
            return Err("同名副本过多，请先整理目标目录。".into());
        }
        rename_new(&source, &target).map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists || target.exists() {
                "目标已有同名项，源文件保留。".into()
            } else {
                format!("无法移动或重命名。{error}")
            }
        })?;
        let target = absolute(&target).unwrap_or(target);
        let affected: Vec<_> = self
            .opened
            .keys()
            .filter(|path| path.starts_with(&source))
            .cloned()
            .collect();
        for old_path in affected {
            if let Ok(relative) = old_path.strip_prefix(&source)
                && let Some(bytes) = self.opened.remove(&old_path)
            {
                let new_path = if relative.as_os_str().is_empty() {
                    target.clone()
                } else {
                    target.join(relative)
                };
                if let Some(encoding) = self.encodings.remove(&old_path) {
                    self.encodings.insert(new_path.clone(), encoding);
                }
                self.opened.insert(new_path, bytes);
            }
        }
        Ok(json!({"from":source,"path":target}))
    }

    pub(crate) fn file_action(&mut self, req: Request) -> Result<Value> {
        match req.method.as_str() {
            "treeTarget" => Ok(json!(self.tree_target(&req.path, req.directory)?)),
            "treeCreate" => {
                let target = self
                    .tree_destination(&req.path)?
                    .join(child_name(&req.text)?);
                if req.directory {
                    fs::create_dir(&target).map_err(|error| format!("无法新建文件夹。{error}"))?;
                } else {
                    OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&target)
                        .map_err(|error| format!("无法新建文件。{error}"))?;
                }
                Ok(json!(target))
            }
            "treeRename" => {
                let source = self.tree_target(&req.path, false)?;
                let target = source
                    .parent()
                    .ok_or("源目录无效。")?
                    .join(child_name(&req.text)?);
                self.transfer(source, target, false)
            }
            "treeTransfer" => {
                let source = self.tree_target(&req.path, false)?;
                let target = self
                    .tree_destination(&req.target)?
                    .join(source.file_name().ok_or("源路径无效。")?);
                self.transfer(source, target, req.copy)
            }
            "refreshFile" => {
                if !self.opened.contains_key(&req.path) {
                    return Ok(Value::Null);
                }
                match fs::metadata(&req.path) {
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        return Ok(json!({"missing":true}));
                    }
                    Err(error) => return Err(error.to_string()),
                    Ok(_) => {}
                }
                if let Some(format) = crate::firmware_format(&req.path) {
                    let data = crate::firmware_document(&req.path, format)?;
                    if data.get("version").and_then(Value::as_str) == Some(req.text.as_str()) {
                        return Ok(Value::Null);
                    }
                    self.opened.insert(req.path, Vec::new());
                    return Ok(data);
                }
                let bytes = read_bytes(&req.path)?;
                if req.text == version(&bytes) {
                    return Ok(Value::Null);
                }
                let data = document(
                    &req.path,
                    &bytes,
                    self.encodings.get(&req.path).map(String::as_str),
                )?;
                self.opened.insert(req.path, bytes);
                Ok(data)
            }
            _ => Err("未知的文件操作。".into()),
        }
    }
}
