use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

const OUTPUT_LIMIT: usize = 8 * 1024 * 1024;
const COMPARE_LIMIT: usize = 2 * 1024 * 1024;
const ERROR_LIMIT: usize = 32 * 1024;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Action {
    Status,
    Options,
    Diff,
    History,
    CommitDetails,
    Stashes,
    Blame,
    Worktrees,
    Conflict,
    ResolveConflict,
    Stage,
    Unstage,
    Discard,
    CommitSelected,
    StageAll,
    StageTracked,
    UnstageAll,
    Commit,
    CreateBranch,
    MergeBranch,
    RenameBranch,
    DeleteBranch,
    StashTracked,
    StashAll,
    ApplyStash,
    Switch,
    Fetch,
    Pull,
    Push,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    action: Action,
    directory: PathBuf,
    repository_root: Option<PathBuf>,
    #[serde(default)]
    path: String,
    #[serde(default)]
    paths: Vec<String>,
    #[serde(default)]
    text: String,
    #[serde(default)]
    staged: bool,
    original: Option<String>,
    revision: Option<String>,
    base: Option<String>,
    previous: Option<String>,
    #[serde(default)]
    offset: u32,
    #[serde(default)]
    line: u32,
    contents: Option<String>,
    expected: Option<String>,
    #[serde(default)]
    current: bool,
    #[serde(default)]
    checkout: bool,
    #[serde(default)]
    dirty_paths: Vec<PathBuf>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    path: String,
    original: Option<String>,
    index: char,
    worktree: char,
    conflict: bool,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    branch: Option<String>,
    head: Option<String>,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    unborn: bool,
    entries: Vec<Entry>,
    ignored: Vec<String>,
    signature: String,
}

struct Output {
    success: bool,
    code: Option<i32>,
    stdout: Vec<u8>,
    stderr: String,
}

impl Output {
    fn checked(self) -> Result<String, String> {
        self.checked_raw()
            .map(|output| String::from_utf8_lossy(&output).into_owned())
    }

    fn checked_raw(self) -> Result<Vec<u8>, String> {
        if self.success {
            Ok(self.stdout)
        } else if self.stderr.trim().is_empty() {
            Err(format!(
                "Git 操作失败（退出码 {}）。",
                self.code.unwrap_or(1)
            ))
        } else {
            Err(self.stderr.trim().to_owned())
        }
    }
}

fn bounded_read(mut stream: impl Read, limit: usize) -> io::Result<(Vec<u8>, bool)> {
    let mut bytes = Vec::new();
    stream
        .by_ref()
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)?;
    let overflow = bytes.len() > limit;
    if overflow {
        bytes.truncate(limit);
        io::copy(&mut stream, &mut io::sink())?;
    }
    Ok((bytes, overflow))
}

fn git(directory: &Path, args: &[&str]) -> Result<Output, String> {
    git_with_input(directory, args, None)
}

fn git_with_input(directory: &Path, args: &[&str], input: Option<&[u8]>) -> Result<Output, String> {
    let mut command = Command::new("git");
    command
        .arg("--no-pager")
        .arg("--literal-pathspecs")
        .arg("-C")
        .arg(directory)
        .args(["-c", "core.quotePath=false"])
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_PREFIX",
    ] {
        command.env_remove(key);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            "找不到 Git。请安装 Git 并将它加入 PATH。".to_owned()
        } else {
            format!("无法启动 Git。{error}")
        }
    })?;
    let stdout = child.stdout.take().ok_or("无法读取 Git 输出。")?;
    let stderr = child.stderr.take().ok_or("无法读取 Git 错误输出。")?;
    let stdin = child.stdin.take();
    let (stdout, stderr) = std::thread::scope(|scope| {
        let writer = scope.spawn(move || {
            if let (Some(mut stdin), Some(input)) = (stdin, input) {
                stdin.write_all(input)?;
            }
            Ok::<_, io::Error>(())
        });
        let error_reader = scope.spawn(|| bounded_read(stderr, ERROR_LIMIT));
        let output = bounded_read(stdout, OUTPUT_LIMIT);
        let error = error_reader.join().map_err(|_| "读取 Git 错误输出失败。")?;
        writer
            .join()
            .map_err(|_| "无法发送 Git 文件查询。")?
            .map_err(|error| error.to_string())?;
        Ok::<_, String>((output, error))
    })?;
    let result = child.wait().map_err(|error| error.to_string())?;
    let (stdout, truncated) = stdout.map_err(|error| error.to_string())?;
    if truncated {
        return Err("Git 输出超过 8 MiB，可在终端查看完整结果。".to_owned());
    }
    let (stderr, _) = stderr.map_err(|error| error.to_string())?;
    Ok(Output {
        success: result.success(),
        code: result.code(),
        stdout,
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
    })
}

fn repository(directory: &Path) -> Result<Option<PathBuf>, String> {
    let result = git(directory, &["rev-parse", "--show-toplevel"])?;
    if !result.success && result.stderr.contains("not a git repository") {
        return Ok(None);
    }
    let path = PathBuf::from(result.checked()?.trim_end_matches(['\n', '\r']));
    if !path.is_absolute() {
        return Err("Git 未返回有效的仓库路径。".to_owned());
    }
    Ok(Some(path))
}

fn parse_status(output: &str) -> Result<Status, String> {
    let mut status = Status::default();
    let mut records = output.split_terminator('\0');
    while let Some(record) = records.next() {
        if let Some(header) = record.strip_prefix("# ") {
            if let Some((name, value)) = header.split_once(' ') {
                match name {
                    "branch.head" if value != "(detached)" => {
                        status.branch = Some(value.to_owned())
                    }
                    "branch.upstream" => status.upstream = Some(value.to_owned()),
                    "branch.oid" => {
                        status.unborn = value == "(initial)";
                        if !status.unborn {
                            status.head = Some(value.to_owned());
                        }
                    }
                    "branch.ab" => {
                        if let Some((ahead, behind)) = value.split_once(' ') {
                            status.ahead =
                                ahead.trim_start_matches('+').parse().unwrap_or_default();
                            status.behind =
                                behind.trim_start_matches('-').parse().unwrap_or_default();
                        }
                    }
                    _ => {}
                }
            }
            continue;
        }
        if let Some(path) = record.strip_prefix("! ") {
            status.ignored.push(path.to_owned());
            continue;
        }
        if let Some(path) = record.strip_prefix("? ") {
            status.entries.push(Entry {
                path: path.to_owned(),
                original: None,
                index: '.',
                worktree: '?',
                conflict: false,
            });
            continue;
        }
        let (fields, rename, conflict) = match record.as_bytes().first() {
            Some(b'1') => (9, false, false),
            Some(b'2') => (10, true, false),
            Some(b'u') => (11, false, true),
            _ => return Err("Git 状态记录无效。".to_owned()),
        };
        let mut parts = record.splitn(fields, ' ');
        let mut codes = parts.nth(1).ok_or("Git 状态缺少变更类型。")?.chars();
        let index = codes.next().ok_or("Git 状态缺少暂存状态。")?;
        let worktree = codes.next().ok_or("Git 状态缺少工作区状态。")?;
        let path = parts
            .last()
            .filter(|value| !value.is_empty())
            .ok_or("Git 状态缺少文件名。")?;
        let original = if rename {
            Some(
                records
                    .next()
                    .ok_or("Git 状态缺少重命名前的路径。")?
                    .to_owned(),
            )
        } else {
            None
        };
        status.entries.push(Entry {
            path: path.to_owned(),
            original,
            index,
            worktree,
            conflict,
        });
    }
    Ok(status)
}

fn status(root: &Path, include_ignored: bool) -> Result<Status, String> {
    let value = git(
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "-uall",
            if include_ignored {
                "--ignored=matching"
            } else {
                "--no-ignored"
            },
        ],
    )?
    .checked()?;
    let mut result = parse_status(&value)?;
    let mut hash = DefaultHasher::new();
    value.hash(&mut hash);
    result.signature = format!("{:016x}", hash.finish());
    Ok(result)
}

fn path_in_repository(path: &str) -> Result<&str, String> {
    if path.is_empty()
        || !Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("Git 文件路径无效。".to_owned());
    }
    Ok(path)
}

fn repository_key(path: &Path) -> String {
    let path = path.to_string_lossy().replace('\\', "/");
    #[cfg(windows)]
    let path = path.to_lowercase();
    path.trim_end_matches('/').to_owned()
}

fn protect_dirty(root: &Path, request: &Request, selected: &[&str]) -> Result<(), String> {
    let root_key = repository_key(root);
    let prefix = format!("{root_key}/");
    let selected: std::collections::HashSet<_> = selected
        .iter()
        .map(|path| repository_key(Path::new(path)))
        .collect();
    if request
        .dirty_paths
        .iter()
        .map(|path| repository_key(path))
        .filter_map(|path| path.strip_prefix(&prefix).map(str::to_owned))
        .any(|path| selected.is_empty() || selected.contains(&path))
    {
        return Err("请先保存相关文件的未保存修改，再继续 Git 操作。".to_owned());
    }
    Ok(())
}

#[derive(Serialize)]
struct Stash {
    reference: String,
    id: String,
    message: String,
}

fn stashes(root: &Path) -> Result<Vec<Stash>, String> {
    let output = git(root, &["stash", "list", "--format=%gd%x00%H%x00%gs"])?.checked()?;
    output
        .lines()
        .map(|line| {
            let mut fields = line.splitn(3, '\0');
            let reference = fields.next().ok_or("储藏记录缺少引用。")?.to_owned();
            let id = fields.next().ok_or("储藏记录缺少提交标识。")?;
            let message = fields.next().ok_or("储藏记录缺少说明。")?.to_owned();
            Ok(Stash {
                reference,
                id: commit_hash(id)?.to_owned(),
                message,
            })
        })
        .collect()
}

fn branches(root: &Path) -> Result<Vec<String>, String> {
    Ok(git(
        root,
        &["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"],
    )?
    .checked()?
    .lines()
    .map(str::to_owned)
    .collect())
}

fn remotes(root: &Path) -> Result<Vec<String>, String> {
    Ok(git(root, &["remote"])?
        .checked()?
        .lines()
        .map(str::to_owned)
        .collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Revision {
    path: String,
    text: Option<String>,
    exists: bool,
}

fn revision(path: &str, bytes: Option<&[u8]>) -> Revision {
    let text = bytes.and_then(|bytes| {
        (bytes.len() <= COMPARE_LIMIT)
            .then(|| crate::decode(bytes, None).ok())
            .flatten()
            .map(|data| data.text.into_owned())
    });
    Revision {
        path: path.to_owned(),
        text,
        exists: bytes.is_some(),
    }
}

fn file_revision(root: &Path, path: &str) -> Result<(Revision, Option<PathBuf>), String> {
    let candidate = root.join(path);
    let metadata = match std::fs::symlink_metadata(&candidate) {
        Ok(value) => value,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok((revision(path, None), None));
        }
        Err(error) => return Err(format!("无法读取工作区文件。{error}")),
    };
    let canonical_root = root.canonicalize().map_err(|error| error.to_string())?;
    let canonical_parent = candidate
        .parent()
        .ok_or("Git 文件路径无效。")?
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if !canonical_parent.starts_with(&canonical_root) {
        return Err("无法对比仓库外部的文件。".to_owned());
    }
    if metadata.is_symlink() {
        let target = std::fs::read_link(candidate).map_err(|error| error.to_string())?;
        return Ok((
            revision(path, Some(target.to_string_lossy().as_bytes())),
            None,
        ));
    }
    if !metadata.is_file() || metadata.len() > COMPARE_LIMIT as u64 {
        return Ok((
            Revision {
                path: path.to_owned(),
                text: None,
                exists: true,
            },
            None,
        ));
    }
    let mut text = Vec::new();
    std::fs::File::open(&candidate)
        .and_then(|file| file.take((COMPARE_LIMIT + 1) as u64).read_to_end(&mut text))
        .map_err(|error| format!("无法读取工作区文件。{error}"))?;
    let revision = revision(path, Some(&text));
    let working_path = revision.text.is_some().then_some(candidate);
    Ok((revision, working_path))
}

fn blob_revisions(root: &Path, specs: &[(String, &str)]) -> Result<Vec<Revision>, String> {
    let mut input = String::new();
    for (specifier, _) in specs {
        if specifier.contains(['\n', '\r']) {
            return Err("此 Git 版本无法在对比中读取包含换行符的路径。".to_owned());
        }
        input.push_str(specifier);
        input.push('\n');
    }
    let output =
        git_with_input(root, &["cat-file", "--batch"], Some(input.as_bytes()))?.checked_raw()?;
    let mut remaining = output.as_slice();
    let mut revisions = Vec::with_capacity(specs.len());
    for (specifier, path) in specs {
        let missing = format!("{specifier} missing\n");
        if let Some(rest) = remaining.strip_prefix(missing.as_bytes()) {
            revisions.push(revision(path, None));
            remaining = rest;
            continue;
        }
        let delimiter = remaining
            .iter()
            .position(|byte| *byte == b'\n')
            .ok_or("Git 未返回完整的文件版本。")?;
        let (header, contents) = remaining.split_at(delimiter);
        let header = std::str::from_utf8(header).map_err(|_| "无法读取 Git 文件版本。")?;
        let mut fields = header.split(' ');
        let kind = fields.nth(1).ok_or("Git 文件版本缺少类型。")?;
        let length: usize = fields
            .next()
            .and_then(|size| size.parse().ok())
            .ok_or("Git 文件版本大小无效。")?;
        let contents = contents.get(1..).ok_or("Git 未返回文件内容。")?;
        let bytes = contents.get(..length).ok_or("Git 文件内容不完整。")?;
        remaining = contents
            .get(length..)
            .and_then(|tail| tail.strip_prefix(b"\n"))
            .ok_or("Git 文件版本格式无效。")?;
        revisions.push(if kind == "blob" {
            revision(path, Some(bytes))
        } else {
            Revision {
                path: (*path).to_owned(),
                text: None,
                exists: true,
            }
        });
    }
    Ok(revisions)
}

const HISTORY_PAGE: u32 = 80;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryCommit<'a> {
    id: &'a str,
    short_id: &'a str,
    author: &'a str,
    date: &'a str,
    refs: &'a str,
    subject: &'a str,
    has_parents: bool,
    graph: Vec<&'a str>,
}

fn history(root: &Path, request: &Request) -> Result<Value, String> {
    let limit = request
        .offset
        .checked_add(HISTORY_PAGE + 1)
        .ok_or("历史页码无效。")?;
    let mut arguments = vec![
        "log",
        "--graph",
        "--topo-order",
        "--color=always",
        "--decorate=short",
        "--no-show-signature",
        "--no-notes",
        "--encoding=UTF-8",
        "--format=%x00%H%x00%P%x00%h%x00%an%x00%aI%x00%D%x00%s%x00",
        "-n",
    ];
    let limit_string = limit.to_string();
    arguments.push(&limit_string);
    if request.current {
        if !git(root, &["rev-parse", "--verify", "--quiet", "HEAD"])?.success {
            return Ok(json!({ "commits": [], "next": null }));
        }
        arguments.push("HEAD");
    } else {
        arguments.extend(["--exclude=refs/stash", "--exclude=refs/notes/*", "--all"]);
    }
    arguments.push("--");
    let output = git(root, &arguments)?.checked()?;
    let mut commits = Vec::<HistoryCommit>::new();
    for line in output.lines() {
        let Some((graph, record)) = line.split_once('\0') else {
            if let Some(previous) = commits.last_mut() {
                previous.graph.push(line.trim_end());
            }
            continue;
        };
        let fields: Vec<_> = record.split('\0').collect();
        let [id, parents, short_id, author, date, refs, subject, ""] = fields.as_slice() else {
            return Err("Git 提交记录格式无效。".to_owned());
        };
        commits.push(HistoryCommit {
            id,
            short_id,
            author,
            date,
            refs,
            subject,
            has_parents: !parents.is_empty(),
            graph: vec![graph.trim_end()],
        });
    }
    if let Some(previous) = request.previous.as_deref()
        && !request
            .offset
            .checked_sub(1)
            .and_then(|index| commits.get(index as usize))
            .is_some_and(|commit| commit.id == previous)
    {
        return Err("提交历史已变化，请刷新后继续。".to_owned());
    }
    let has_more = commits.len() == limit as usize;
    let page = commits
        .into_iter()
        .skip(request.offset as usize)
        .take(HISTORY_PAGE as usize)
        .collect::<Vec<_>>();
    Ok(json!({ "commits": page, "next": has_more.then_some(limit - 1) }))
}

fn commit_hash(hash: &str) -> Result<&str, String> {
    if matches!(hash.len(), 40 | 64) && hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(hash)
    } else {
        Err("Git 提交标识无效。".to_owned())
    }
}

fn commit_details(root: &Path, request: &Request) -> Result<Value, String> {
    let revision = commit_hash(request.revision.as_deref().unwrap_or_default())?;
    let details = git(
        root,
        &[
            "show",
            "-s",
            "--no-notes",
            "--no-show-signature",
            "--format=%P%x00%B",
            revision,
            "--",
        ],
    )?
    .checked()?;
    let (parents, message) = details.split_once('\0').ok_or("无法读取提交详情。")?;
    let base = parents.split_whitespace().next();
    let output = if let Some(base) = base {
        git(
            root,
            &[
                "diff",
                "--name-status",
                "--no-ext-diff",
                "--no-color",
                "-z",
                "-M",
                base,
                revision,
                "--",
            ],
        )?
    } else {
        git(
            root,
            &[
                "diff-tree",
                "--root",
                "--no-commit-id",
                "-r",
                "--name-status",
                "-z",
                "-M",
                revision,
                "--",
            ],
        )?
    }
    .checked()?;
    let mut entries = output.split_terminator('\0');
    let mut files = Vec::new();
    while let Some(status) = entries.next() {
        let kind = status.chars().next().ok_or("Git 文件变更类型无效。")?;
        let first = entries.next().ok_or("Git 文件变更缺少路径。")?;
        let (path, original) = if matches!(kind, 'R' | 'C') {
            (
                entries.next().ok_or("Git 文件变更缺少新路径。")?,
                Some(first),
            )
        } else {
            (first, None)
        };
        files.push(json!({ "path": path, "original": original, "kind": kind }));
    }
    Ok(
        json!({ "base": base, "message": message.trim_end(), "files": files, "parentCount": parents.split_whitespace().count() }),
    )
}

fn historical_diff(
    root: &Path,
    request: &Request,
    revision: &str,
    path: &str,
    previous: &str,
) -> Result<Value, String> {
    let revision = commit_hash(revision)?;
    let mut specifiers = Vec::new();
    if let Some(base) = request.base.as_deref() {
        specifiers.push((format!("{}:{previous}", commit_hash(base)?), previous));
    }
    specifiers.push((format!("{revision}:{path}"), path));
    let mut versions = blob_revisions(root, &specifiers)?.into_iter();
    let left = if request.base.is_some() {
        versions.next().ok_or("缺少父提交版本。")?
    } else {
        self::revision(previous, None)
    };
    let right = versions.next().ok_or("缺少提交版本。")?;
    Ok(json!({ "left": left, "right": right, "workingPath": null }))
}

fn diff(root: &Path, request: &Request) -> Result<Value, String> {
    let path = path_in_repository(&request.path)?;
    let previous = request
        .original
        .as_deref()
        .map(path_in_repository)
        .transpose()?
        .unwrap_or(path);
    if let Some(revision) = request.revision.as_deref() {
        return historical_diff(root, request, revision, path, previous);
    }
    let left;
    let right;
    let working_path;
    if request.staged {
        working_path = None;
        let specifiers = [
            (format!("HEAD:{previous}"), previous),
            (format!(":{path}"), path),
        ];
        let mut revisions = blob_revisions(root, &specifiers)?.into_iter();
        left = revisions.next().ok_or("缺少上次提交版本。")?;
        right = revisions.next().ok_or("缺少暂存版本。")?;
    } else {
        let specifiers = [(format!(":{previous}"), previous)];
        left = blob_revisions(root, &specifiers)?
            .into_iter()
            .next()
            .ok_or("缺少暂存版本。")?;
        (right, working_path) = file_revision(root, path)?;
    }
    Ok(json!({ "left": left, "right": right, "workingPath": working_path }))
}

fn selected_operation(root: &Path, request: &Request, state: &Status) -> Result<String, String> {
    let paths = if request.paths.is_empty() {
        std::slice::from_ref(&request.path)
    } else {
        &request.paths
    };
    let by_path: std::collections::HashMap<_, _> = state
        .entries
        .iter()
        .filter(|entry| {
            if request.action == Action::Unstage {
                entry.index != '.'
            } else {
                entry.worktree != '.'
            }
        })
        .map(|entry| (entry.path.as_str(), entry))
        .collect();
    let mut tracked = Vec::new();
    let mut untracked = Vec::new();
    for path in paths {
        let path = path_in_repository(path)?;
        let entry = by_path
            .get(path)
            .ok_or("选中的文件变更已更新，请刷新列表。")?;
        if entry.conflict {
            return Err("请先解决选中文件的冲突。".to_owned());
        }
        if entry.worktree == '?' {
            untracked.push(path);
        } else {
            tracked.push(path);
        }
        if let Some(original) = &entry.original
            && (request.action == Action::Unstage || entry.worktree == 'R')
        {
            tracked.push(path_in_repository(original)?);
        }
    }
    tracked.sort_unstable();
    tracked.dedup();
    untracked.sort_unstable();
    untracked.dedup();
    let selected: Vec<_> = tracked.iter().chain(&untracked).copied().collect();
    if request.action != Action::Unstage {
        protect_dirty(root, request, &selected)?;
    }
    match request.action {
        Action::Stage => git_paths(root, &["add", "-A"], &selected),
        Action::Unstage if state.unborn => git_paths(root, &["reset", "-q"], &selected),
        Action::Unstage => git_paths(root, &["restore", "--staged"], &selected),
        Action::Discard => {
            if !tracked.is_empty() {
                git_paths(root, &["restore", "--worktree"], &tracked)?;
            }
            if !untracked.is_empty() {
                git_paths(root, &["clean", "-f"], &untracked)?;
            }
            Ok(String::new())
        }
        Action::CommitSelected => {
            let message = request.text.trim();
            if message.is_empty() {
                return Err("请输入提交说明。".to_owned());
            }
            if !untracked.is_empty() {
                git_paths(root, &["add", "--intent-to-add"], &untracked)?;
            }
            git_paths(root, &["commit", "--only", "-m", message], &selected)
        }
        _ => Err("Git 操作无效。".to_owned()),
    }
}

fn git_paths(root: &Path, options: &[&str], paths: &[&str]) -> Result<String, String> {
    let mut args = options.to_vec();
    args.push("--");
    args.extend_from_slice(paths);
    git(root, &args)?.checked()
}

fn worktrees(root: &Path) -> Result<Value, String> {
    let nul_output = git(root, &["worktree", "list", "--porcelain", "-z"])?;
    let (output, record_separator, field_separator) =
        if !nul_output.success && nul_output.stderr.contains("unknown switch `z'") {
            let legacy = git(root, &["worktree", "list", "--porcelain"])?.checked()?;
            (legacy.replace("\r\n", "\n"), "\n\n", '\n')
        } else {
            (nul_output.checked()?, "\0\0", '\0')
        };
    let current = repository_key(root);
    let mut entries = Vec::new();
    for record in output.split(record_separator) {
        let mut fields = record.split_terminator(field_separator);
        let Some(path) = fields
            .next()
            .and_then(|field| field.strip_prefix("worktree "))
        else {
            continue;
        };
        let mut entry =
            json!({ "path": path, "current": repository_key(Path::new(path)) == current });
        for field in fields {
            let (key, value) = field.split_once(' ').unwrap_or((field, ""));
            match key {
                "HEAD" => entry["head"] = json!(value),
                "branch" => {
                    entry["branch"] = json!(value.strip_prefix("refs/heads/").unwrap_or(value))
                }
                "locked" | "prunable" | "bare" | "detached" => entry[key] = json!(true),
                _ => {}
            }
        }
        entries.push(entry);
    }
    Ok(json!(entries))
}

fn blame(root: &Path, request: &Request) -> Result<Value, String> {
    let path = path_in_repository(&request.path)?;
    if request.line == 0 {
        return Err("请选择有效的文件行。".to_owned());
    }
    let line = format!("{},{}", request.line, request.line);
    let mut args = vec!["blame", "--line-porcelain", "-L", &line];
    if let Some(contents) = request.contents.as_deref() {
        if contents.len() > COMPARE_LIMIT {
            return Err("文件草稿超过 2 MiB，请保存后再追溯。".to_owned());
        }
        args.extend(["--contents", "-"]);
    }
    args.extend(["--", path]);
    let output = git_with_input(root, &args, request.contents.as_deref().map(str::as_bytes))?;
    let beyond_end = output.stderr.lines().any(|message| {
        message
            .strip_prefix("fatal: file ")
            .and_then(|message| message.rsplit_once(" has only "))
            .and_then(|(_, count)| count.split_whitespace().next())
            .and_then(|count| count.parse::<u32>().ok())
            .is_some_and(|count| request.line > count)
    });
    if !output.success
        && (beyond_end
            || ["no such path", "no such ref: HEAD", "bad revision 'HEAD'"]
                .iter()
                .any(|message| output.stderr.contains(message)))
    {
        return Ok(json!({ "line": request.line }));
    }
    let output = output.checked()?;
    let mut lines = output.lines();
    let mut header = lines
        .next()
        .ok_or("无法读取逐行追溯结果。")?
        .split_whitespace();
    let id = commit_hash(header.next().ok_or("逐行追溯缺少提交标识。")?)?;
    if id.bytes().all(|byte| byte == b'0') {
        return Ok(json!({ "line": request.line }));
    }
    let original_line = header.next().and_then(|value| value.parse::<u32>().ok());
    let mut author = None;
    let mut author_time = None;
    let mut subject = None;
    for line in lines {
        if let Some(value) = line.strip_prefix("author ") {
            author = Some(value);
        } else if let Some(value) = line.strip_prefix("author-time ") {
            author_time = value.parse::<i64>().ok();
        } else if let Some(value) = line.strip_prefix("summary ") {
            subject = Some(value);
        }
    }
    Ok(json!({
        "line": request.line, "id": id, "originalLine": original_line,
        "author": author, "authorTime": author_time, "subject": subject,
    }))
}

struct ConflictIndex {
    stages: [Option<(String, String)>; 3],
    signature: String,
}

fn conflict_index(root: &Path, path: &str) -> Result<ConflictIndex, String> {
    let output = git(root, &["ls-files", "--unmerged", "-z", "--", path])?.checked()?;
    if output.is_empty() {
        return Err("此文件的冲突状态已变化，请刷新后重试。".to_owned());
    }
    let mut stages = [None, None, None];
    for entry in output.split_terminator('\0') {
        let (header, returned_path) = entry.split_once('\t').ok_or("Git 冲突索引无效。")?;
        if returned_path != path {
            return Err("Git 返回的冲突文件与选中路径不同。".to_owned());
        }
        let mut fields = header.split_whitespace();
        let mode = fields.next().ok_or("Git 冲突缺少文件类型。")?;
        let id = commit_hash(fields.next().ok_or("Git 冲突缺少版本。")?)?;
        let stage = match fields.next() {
            Some("1") => 0,
            Some("2") => 1,
            Some("3") => 2,
            _ => return Err("Git 冲突版本无效。".to_owned()),
        };
        stages[stage] = Some((mode.to_owned(), id.to_owned()));
    }
    let mut hash = DefaultHasher::new();
    output.hash(&mut hash);
    Ok(ConflictIndex {
        stages,
        signature: format!("{:016x}", hash.finish()),
    })
}

fn conflict_marker_size(root: &Path, path: &str) -> Result<usize, String> {
    let attributes = git(
        root,
        &["check-attr", "-z", "conflict-marker-size", "--", path],
    )?
    .checked()?;
    Ok(attributes
        .split('\0')
        .nth(2)
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|length| *length > 0)
        .unwrap_or(7))
}

fn conflict_revision(
    root: &Path,
    path: &str,
    entry: Option<&(String, String)>,
) -> Result<Revision, String> {
    let Some((mode, id)) = entry else {
        return Ok(revision(path, None));
    };
    if matches!(mode.as_str(), "100644" | "100755") {
        let size = git(root, &["cat-file", "-s", id])?
            .checked()?
            .trim()
            .parse::<usize>()
            .map_err(|_| "Git 冲突文件大小无效。")?;
        if size <= COMPARE_LIMIT {
            let contents = git(root, &["cat-file", "blob", id])?.checked_raw()?;
            return Ok(revision(path, Some(&contents)));
        }
    }
    Ok(Revision {
        path: path.to_owned(),
        text: None,
        exists: true,
    })
}

fn conflict_source(root: &Path, references: &[&str]) -> Result<Option<Value>, String> {
    for reference in references {
        let output = git(
            root,
            &[
                "show",
                "-s",
                "--no-show-signature",
                "--format=%H%x00%h%x00%an",
                reference,
                "--",
            ],
        )?;
        if !output.success {
            continue;
        }
        let record = output.checked()?;
        let mut fields = record.trim_end_matches(['\r', '\n']).splitn(3, '\0');
        let id = commit_hash(fields.next().ok_or("Git 冲突来源缺少提交标识。")?)?;
        let short_id = fields.next().ok_or("Git 冲突来源缺少短提交号。")?;
        let author = fields.next().ok_or("Git 冲突来源缺少提交作者。")?;
        return Ok(Some(
            json!({ "id": id, "shortId": short_id, "author": author }),
        ));
    }
    Ok(None)
}

fn conflict(root: &Path, request: &Request) -> Result<Value, String> {
    let path = path_in_repository(&request.path)?;
    let index = conflict_index(root, path)?;
    let (working, working_path) = file_revision(root, path)?;
    let [base, current, incoming] = &index.stages;
    Ok(json!({
        "markerSize": conflict_marker_size(root, path)?,
        "signature": index.signature,
        "base": conflict_revision(root, path, base.as_ref())?,
        "left": conflict_revision(root, path, current.as_ref())?,
        "right": conflict_revision(root, path, incoming.as_ref())?,
        "leftSource": conflict_source(root, &["HEAD"])?,
        "rightSource": conflict_source(root, &["MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD"])?,
        "working": working, "workingPath": working_path,
        "canChooseVersion": index.stages.iter().flatten().all(|(mode, _)| mode != "160000"),
    }))
}

fn remaining_conflict_markers(text: &str, length: usize) -> bool {
    text.lines().any(|line| {
        let line = line.trim_start_matches('\u{feff}');
        let Some(&byte) = line.as_bytes().first() else {
            return false;
        };
        if !matches!(byte, b'<' | b'>' | b'|') {
            return false;
        }
        let count = line.bytes().take_while(|current| *current == byte).count();
        count == length && (line.len() == count || line.as_bytes().get(count) == Some(&b' '))
    })
}

fn resolve_conflict(root: &Path, request: &Request) -> Result<String, String> {
    let path = path_in_repository(&request.path)?;
    let index = conflict_index(root, path)?;
    if request.expected.as_deref() != Some(&index.signature) {
        return Err("冲突版本已更新，请重新打开此文件。".to_owned());
    }
    protect_dirty(root, request, &[path])?;
    match request.text.as_str() {
        "current" | "incoming" => {
            let current = request.text == "current";
            if index
                .stages
                .iter()
                .flatten()
                .any(|(mode, _)| mode == "160000")
            {
                return Err("请在终端处理子模块冲突。".to_owned());
            }
            let stage = if current { 1 } else { 2 };
            let Some((mode, id)) = &index.stages[stage] else {
                return git_paths(root, &["rm", "--force"], &[path]);
            };
            let side = if current { "--ours" } else { "--theirs" };
            git_paths(root, &["checkout", side], &[path])?;
            // Stage the chosen blob even when checkout filters change the working copy bytes.
            let record = format!("{mode} {id}\t{path}\0");
            return git_with_input(
                root,
                &["update-index", "-z", "--index-info"],
                Some(record.as_bytes()),
            )?
            .checked();
        }
        "result" => {
            let (working, working_path) = file_revision(root, path)?;
            let (Some(text), Some(_)) = (working.text, working_path) else {
                return Err("请先保存可编辑的合并结果，或者选择一个文件版本。".to_owned());
            };
            if remaining_conflict_markers(&text, conflict_marker_size(root, path)?) {
                return Err("此文件还有未处理的冲突标记。".to_owned());
            }
            let normalized = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
            if request.contents.as_deref() != Some(normalized.as_str()) {
                return Err("磁盘上的合并结果已变化，请重新打开文件核对。".to_owned());
            }
        }
        _ => return Err("请选择有效的冲突处理方式。".to_owned()),
    }
    git_paths(root, &["add", "--all"], &[path])
}

fn operation(request: Request) -> Result<Value, String> {
    let Some(root) = repository(&request.directory)? else {
        return if request.action == Action::Status {
            Ok(Value::Null)
        } else {
            Err("当前文件夹不在 Git 仓库内。".to_owned())
        };
    };
    let actual = repository_key(&root);
    let project = repository_key(&request.directory);
    if actual != project && !project.starts_with(&format!("{actual}/")) {
        return Err("Git 仓库不包含当前工程。".to_owned());
    }
    // Git may now find a different ancestor than the one the user reviewed.
    let expected = request
        .repository_root
        .as_deref()
        .unwrap_or(&request.directory);
    if request.action == Action::Status {
        if actual != project && actual != repository_key(expected) {
            return Ok(json!({ "parentRoot": root }));
        }
    } else if actual != repository_key(expected) {
        return Err("Git 仓库已变化或尚未启用，请刷新源代码管理。".to_owned());
    }
    if request.action == Action::Options && request.current {
        let output = git(
            &root,
            &[
                "for-each-ref",
                "--format=%(refname:lstrip=2)%09%(objectname)",
                "refs/heads",
            ],
        )?
        .checked()?;
        let branches: Vec<_> = output
            .lines()
            .filter_map(|line| line.split_once('\t'))
            .map(|(name, id)| json!({ "name": name, "id": id }))
            .collect();
        return Ok(json!(branches));
    }
    if request.action == Action::Options {
        return Ok(json!({ "branches": branches(&root)?, "remotes": remotes(&root)? }));
    }
    match request.action {
        Action::Diff => return diff(&root, &request),
        Action::History => return history(&root, &request),
        Action::CommitDetails => return commit_details(&root, &request),
        Action::Stashes => return Ok(json!(stashes(&root)?)),
        Action::Worktrees => return worktrees(&root),
        Action::Blame => return blame(&root, &request),
        Action::Conflict => return conflict(&root, &request),
        Action::ResolveConflict => return Ok(json!(resolve_conflict(&root, &request)?)),
        _ => {}
    }
    let state = status(&root, request.action == Action::Status)?;
    if matches!(
        request.action,
        Action::MergeBranch | Action::DeleteBranch | Action::RenameBranch
    ) {
        if state.unborn
            || state.branch.is_none()
            || state.head.is_none()
            || request.expected != state.head
            || request.previous != state.branch
        {
            return Err("当前分支或提交已变化，请重新选择。".to_owned());
        }
        if state.entries.iter().any(|item| item.conflict) {
            return Err("请先处理现有合并冲突。".to_owned());
        }
    }
    let output = match request.action {
        Action::Status => {
            return Ok(json!({
                "root": root, "status": state,
            }));
        }
        Action::Diff
        | Action::Options
        | Action::History
        | Action::CommitDetails
        | Action::Stashes
        | Action::Blame
        | Action::Worktrees
        | Action::Conflict
        | Action::ResolveConflict => {
            return Err("Git 操作无效。".to_owned());
        }
        Action::Stage | Action::Unstage | Action::Discard | Action::CommitSelected => {
            selected_operation(&root, &request, &state)?
        }
        Action::StageAll | Action::StageTracked => {
            protect_dirty(&root, &request, &[])?;
            if state.entries.iter().any(|entry| entry.conflict) {
                return Err("请先处理冲突，再批量暂存。".to_owned());
            }
            let flag = if request.action == Action::StageAll {
                "-A"
            } else {
                "-u"
            };
            git(&root, &["add", flag, "--", "."])?.checked()?
        }
        Action::UnstageAll => {
            if state.entries.iter().any(|entry| entry.conflict) {
                return Err("请先处理冲突，再取消全部暂存。".to_owned());
            }
            if state.unborn {
                git(&root, &["reset", "-q", "--", "."])?.checked()?
            } else {
                git(&root, &["restore", "--staged", "--", "."])?.checked()?
            }
        }
        Action::Commit => {
            if request.text.trim().is_empty() {
                return Err("请输入提交说明。".to_owned());
            }
            if !state
                .entries
                .iter()
                .any(|entry| entry.index != '.' && !entry.conflict)
            {
                return Err("没有可提交的已暂存变更。".to_owned());
            }
            git(&root, &["commit", "-m", request.text.trim()])?.checked()?
        }
        Action::MergeBranch | Action::DeleteBranch => {
            let target = branches(&root)?
                .into_iter()
                .find(|branch| branch == &request.text && Some(branch) != state.branch.as_ref())
                .ok_or("请选择另一个本地分支。")?;
            let reference = format!("refs/heads/{target}");
            let tip = git(&root, &["rev-parse", "--verify", &reference])?.checked()?;
            if request.revision.as_deref() != Some(tip.trim()) {
                return Err("所选分支的提交已变化，请重新选择。".to_owned());
            }
            if request.action == Action::DeleteBranch {
                let merged = git(&root, &["merge-base", "--is-ancestor", &reference, "HEAD"])?;
                if merged.code == Some(1) {
                    return Err("该分支尚未合入当前分支，已保留。".to_owned());
                }
                merged.checked()?;
                git(&root, &["branch", "-d", "--", &target])?.checked()?
            } else {
                protect_dirty(&root, &request, &[])?;
                if state.entries.iter().any(|entry| entry.worktree != '?') {
                    return Err("请先提交或储藏已跟踪的变更，再合并分支。".to_owned());
                }
                let merge = git(
                    &root,
                    &["merge", "--no-edit", "--no-autostash", "--", &reference],
                )?;
                if !merge.success
                    && status(&root, false)?
                        .entries
                        .iter()
                        .any(|entry| entry.conflict)
                {
                    return Err("合并遇到冲突，请在源代码管理的冲突文件中处理。".to_owned());
                }
                merge.checked()?
            }
        }
        Action::CreateBranch | Action::RenameBranch => {
            if state.unborn {
                return Err("请先创建第一个提交。".to_owned());
            }
            let name = request.text.trim();
            if name.is_empty() || name.starts_with('-') || name.contains(['\n', '\r']) {
                return Err("请输入有效的分支名称。".to_owned());
            }
            let validated = git(&root, &["check-ref-format", "--branch", name])?.checked()?;
            if validated.trim_end() != name {
                return Err("请输入要创建的分支名称。".to_owned());
            }
            if request.action == Action::RenameBranch {
                let current = state.branch.as_deref().ok_or("请先切换到本地分支。")?;
                git(&root, &["branch", "-m", "--", current, name])?.checked()?
            } else if request.checkout {
                protect_dirty(&root, &request, &[])?;
                git(&root, &["switch", "-c", name, "--"])?.checked()?
            } else {
                git(&root, &["branch", "--", name])?.checked()?
            }
        }
        Action::StashTracked | Action::StashAll => {
            protect_dirty(&root, &request, &[])?;
            if state.unborn {
                return Err("请先创建第一个提交。".to_owned());
            }
            if state.entries.iter().any(|entry| entry.conflict) {
                return Err("请先解决冲突，再储藏变更。".to_owned());
            }
            if !state
                .entries
                .iter()
                .any(|entry| request.action == Action::StashAll || entry.worktree != '?')
            {
                return Err("没有可以储藏的变更。".to_owned());
            }
            let mut args = vec!["stash", "push"];
            if request.action == Action::StashAll {
                args.push("--include-untracked");
            }
            if !request.text.trim().is_empty() {
                args.extend(["-m", request.text.trim()]);
            }
            git(&root, &args)?.checked()?
        }
        Action::ApplyStash => {
            protect_dirty(&root, &request, &[])?;
            if state.entries.iter().any(|entry| entry.conflict) {
                return Err("请先解决冲突，再应用储藏。".to_owned());
            }
            let id = commit_hash(&request.text)?;
            if !stashes(&root)?.iter().any(|stash| stash.id == id) {
                return Err("储藏列表已变化，请重新选择。".to_owned());
            }
            git(&root, &["stash", "apply", "--index", id])?.checked()?
        }
        Action::Switch => {
            protect_dirty(&root, &request, &[])?;
            let target = branches(&root)?
                .into_iter()
                .find(|branch| branch == &request.text)
                .ok_or("找不到所选本地分支。")?;
            git(&root, &["switch", "--no-guess", "--", &target])?.checked()?
        }
        Action::Fetch => {
            let remote = remotes(&root)?
                .into_iter()
                .find(|remote| remote == &request.text)
                .ok_or("所选远端不存在。")?;
            git(&root, &["fetch", "--no-recurse-submodules", "--", &remote])?.checked()?
        }
        Action::Pull => {
            protect_dirty(&root, &request, &[])?;
            if state.upstream.is_none() {
                return Err("当前分支尚未跟踪远端分支。".to_owned());
            }
            git(
                &root,
                &[
                    "pull",
                    "--ff-only",
                    "--no-rebase",
                    "--no-autostash",
                    "--no-recurse-submodules",
                ],
            )?
            .checked()?
        }
        Action::Push => {
            let branch = state.branch.ok_or("请先切换到本地分支。")?;
            if state.unborn {
                return Err("请先创建一个提交。".to_owned());
            }
            let (remote, target) = if state.upstream.is_some() {
                let pull_remote = git(
                    &root,
                    &["config", "--get", &format!("branch.{branch}.remote")],
                )?
                .checked()?;
                let pull_target = git(
                    &root,
                    &["config", "--get", &format!("branch.{branch}.merge")],
                )?
                .checked()?;
                (pull_remote.trim().to_owned(), pull_target.trim().to_owned())
            } else {
                (request.text.clone(), format!("refs/heads/{branch}"))
            };
            if !remotes(&root)?.contains(&remote) || !target.starts_with("refs/heads/") {
                return Err("所选远端或远端分支无效。".to_owned());
            }
            let target = format!("HEAD:{target}");
            let mut args = vec!["push", "--no-follow-tags"];
            if state.upstream.is_none() {
                args.push("--set-upstream");
            }
            args.extend(["--", &remote, &target]);
            git(&root, &args)?.checked()?
        }
    };
    Ok(json!(output))
}

pub fn service() -> io::Result<()> {
    let result = serde_json::from_reader(io::stdin().lock())
        .map_err(|error| format!("Git 请求无效。{error}"))
        .and_then(operation);
    let reply = match result {
        Ok(value) => json!({ "value": value }),
        Err(error) => json!({ "error": error }),
    };
    serde_json::to_writer(io::stdout().lock(), &reply).map_err(io::Error::other)
}
