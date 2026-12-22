#[cfg(windows)]
use super::is_link;
use super::{Collector, FileMatcher, Request, Result, named, overlay_in_scope};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

const INDEX_BUDGET: usize = 128 * 1024 * 1024;
const WARM_DIRECTORIES: usize = 512;
const WARM_DURATION: Duration = Duration::from_millis(250);

#[derive(Clone, Default)]
pub(crate) struct DirectoryCache(Arc<Mutex<DirectoryEntries>>);

#[derive(Default)]
struct DirectoryEntries {
    version: Option<u64>,
    listings: HashMap<PathBuf, Listing>,
    bytes: usize,
}

impl DirectoryCache {
    pub(crate) fn read(&self, path: &Path, generation: Option<u64>) -> Listing {
        let Some(version) = generation else {
            return list(path);
        };
        if let Ok(cache) = self.0.lock()
            && cache.version == Some(version)
            && let Some(listing) = cache.listings.get(path)
        {
            return listing.clone();
        }
        let listing = list(path);
        if !listing.incomplete
            && let Ok(mut cache) = self.0.lock()
        {
            if cache.version.is_none_or(|old| old < version) {
                *cache = DirectoryEntries {
                    version: Some(version),
                    ..DirectoryEntries::default()
                };
            }
            // Bound the shared tree cache separately from the compact filename index.
            if cache.version == Some(version)
                && cache.listings.len() < 2048
                && cache.bytes < 4 * 1024 * 1024
            {
                let bytes = listing.files.len()
                    + path.as_os_str().len()
                    + listing
                        .children
                        .iter()
                        .map(|child| child.as_os_str().len() + 32)
                        .sum::<usize>();
                if bytes < 256 * 1024 {
                    cache.bytes += bytes;
                    cache.listings.insert(path.to_owned(), listing.clone());
                }
            }
        }
        listing
    }
    pub(crate) fn clear(&self) {
        if let Ok(mut cache) = self.0.lock() {
            *cache = DirectoryEntries::default();
        }
    }
}
#[derive(Default)]
pub(crate) struct FileIndex {
    directories: DirectoryCache,
    previous: HashMap<Box<str>, Group>,
    restore_pending: bool,
    cache: PathBuf,
    saved_at: Option<Instant>,
    writer: CacheWriter,
    dirty: bool,
    roots: Vec<PathBuf>,
    generation: Option<u64>,
    pending: VecDeque<PathBuf>,
    // Generated output trees frequently repeat the same file names in thousands of directories.
    groups: HashMap<Box<str>, Group>,
    bytes: usize,
    incomplete: Vec<PathBuf>,
    retry_after: Option<Instant>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Group {
    directories: Arc<Vec<Box<Path>>>,
}

#[derive(Default)]
struct CacheWriter(Option<std::thread::JoinHandle<()>>);

impl Drop for CacheWriter {
    fn drop(&mut self) {
        if let Some(worker) = self.0.take()
            && worker.join().is_err()
        {
            eprintln!("写入文件索引的线程意外退出。");
        }
    }
}

fn store_snapshot(
    path: &Path,
    roots: &[PathBuf],
    groups: &HashMap<Box<str>, Group>,
) -> std::io::Result<()> {
    use std::io::Write;
    let Some(parent) = path.parent() else {
        return Ok(());
    };
    std::fs::create_dir_all(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    let mut writer = std::io::BufWriter::with_capacity(256 * 1024, temp.as_file_mut());
    serde_json::to_writer(&mut writer, &(roots, groups))?;
    writer.flush()?;
    drop(writer);
    temp.persist(path)?;
    Ok(())
}

#[derive(Default, Clone)]
pub(crate) struct Listing {
    pub(crate) files: String,
    pub(crate) children: Vec<PathBuf>,
    pub(crate) incomplete: bool,
}

fn list(directory: &Path) -> Listing {
    let mut listing = Listing::default();
    let entries = match std::fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(_) => {
            listing.incomplete = true;
            return listing;
        }
    };
    for entry in entries {
        let Ok(entry) = entry else {
            listing.incomplete = true;
            continue;
        };
        let name = entry.file_name();
        if named(&name, ".git") {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            listing.incomplete = true;
            continue;
        };
        if kind.is_symlink() {
            continue;
        }
        #[cfg(windows)]
        match entry.metadata() {
            Ok(metadata) if is_link(&metadata) => continue,
            Err(_) => {
                listing.incomplete = true;
                continue;
            }
            _ => {}
        }
        if kind.is_dir() {
            listing.children.push(entry.path());
        } else if kind.is_file() {
            listing.files.push_str(&name.to_string_lossy());
            listing.files.push('\0');
        }
    }
    listing
}

struct Query<'a> {
    request: &'a Request,
    preview: bool,
    matcher: FileMatcher,
    unmatched: HashSet<Box<str>>,
    roots: &'a [PathBuf],
    collector: &'a mut Collector,
}

impl Query<'_> {
    fn collect_directory(&mut self, files: &str, directory: &Path, current: &impl Fn() -> bool) {
        let cacheable = files.len() <= 256;
        if files.is_empty() || (cacheable && self.unmatched.contains(files)) {
            return;
        }
        // Only a name miss can be reused. The same name may match in another directory.
        let matched = self.collect(files, &[directory], current);
        if !matched && cacheable && self.unmatched.len() < 2048 {
            self.unmatched.insert(files.into());
        }
    }

    fn collect(
        &mut self,
        files: &str,
        directories: &[impl AsRef<Path>],
        current: &impl Fn() -> bool,
    ) -> bool {
        let mut matched = false;
        for name in files.split_terminator('\0') {
            if !current() {
                return true;
            }
            let Some(score) = self.matcher.score(name) else {
                continue;
            };
            matched = true;
            for directory in directories {
                let Some(score) = self
                    .matcher
                    .in_directory(score, directory.as_ref(), self.roots)
                else {
                    continue;
                };
                if !current() {
                    return true;
                }
                if self
                    .collector
                    .add_file(score, || directory.as_ref().join(name))
                    && !self.preview
                    && self.request.progress
                {
                    self.collector.publish_names(self.request.id);
                }
            }
        }
        matched
    }
}

impl FileIndex {
    pub(crate) fn with_directories(directories: DirectoryCache) -> Self {
        Self {
            directories,
            ..Self::default()
        }
    }

    fn restore(&mut self, cache: &Path) {
        if cache.as_os_str().is_empty() {
            return;
        }
        let result = (|| -> std::io::Result<()> {
            let file = std::fs::File::open(cache)?;
            if file.metadata()?.len() > INDEX_BUDGET as u64 {
                return Ok(());
            }
            use std::io::Read;
            let mut bytes = Vec::new();
            file.take(INDEX_BUDGET as u64 + 1).read_to_end(&mut bytes)?;
            let (roots, groups): (Vec<PathBuf>, HashMap<Box<str>, Group>) =
                serde_json::from_slice(&bytes)?;
            if roots == self.roots {
                self.previous = groups;
            }
            Ok(())
        })();
        if let Err(error) = result
            && error.kind() != std::io::ErrorKind::NotFound
        {
            eprintln!("读取文件索引缓存失败，将重新扫描：{error}");
        }
    }

    pub(super) fn complete(&self) -> bool {
        self.generation.is_some() && self.pending.is_empty() && self.incomplete.is_empty()
    }

    pub(crate) fn save(&mut self) {
        if self.pending.is_empty() && !self.incomplete.is_empty() && self.retry_after.is_none() {
            self.retry_after = Some(Instant::now() + Duration::from_secs(60));
        }
        if !self.dirty || !self.pending.is_empty() || self.generation.is_none() {
            return;
        }
        self.restore_pending = false;
        self.previous = HashMap::new();
        if self.cache.as_os_str().is_empty()
            || self
                .saved_at
                .is_some_and(|time| time.elapsed() < Duration::from_secs(30))
        {
            return;
        }
        if self
            .writer
            .0
            .as_ref()
            .is_some_and(|worker| !worker.is_finished())
        {
            return;
        }
        // Share directory lists until the next notification changes them. Disk I/O must not delay the next keystroke.
        let groups = self.groups.clone();
        let roots = self.roots.clone();
        let path = self.cache.clone();
        self.saved_at = Some(Instant::now());
        match std::thread::Builder::new()
            .name("file-index-save".into())
            .spawn(move || {
                if let Err(error) = store_snapshot(&path, &roots, &groups) {
                    eprintln!("写入文件索引缓存失败：{error}");
                }
            }) {
            Ok(worker) => {
                self.writer = CacheWriter(Some(worker));
                self.dirty = false;
            }
            Err(error) => eprintln!("启动文件索引写入失败：{error}"),
        }
    }

    fn remember(&mut self, directory: PathBuf, listing: Listing) {
        if listing.incomplete && self.generation.is_some() {
            self.incomplete.push(directory.clone());
        }
        if listing.files.is_empty() || self.generation.is_none() {
            return;
        }
        let files = listing.files;
        let group = if let Some(group) = self.groups.get_mut(files.as_str()) {
            group
        } else {
            self.bytes += files.len() + 128;
            self.groups
                .entry(files.into_boxed_str())
                .or_insert_with(|| Group {
                    directories: Arc::default(),
                })
        };
        self.bytes += directory.as_os_str().len() + 48;
        Arc::make_mut(&mut group.directories).push(directory.into_boxed_path());
        if self.bytes > INDEX_BUDGET {
            // Finish this search even when a complete snapshot will not fit.
            self.groups = HashMap::new();
            self.generation = None;
        }
    }

    fn update(&mut self, changes: &[PathBuf]) {
        self.dirty = true;
        let changed: HashSet<&OsStr> = changes.iter().map(|path| path.as_os_str()).collect();
        let parents: HashSet<&OsStr> = changes
            .iter()
            .filter(|path| !self.roots.contains(path))
            .filter_map(|path| path.parent().map(Path::as_os_str))
            .collect();
        // Most compiler events share a handful of output directories. Reject unrelated
        // branches before walking their ancestors. Byte prefixes are only a prefilter.
        let mut prefixes: Vec<_> = parents.iter().map(|path| path.as_encoded_bytes()).collect();
        for root in &self.roots {
            if changed.contains(root.as_os_str()) {
                prefixes.push(root.as_os_str().as_encoded_bytes());
            }
        }
        prefixes.sort_unstable();
        prefixes.dedup_by(|next, previous| next.starts_with(previous));
        let removed = |path: &Path| {
            path.ancestors()
                .any(|ancestor| changed.contains(ancestor.as_os_str()))
        };
        let affected = |path: &Path| {
            let bytes = path.as_os_str().as_encoded_bytes();
            let end = prefixes.partition_point(|prefix| *prefix <= bytes);
            prefixes
                .get(..end)
                .and_then(|range| range.last())
                .is_some_and(|prefix| bytes.starts_with(prefix))
                && (parents.contains(path.as_os_str()) || removed(path))
        };
        self.pending.retain(|path| !removed(path));
        self.incomplete.retain(|path| !affected(path));
        self.groups.retain(|files, group| {
            // Saving a snapshot shares these arrays. Do not copy an unaffected group.
            if group.directories.iter().any(|path| affected(path)) {
                Arc::make_mut(&mut group.directories).retain(|path| {
                    if !affected(path) {
                        return true;
                    }
                    self.bytes -= path.as_os_str().len() + 48;
                    false
                });
            }
            if group.directories.is_empty() {
                self.bytes -= files.len() + 128;
                return false;
            }
            true
        });
        for parent in parents {
            let parent = Path::new(parent);
            if removed(parent)
                || self.pending.iter().any(|path| parent.starts_with(path))
                || (!self.roots.iter().any(|root| root == parent)
                    && !overlay_in_scope(parent, &self.roots, false))
                || !parent.is_dir()
            {
                continue;
            }
            // Listing the parent already distinguishes new directories from object files
            // and excludes links. Rechecking every changed file would repeat the same I/O.
            let mut listing = list(parent);
            for child in listing.children.drain(..) {
                if changed.contains(child.as_os_str()) && !self.roots.contains(&child) {
                    self.pending.push_front(child);
                }
            }
            self.remember(parent.to_owned(), listing);
        }
        for root in &self.roots {
            if removed(root) && !self.pending.contains(root) {
                self.pending.push_front(root.clone());
            }
        }
    }

    pub(super) fn search(
        &mut self,
        roots: &[PathBuf],
        version: u64,
        request: &Request,
        text: &str,
        collector: &mut Collector,
        current: impl Fn() -> bool + Sync,
    ) -> Result<()> {
        if self.roots == roots
            && self.generation.is_some()
            && self.generation != Some(version)
            && request.file_list_base == self.generation
            && !request.file_changes.is_empty()
        {
            self.generation = Some(version);
            self.update(&request.file_changes);
        }
        // An unreadable directory must not expire the entire index during a long traversal.
        if self.pending.is_empty()
            && self
                .retry_after
                .is_some_and(|expiry| Instant::now() >= expiry)
            && self.roots == roots
            && self.generation == Some(version)
        {
            self.retry_after = None;
            let retry = std::mem::take(&mut self.incomplete);
            if !retry.is_empty() {
                self.directories.clear();
                self.update(&retry);
            }
        }
        if self.roots != roots || self.generation != Some(version) {
            *self = Self {
                restore_pending: self.roots != roots || self.restore_pending,
                cache: request.file_index_cache.clone(),
                directories: self.directories.clone(),
                dirty: true,
                roots: roots.to_owned(),
                generation: Some(version),
                pending: roots
                    .iter()
                    .filter(|root| {
                        !root
                            .components()
                            .any(|part| named(part.as_os_str(), ".git"))
                    })
                    .cloned()
                    .collect(),
                ..Self::default()
            };
        }
        // Disk snapshots provide provisional matches only. A partial warm-up must not
        // pin a second copy of a large project's index until the user searches.
        if self.restore_pending && request.progress && request.method != "warmFiles" {
            self.restore_pending = false;
            if !self.pending.is_empty() {
                self.restore(&request.file_index_cache);
            }
        }
        let mut query = Query {
            request,
            preview: false,
            matcher: FileMatcher::new(text),
            unmatched: HashSet::new(),
            roots,
            collector,
        };
        if request.method != "warmFiles" {
            if !self.previous.is_empty() && request.progress {
                query.preview = true;
                for (files, group) in &self.previous {
                    if !current() {
                        break;
                    }
                    query.collect(files, &group.directories, &current);
                }
                // Persisted names are only provisional. Never traverse a directory from disk cache.
                for candidate in std::mem::take(&mut query.collector.names) {
                    if !current() {
                        break;
                    }
                    if overlay_in_scope(&candidate.path, roots, false) && candidate.path.is_file() {
                        query.collector.preview.insert(candidate);
                        if query.collector.preview.len() == 1 {
                            query.collector.publish_names(request.id);
                        }
                    }
                }
                if query.collector.preview.len() > 1 {
                    query.collector.last_batch = None;
                    query.collector.publish_names(request.id);
                }
                query.collector.names_truncated = false;
                query.preview = false;
            }
            for (files, group) in &self.groups {
                if !current() {
                    break;
                }
                query.collect(files, &group.directories, &current);
            }
        }
        if !self.pending.is_empty() && current() {
            self.scan(Some(&mut query), &current)?;
        }
        if let Some(error) = collector.output_error.take() {
            return Err(error);
        }
        Ok(())
    }

    pub(crate) fn resume(&mut self, current: impl Fn() -> bool + Sync) -> Result<()> {
        if self.generation.is_some() && !self.pending.is_empty() && current() {
            self.scan(None, &current)?;
        }
        Ok(())
    }

    fn scan(
        &mut self,
        mut query: Option<&mut Query<'_>>,
        current: &(impl Fn() -> bool + Sync),
    ) -> Result<()> {
        // Keep startup speculative. A real query resumes the queue without a cap.
        let warming = query
            .as_ref()
            .is_some_and(|query| query.request.method == "warmFiles");
        if warming {
            query = None;
        }
        let workers = if warming {
            2
        } else {
            std::thread::available_parallelism().map_or(4, |count| count.get().clamp(2, 8))
        };
        let start = Instant::now();
        let (send, jobs) = mpsc::channel::<Vec<PathBuf>>();
        let jobs = Mutex::new(jobs);
        let (completed, receive) = mpsc::channel();
        let directories = self.directories.clone();
        let version = self.generation;
        std::thread::scope(|scope| {
            for _ in 0..workers {
                let jobs = &jobs;
                let directories = &directories;
                let completed = completed.clone();
                scope.spawn(move || {
                    loop {
                        let Some(batch) =
                            jobs.lock().ok().and_then(|receiver| receiver.recv().ok())
                        else {
                            return;
                        };
                        let listings: Vec<_> = batch
                            .into_iter()
                            .map(|directory| {
                                let listing =
                                    current().then(|| directories.read(&directory, version));
                                (directory, listing)
                            })
                            .collect();
                        if completed.send(listings).is_err() {
                            return;
                        }
                    }
                });
            }
            drop(completed);
            let mut outstanding = 0;
            let mut dispatched = 0;
            // Drain dispatched jobs on cancellation so a new query resumes at a directory boundary.
            loop {
                while current()
                    && (!warming
                        || dispatched == 0
                        || (dispatched < WARM_DIRECTORIES && start.elapsed() < WARM_DURATION))
                    && query
                        .as_ref()
                        .is_none_or(|query| query.collector.output_error.is_none())
                    && outstanding < workers * 2
                {
                    if self.pending.is_empty() {
                        break;
                    }
                    // Keep shallow matches responsive. Batch only when the frontier is wide.
                    let size = if warming {
                        1
                    } else {
                        (self.pending.len() / (workers * 2)).clamp(1, 16)
                    };
                    let batch = self.pending.drain(..size).collect();
                    send.send(batch).map_err(|_| "目录索引线程已停止。")?;
                    outstanding += 1;
                    dispatched += size;
                }
                if outstanding == 0 {
                    break;
                }
                let batch = receive.recv().map_err(|_| "无法读取目录索引。")?;
                outstanding -= 1;
                for (directory, listing) in batch {
                    let Some(mut listing) = listing else {
                        self.pending.push_front(directory);
                        continue;
                    };
                    let children = listing
                        .children
                        .drain(..)
                        .filter(|child| !self.roots.contains(child));
                    // Prefer breadth first for early results, then visit siblings while their
                    // parent is hot instead of queueing entire levels of a generated tree.
                    if self.pending.len() < 4096 {
                        self.pending.extend(children);
                    } else {
                        for child in children.rev() {
                            self.pending.push_front(child);
                        }
                    }
                    if let Some(query) = query.as_mut()
                        && current()
                    {
                        query.collect_directory(&listing.files, &directory, current);
                    }
                    self.remember(directory, listing);
                }
            }
            drop(send);
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search::{Results, find_with_index};
    use std::sync::atomic::AtomicU64;

    fn lookup(
        index: &mut FileIndex,
        root: &Path,
        query: &str,
        generation: u64,
        base: Option<u64>,
        changes: &[&Path],
    ) -> Result<Vec<PathBuf>> {
        let request: Request = serde_json::from_value(serde_json::json!({
            "method":"findFile", "id":1,"text":query,"fileListGeneration":generation,
            "fileListBase":base,"fileChanges":changes
        }))
        .map_err(|error| error.to_string())?;
        match find_with_index(vec![root.to_owned()], &request, &AtomicU64::new(1), index)? {
            Results::Files(paths) => Ok(paths),
            _ => Err("缺少文件名结果".into()),
        }
    }

    #[test]
    fn reuses_other_names_and_recovers_from_missing_notifications()
    -> std::result::Result<(), Box<dyn std::error::Error>> {
        let project = tempfile::tempdir()?;
        let root = project.path();
        let first = root.join("config.json");
        let second = root.join("控制.C");
        let third = root.join("new.c");
        std::fs::write(&first, "")?;
        std::fs::write(&second, "")?;
        let mut index = FileIndex::default();
        assert_eq!(lookup(&mut index, root, "config", 1, None, &[])?, [first]);
        std::fs::rename(&second, &third)?;
        // Simulate a watcher that hasn't yet delivered the rename. No disk walk should occur.
        assert_eq!(
            lookup(&mut index, root, "控制.c", 1, None, &[])?,
            [second.clone()]
        );
        assert_eq!(
            lookup(&mut index, root, ".c", 2, Some(1), &[&second, &third])?,
            [third.clone()]
        );
        std::fs::remove_file(&third)?;
        assert!(lookup(&mut index, root, ".c", 4, Some(3), &[&second])?.is_empty());
        Ok(())
    }

    #[test]
    fn startup_leaves_large_trees_for_the_first_query()
    -> std::result::Result<(), Box<dyn std::error::Error>> {
        let project = tempfile::tempdir()?;
        let root = project.path().to_owned();
        let mut folder = root.clone();
        for _ in 0..3 {
            for index in 0..WARM_DIRECTORIES / 2 {
                std::fs::create_dir(folder.join(index.to_string()))?;
            }
            folder = folder.join("0");
        }
        let file = folder.join("deferred.c");
        std::fs::write(&file, "")?;
        let cache = project.path().join("index.json");
        let snapshot = serde_json::to_vec(&serde_json::json!([
            [root], {"previous.c\0": {"directories": [root]}}
        ]))?;
        std::fs::write(&cache, &snapshot)?;
        let warm: Request = serde_json::from_value(serde_json::json!({
            "method":"warmFiles", "id":1, "fileListGeneration":1, "fileIndexCache":cache,
        }))?;
        let mut index = FileIndex::default();
        assert!(matches!(
            find_with_index(vec![root.clone()], &warm, &AtomicU64::new(1), &mut index)?,
            Results::Warmed(false)
        ));
        assert!(!index.pending.is_empty());
        assert!(index.previous.is_empty() && index.restore_pending);
        index.save();
        assert_eq!(std::fs::read(&cache)?, snapshot);
        let search: Request = serde_json::from_value(serde_json::json!({
            "method":"findFile","id":2,"text":"deferred","fileListGeneration":1,"progress":true,"fileIndexCache":cache,
        }))?;
        let Results::Files(paths) =
            find_with_index(vec![root], &search, &AtomicU64::new(2), &mut index)?
        else {
            return Err("缺少文件名结果".into());
        };
        assert_eq!(paths, [file]);
        assert!(!index.restore_pending);
        assert_eq!(index.previous.len(), 1);
        assert!(index.pending.is_empty());
        Ok(())
    }

    #[test]
    fn startup_snapshot_does_not_replace_live_results()
    -> std::result::Result<(), Box<dyn std::error::Error>> {
        let project = tempfile::tempdir()?;
        let root = project.path().join("root");
        std::fs::create_dir(&root)?;
        let cache = project.path().join("profile/index.json");
        let source = root.join("CtAppEcuErrDetect.c");
        std::fs::write(&source, "")?;
        let mut index = FileIndex::default();
        let warm: Request = serde_json::from_value(serde_json::json!({
            "method": "warmFiles", "id":1, "fileListGeneration":1, "fileIndexCache":cache,
        }))?;
        assert!(matches!(
            find_with_index(vec![root.clone()], &warm, &AtomicU64::new(1), &mut index)?,
            Results::Warmed(true)
        ));
        index.save();
        drop(index);
        assert!(cache.is_file());
        let mut restored = FileIndex {
            roots: vec![root.clone()],
            ..FileIndex::default()
        };
        restored.restore(&cache);
        assert_eq!(restored.previous.len(), 1);
        let next = root.join("other.c");
        std::fs::rename(&source, &next)?;
        let mut fresh = FileIndex::default();
        let request: Request = serde_json::from_value(serde_json::json!({
            "method":"findFile","id":2,"text":".c","fileListGeneration":1,"progress":true,"fileIndexCache":cache,
        }))?;
        let Results::Files(paths) =
            find_with_index(vec![root.clone()], &request, &AtomicU64::new(2), &mut fresh)?
        else {
            return Err("缺少文件名结果".into());
        };
        assert_eq!(paths, [next.clone()]);
        std::fs::write(&cache, b"{")?;
        fresh = FileIndex::default();
        find_with_index(vec![root.clone()], &warm, &AtomicU64::new(1), &mut fresh)?;
        assert_eq!(lookup(&mut fresh, &root, "other", 1, Some(1), &[])?, [next]);
        Ok(())
    }

    #[test]
    fn tree_and_search_use_the_same_directory_revision()
    -> std::result::Result<(), Box<dyn std::error::Error>> {
        let project = tempfile::tempdir()?;
        let root = project.path();
        let directories = DirectoryCache::default();
        std::fs::write(root.join("one.c"), "")?;
        let first = directories.read(root, Some(1));
        assert_eq!(first.files, "one.c\0");
        std::fs::rename(root.join("one.c"), root.join("two.c"))?;
        let mut index = FileIndex::with_directories(directories.clone());
        assert_eq!(
            lookup(&mut index, root, "one", 1, None, &[])?,
            [root.join("one.c")]
        );
        assert_eq!(directories.read(root, Some(2)).files, "two.c\0");
        assert_eq!(
            lookup(&mut index, root, "two", 2, None, &[])?,
            [root.join("two.c")]
        );
        Ok(())
    }

    #[test]
    fn cancelled_batches_resume_and_match_paths_with_identical_listings()
    -> std::result::Result<(), Box<dyn std::error::Error>> {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let project = tempfile::tempdir()?;
        let root = project.path();
        let mut index = FileIndex {
            roots: vec![root.to_owned()],
            generation: Some(1),
            ..FileIndex::default()
        };
        for number in 0..160 {
            let path = root.join(format!("board-{number}"));
            std::fs::create_dir(&path)?;
            std::fs::write(path.join("sensor.c"), "")?;
            index.pending.push_back(path);
        }
        let calls = AtomicUsize::new(0);
        index.resume(|| calls.fetch_add(1, Ordering::Relaxed) < 32)?;
        assert!(!index.pending.is_empty());
        let target = root.join("board-159/sensor.c");
        let matches = lookup(&mut index, root, "board-159/sensor.c", 1, None, &[])?;
        assert_eq!(matches, [target]);
        assert!(index.complete());
        let group = index.groups.get("sensor.c\0").ok_or("缺少重复目录")?;
        assert_eq!(group.directories.len(), 160);
        assert_eq!(group.directories.iter().collect::<HashSet<_>>().len(), 160);
        assert_eq!(lookup(&mut index, root, "sensor", 1, None, &[])?.len(), 100);
        Ok(())
    }

    #[test]
    fn sibling_changes_keep_shared_groups_and_replace_only_changed_subtrees()
    -> std::result::Result<(), Box<dyn std::error::Error>> {
        let project = tempfile::tempdir()?;
        let root = project.path();
        let build = root.join("obj");
        let other = root.join("obj-old");
        let nested = build.join("unit");
        std::fs::create_dir_all(&nested)?;
        std::fs::create_dir(&other)?;
        let stable = other.join("stable.h");
        let previous = nested.join("old.h");
        std::fs::write(&stable, "")?;
        std::fs::write(&previous, "")?;
        let mut index = FileIndex::default();
        assert_eq!(lookup(&mut index, root, "stable", 1, None, &[])?, [stable]);
        let snapshot = index.groups.clone();
        let mut changes = Vec::new();
        for number in 0..32 {
            let path = build.join(format!("result{number}.o"));
            std::fs::write(&path, "")?;
            changes.push(path);
        }
        let moved = build.join("moved");
        std::fs::rename(&nested, &moved)?;
        let renamed = moved.join("old.h");
        changes.extend([nested, moved, previous, renamed.clone()]);
        let paths: Vec<_> = changes.iter().map(PathBuf::as_path).collect();
        assert_eq!(
            lookup(&mut index, root, "old.h", 2, Some(1), &paths)?,
            [renamed]
        );
        assert_eq!(lookup(&mut index, root, "result", 2, None, &[])?.len(), 32);
        let saved = snapshot.get("stable.h\0").ok_or("缺少原始目录")?;
        let current = index.groups.get("stable.h\0").ok_or("缺少原有目录")?;
        assert!(Arc::ptr_eq(&saved.directories, &current.directories));
        Ok(())
    }

    #[test]
    fn lost_events_rescan_only_the_notifying_root()
    -> std::result::Result<(), Box<dyn std::error::Error>> {
        let project = tempfile::tempdir()?;
        let source = project.path().join("source");
        let build = project.path().join("build");
        std::fs::create_dir(&source)?;
        std::fs::create_dir(&build)?;
        std::fs::write(source.join("stable.c"), "")?;
        std::fs::write(build.join("old.o"), "")?;
        let mut index = FileIndex {
            roots: vec![source.clone(), build.clone()],
            generation: Some(1),
            ..FileIndex::default()
        };
        index.pending.extend(index.roots.iter().cloned());
        index.resume(|| true)?;
        let snapshot = index.groups.clone();
        std::fs::remove_file(build.join("old.o"))?;
        std::fs::write(build.join("new.o"), "")?;
        index.generation = Some(2);
        index.update(std::slice::from_ref(&build));
        assert_eq!(index.pending.len(), 1);
        assert_eq!(index.pending.front(), Some(&build));
        index.resume(|| true)?;
        assert!(index.groups.contains_key("new.o\0"));
        assert!(!index.groups.contains_key("old.o\0"));
        let saved = snapshot.get("stable.c\0").ok_or("缺少原始目录")?;
        let current = index.groups.get("stable.c\0").ok_or("缺少原有目录")?;
        assert!(Arc::ptr_eq(&saved.directories, &current.directories));
        Ok(())
    }

    #[test]
    fn retries_only_incomplete_subtrees() -> std::result::Result<(), Box<dyn std::error::Error>> {
        let project = tempfile::tempdir()?;
        let root = project.path();
        let stable = root.join("stable");
        let retry = root.join("retry");
        std::fs::create_dir(&stable)?;
        std::fs::create_dir(&retry)?;
        let mut index = FileIndex::default();
        assert!(lookup(&mut index, root, ".c", 1, None, &[])?.is_empty());
        index.incomplete.push(retry.clone());
        index.retry_after = Some(Instant::now());
        std::fs::write(stable.join("not_notified.c"), "")?;
        std::fs::write(retry.join("found.c"), "")?;
        assert_eq!(
            lookup(&mut index, root, ".c", 1, Some(1), &[])?,
            [retry.join("found.c")]
        );
        assert_eq!(lookup(&mut index, root, ".c", 2, None, &[])?.len(), 2);
        Ok(())
    }

    #[test]
    fn resumes_from_pending_directories_and_refreshes_moved_subtrees()
    -> std::result::Result<(), Box<dyn std::error::Error>> {
        let project = tempfile::tempdir()?;
        let root = project.path();
        let old = root.join("src");
        let new = root.join("renamed");
        let pending = root.join("second");
        let ignored = root.join(".git");
        for directory in [&old, &pending, &ignored] {
            std::fs::create_dir(directory)?;
            std::fs::write(directory.join("sensor.c"), "")?;
        }
        std::fs::write(root.join(".gitignore"), "second/\n")?;
        let mut index = FileIndex {
            roots: vec![root.to_owned()],
            generation: Some(1),
            pending: VecDeque::from([pending.clone()]),
            ..FileIndex::default()
        };
        index.remember(old.clone(), list(&old));
        assert_eq!(
            lookup(&mut index, root, "sensor", 1, Some(1), &[])?,
            [pending.join("sensor.c"), old.join("sensor.c")]
        );
        std::fs::rename(&old, &new)?;
        assert_eq!(
            lookup(&mut index, root, "sensor", 2, Some(1), &[&old, &new])?,
            [new.join("sensor.c"), pending.join("sensor.c")]
        );
        std::fs::remove_dir_all(&new)?;
        assert_eq!(
            lookup(&mut index, root, "sensor", 3, Some(2), &[&new])?,
            [pending.join("sensor.c")]
        );
        assert_eq!(
            lookup(&mut index, root, "sensor", 4, None, &[])?,
            [pending.join("sensor.c")]
        );
        Ok(())
    }
}
