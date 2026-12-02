use crate::path_filters::{PathFilters, relative_path};
use crate::{EDITABLE_FILE_LIMIT, Request, Result, write_message};
use ignore::{DirEntry, WalkBuilder, WalkState};
use memchr::{memchr, memchr_iter, memmem::Finder, memrchr2};
use serde::Serialize;
use std::collections::BTreeSet;
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

const MATCH_LIMIT: usize = 10_000;
const FILE_NAME_LIMIT: usize = 100;
const BLOCK_BYTES: usize = 64 * 1024;
const BEFORE_CHARS: usize = 28;
const AFTER_CHARS: usize = 56;

#[derive(Serialize)]
pub(crate) struct Hit {
    path: PathBuf,
    line: usize,
    column: usize,
    before: String,
    after: String,
    large: bool,
}

#[derive(Serialize, Default)]
pub(crate) struct ContentResults {
    matches: Vec<Hit>,
    truncated: bool,
    cancelled: bool,
    skipped: usize,
    limit: usize,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Results {
    Files(Vec<PathBuf>),
    FileDetails {
        paths: Vec<PathBuf>,
        truncated: bool,
        limit: usize,
    },
    Content(ContentResults),
}

struct Collector {
    content: ContentResults,
    paths: BTreeSet<PathBuf>,
    names_truncated: bool,
    last_sent: usize,
    last_batch: Instant,
    output_error: Option<String>,
}

impl Collector {
    fn add_file(&mut self, path: PathBuf) {
        self.paths.insert(path);
        if self.paths.len() > FILE_NAME_LIMIT {
            self.names_truncated = true;
            self.paths.pop_last();
        }
    }

    fn publish(&mut self, hits: Vec<Hit>, id: u64) {
        let remaining = MATCH_LIMIT - self.content.matches.len();
        self.content.truncated |= hits.len() > remaining;
        self.content
            .matches
            .extend(hits.into_iter().take(remaining));
        let batch = &self.content.matches[self.last_sent..];
        if batch.is_empty()
            || (self.last_sent != 0
                && batch.len() < 128
                && self.last_batch.elapsed() < Duration::from_millis(35))
        {
            return;
        }
        #[derive(Serialize)]
        struct Batch<'a> {
            id: u64,
            event: &'static str,
            matches: &'a [Hit],
        }
        for matches in batch.chunks(256) {
            if let Err(error) = write_message(&Batch {
                id,
                event: "searchBatch",
                matches,
            }) {
                self.output_error = Some(error.to_string());
                return;
            }
        }
        self.last_sent = self.content.matches.len();
        self.last_batch = Instant::now();
    }
}

#[derive(Default)]
struct Position {
    line: usize,
    column: usize,
    after_cr: bool,
}

impl Position {
    fn advance(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let bytes = text.as_bytes();
        let last_line = if let Some(last) = memrchr2(b'\n', b'\r', bytes) {
            let newlines = memchr_iter(b'\n', bytes).count();
            let lone_returns = memchr_iter(b'\r', bytes)
                .filter(|&index| bytes.get(index + 1) != Some(&b'\n'))
                .count();
            self.line += newlines + lone_returns
                - usize::from(self.after_cr && bytes.first() == Some(&b'\n'));
            self.column = 0;
            &text[last + 1..]
        } else {
            text
        };
        self.column += if last_line.is_ascii() {
            last_line.len()
        } else {
            last_line.encode_utf16().count()
        };
        self.after_cr = bytes.last() == Some(&b'\r');
    }
}

struct DocumentScan<'a> {
    finder: &'a Finder<'a>,
    path: &'a Path,
    large: bool,
    limit: usize,
    position: Position,
    hits: Vec<Hit>,
}

impl DocumentScan<'_> {
    fn window(&mut self, text: &str, mut cursor: usize, end: usize) -> usize {
        if cursor >= end {
            return cursor;
        }
        let needle_len = self.finder.needle().len();
        let search_end = text.len().min(end.saturating_add(needle_len - 1));
        let start = cursor;
        for offset in self
            .finder
            .find_iter(&text.as_bytes()[start..search_end])
            .map(|offset| offset + start)
        {
            let before = &text[..offset];
            let after = &text[offset + needle_len..];
            self.position.advance(&text[cursor..offset]);
            let prefix = before
                .char_indices()
                .rev()
                .take(BEFORE_CHARS)
                .take_while(|(_, ch)| !matches!(ch, '\r' | '\n'))
                .last()
                .map_or(offset, |(index, _)| index);
            let suffix = after
                .char_indices()
                .take(AFTER_CHARS)
                .take_while(|(_, ch)| !matches!(ch, '\r' | '\n'))
                .last()
                .map_or(0, |(index, ch)| index + ch.len_utf8());
            self.hits.push(Hit {
                path: self.path.to_owned(),
                line: self.position.line,
                column: self.position.column,
                before: before[prefix..].to_owned(),
                after: after[..suffix].to_owned(),
                large: self.large,
            });
            cursor = offset + needle_len;
            self.position.advance(&text[offset..cursor]);
            if self.hits.len() > self.limit {
                return end.max(cursor);
            }
        }
        if cursor < end {
            self.position.advance(&text[cursor..end]);
        }
        end.max(cursor)
    }
}

struct Scratch {
    input: Vec<u8>,
    window: Vec<u8>,
}

impl Scratch {
    fn new(needle_length: usize) -> Self {
        Self {
            // Read at least one needle per block so retained overlap never makes long queries quadratic.
            input: vec![0; BLOCK_BYTES.max(needle_length)],
            window: Vec::new(),
        }
    }

    fn scan(
        &mut self,
        mut reader: impl Read,
        document: &mut DocumentScan<'_>,
        disk: bool,
        current: impl Fn() -> bool,
    ) -> io::Result<()> {
        let mut cursor = 0;
        let mut first = true;
        self.window.clear();
        while current() {
            let read = match reader.read(&mut self.input) {
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                other => other?,
            };
            let eof = read == 0;
            let new = &self.input[..read];
            if memchr(0, new).is_some() {
                return Err(io::ErrorKind::InvalidData.into());
            }
            self.window.extend_from_slice(new);
            if first && (self.window.len() >= 3 || eof) {
                if disk && self.window.starts_with(b"\xef\xbb\xbf") {
                    self.window.drain(..3);
                }
                first = false;
            }
            let text = match std::str::from_utf8(&self.window) {
                Ok(text) => text,
                Err(error) if error.error_len().is_none() && !eof => {
                    std::str::from_utf8(&self.window[..error.valid_up_to()])
                        .map_err(io::Error::other)?
                }
                Err(_) => return Err(io::ErrorKind::InvalidData.into()),
            };
            let end = if eof {
                text.len()
            } else {
                text.floor_char_boundary(
                    text.len()
                        .saturating_sub(document.finder.needle().len() + 4 * AFTER_CHARS),
                )
            };
            if document.hits.len() <= document.limit {
                cursor = document.window(text, cursor, end);
            } else {
                // A NUL or invalid encoding late in this file must discard even its first matches.
                cursor = text.len();
            }
            if eof {
                break;
            }
            let keep = text.floor_char_boundary(cursor.saturating_sub(4 * BEFORE_CHARS));
            if keep > 0 {
                self.window.copy_within(keep.., 0);
                self.window.truncate(self.window.len() - keep);
                cursor -= keep;
            }
        }
        Ok(())
    }
}

fn excluded(name: &std::ffi::OsStr) -> bool {
    matches!(
        name.to_str(),
        Some(".git" | "node_modules" | "target" | "dist" | "dist-shell")
    )
}

fn skip_entry(entry: &DirEntry, roots: &[PathBuf]) -> bool {
    if entry.depth() == 0 {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if entry
            .metadata()
            .is_ok_and(|metadata| metadata.file_attributes() & 0x400 != 0)
        {
            return true;
        }
    }
    entry.file_type().is_none_or(|kind| {
        kind.is_symlink()
            || (kind.is_dir()
                && (excluded(entry.file_name()) || roots.iter().any(|root| root == entry.path())))
    })
}

fn overlay_in_scope(path: &Path, roots: &[PathBuf]) -> bool {
    let Some(relative) = relative_path(path, roots) else {
        return false;
    };
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|part| !matches!(part, std::path::Component::Normal(_)))
    {
        return false;
    }
    if relative
        .parent()
        .is_some_and(|parent| parent.components().any(|part| excluded(part.as_os_str())))
    {
        return false;
    }
    path.ancestors()
        .take(relative.components().count())
        .all(|ancestor| match std::fs::symlink_metadata(ancestor) {
            Ok(metadata) => {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    metadata.file_attributes() & 0x400 == 0
                }
                #[cfg(not(windows))]
                {
                    !metadata.file_type().is_symlink()
                }
            }
            Err(error) => error.kind() == io::ErrorKind::NotFound,
        })
}

pub(crate) fn find(
    roots: Vec<PathBuf>,
    request: &Request,
    generation: &AtomicU64,
) -> Result<Results> {
    let content = request.method == "findContent";
    if content && request.text.contains(['\r', '\n', '\0']) {
        return Err("请输入单行搜索文本。".into());
    }
    let filters = PathFilters::new(&request.include, &request.exclude)?;
    let name_query = request.text.to_lowercase();
    let finder = Finder::new(request.text.as_bytes());
    let stopped = AtomicBool::new(false);
    let current =
        || generation.load(Ordering::Relaxed) == request.id && !stopped.load(Ordering::Relaxed);
    let mut collector = Collector {
        content: ContentResults {
            limit: MATCH_LIMIT,
            ..ContentResults::default()
        },
        paths: BTreeSet::new(),
        names_truncated: false,
        last_sent: 0,
        last_batch: Instant::now(),
        output_error: None,
    };
    let Some(first) = roots.first() else {
        return Err("请先打开工程。".into());
    };
    let mut builder = WalkBuilder::new(first);
    for root in roots.iter().skip(1) {
        builder.add(root);
    }
    builder
        .standard_filters(false)
        .follow_links(false)
        .threads(std::thread::available_parallelism().map_or(2, |count| count.get().min(6)));
    if content && !request.text.is_empty() && !request.documents.is_empty() {
        let mut scratch = Scratch::new(request.text.len());
        for (path, text) in &request.documents {
            if !current() || collector.content.truncated {
                break;
            }
            if !filters.allows(path, &roots, false) || !overlay_in_scope(path, &roots) {
                continue;
            }
            let mut document = DocumentScan {
                finder: &finder,
                path,
                large: false,
                limit: MATCH_LIMIT - collector.content.matches.len(),
                position: Position::default(),
                hits: Vec::new(),
            };
            if scratch
                .scan(text.as_bytes(), &mut document, false, current)
                .is_err()
            {
                collector.content.skipped += 1;
            } else if current() && !document.hits.is_empty() {
                collector.publish(document.hits, request.id);
                if let Some(error) = collector.output_error {
                    return Err(error);
                }
            }
        }
    }
    stopped.store(collector.content.truncated, Ordering::Relaxed);
    let result = Mutex::new(collector);
    if current() && !request.text.is_empty() {
        builder.build_parallel().run(|| {
            let roots = &roots;
            let result = &result;
            let finder = &finder;
            let filters = &filters;
            let name_query = name_query.as_str();
            let stopped = &stopped;
            let mut scratch = Scratch::new(request.text.len());
            Box::new(move |entry| {
                if !current() {
                    return WalkState::Quit;
                }
                if entry.as_ref().is_ok_and(|entry| {
                    skip_entry(entry, roots)
                        || (entry.depth() > 0
                            && !filters.allows(
                                entry.path(),
                                roots,
                                entry.file_type().is_some_and(|kind| kind.is_dir()),
                            ))
                }) {
                    return WalkState::Skip;
                }
                let process = || -> io::Result<Option<(PathBuf, Vec<Hit>)>> {
                    let entry = entry.map_err(io::Error::other)?;
                    let Some(kind) = entry.file_type() else {
                        return Ok(None);
                    };
                    if !kind.is_file() {
                        return Ok(None);
                    }
                    let path = entry.path();
                    if !content {
                        return Ok(entry
                            .file_name()
                            .to_string_lossy()
                            .to_lowercase()
                            .contains(name_query)
                            .then(|| (path.to_owned(), Vec::new())));
                    }
                    if request.documents.contains_key(path) {
                        return Ok(None);
                    }
                    let file = File::open(path)?;
                    let mut document = DocumentScan {
                        finder,
                        path,
                        large: false,
                        limit: MATCH_LIMIT,
                        position: Position::default(),
                        hits: Vec::new(),
                    };
                    document.large = file.metadata()?.len() > EDITABLE_FILE_LIMIT;
                    scratch.scan(file, &mut document, true, current)?;
                    Ok((!document.hits.is_empty()).then(|| (path.to_owned(), document.hits)))
                };
                let found = process();
                if matches!(found, Ok(None)) {
                    return WalkState::Continue;
                }
                let Ok(mut collector) = result.lock() else {
                    return WalkState::Quit;
                };
                if !current() {
                    return WalkState::Quit;
                }
                match found {
                    Ok(Some((_, hits))) if content => collector.publish(hits, request.id),
                    Ok(Some((path, _))) => collector.add_file(path),
                    Err(_) => collector.content.skipped += 1,
                    Ok(None) => {}
                }
                if collector.content.truncated || collector.output_error.is_some() {
                    stopped.store(true, Ordering::Relaxed);
                    WalkState::Quit
                } else {
                    WalkState::Continue
                }
            })
        });
    }
    let mut collector = result.into_inner().map_err(|_| "工程搜索线程意外退出。")?;
    if let Some(error) = collector.output_error {
        return Err(error);
    }
    if content {
        collector.content.cancelled = generation.load(Ordering::Relaxed) != request.id;
        if collector.content.cancelled {
            collector.content.matches.clear();
        }
        collector.content.matches.sort_unstable_by(|left, right| {
            left.path
                .cmp(&right.path)
                .then(left.line.cmp(&right.line))
                .then(left.column.cmp(&right.column))
        });
        Ok(Results::Content(collector.content))
    } else {
        let paths = collector.paths.into_iter().collect();
        if request.details {
            Ok(Results::FileDetails {
                paths,
                truncated: collector.names_truncated,
                limit: FILE_NAME_LIMIT,
            })
        } else {
            Ok(Results::Files(paths))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct ShortReads<'a>(&'a [u8], usize);

    impl Read for ShortReads<'_> {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            let end = buffer.len().min(self.1);
            self.0.read(&mut buffer[..end])
        }
    }

    #[test]
    fn short_reads_preserve_unicode_columns_and_context() -> io::Result<()> {
        let needle = "🌱针";
        let finder = Finder::new(needle.as_bytes());
        let prefix = "文".repeat(124);
        let source = format!("\u{feff}{prefix}😀{needle}{needle}\r\nx{needle}\r{needle}\n{needle}");
        for chunk in [1, 2, 3, 7, 23, 224, 256, 65536] {
            let mut scratch = Scratch::new(needle.len());
            let mut document = DocumentScan {
                finder: &finder,
                path: Path::new("source"),
                large: false,
                limit: MATCH_LIMIT,
                position: Position::default(),
                hits: Vec::new(),
            };
            scratch.scan(
                ShortReads(source.as_bytes(), chunk),
                &mut document,
                true,
                || true,
            )?;
            let positions: Vec<_> = document
                .hits
                .iter()
                .map(|hit| (hit.line, hit.column))
                .collect();
            assert_eq!(
                positions,
                [(0, 126), (0, 129), (1, 1), (2, 0), (3, 0)],
                "chunk {chunk}"
            );
            assert_eq!(
                document.hits.first().map(|hit| hit.before.clone()),
                Some(format!("{}😀", "文".repeat(BEFORE_CHARS - 1)))
            );
            assert_eq!(
                document.hits.first().map(|hit| hit.after.as_str()),
                Some(needle)
            );
        }
        Ok(())
    }

    #[test]
    fn path_filters_run_before_scanning_and_result_limits()
    -> std::result::Result<(), Box<dyn std::error::Error>> {
        let project = tempfile::tempdir()?;
        let root = project.path().to_path_buf();
        let nested = root.join("embedded");
        for parent in [&root, &nested] {
            std::fs::create_dir_all(parent.join("src"))?;
            std::fs::write(parent.join("src/signal.rs"), "needle")?;
        }
        let generated = root.join("src/generated");
        std::fs::create_dir_all(&generated)?;
        std::fs::write(
            generated.join("dense.rs"),
            "needle ".repeat(MATCH_LIMIT + 1),
        )?;
        std::fs::write(generated.join("bad.rs"), [0, 255])?;
        for number in 0..105 {
            std::fs::write(generated.join(format!("signal{number}.rs")), "")?;
        }
        let dirty = nested.join("src/signal.rs");
        let mut request: Request = serde_json::from_value(serde_json::json!({
            "id": 5, "method": "findContent", "text": "needle", "include": "./src/**", "exclude": "generated",
        }))?;
        request
            .documents
            .insert(dirty.clone(), "🚙needle needle".into());
        request.documents.insert(
            generated.join("dense.rs"),
            "needle ".repeat(MATCH_LIMIT + 1),
        );
        let generation = AtomicU64::new(5);
        let roots = vec![root.clone(), nested];
        let Results::Content(content) = find(roots.clone(), &request, &generation)? else {
            return Err("缺少正文结果".into());
        };
        assert_eq!(content.matches.len(), 3);
        assert_eq!(content.skipped, 0);
        assert!(!content.truncated);
        assert_eq!(
            content
                .matches
                .iter()
                .filter(|hit| hit.path == dirty)
                .map(|hit| hit.column)
                .collect::<Vec<_>>(),
            [2, 9]
        );
        request.method = "findFile".into();
        request.text = "signal".into();
        request.details = true;
        let Results::FileDetails {
            paths, truncated, ..
        } = find(roots, &request, &generation)?
        else {
            return Err("缺少文件名结果".into());
        };
        assert!(!truncated);
        assert_eq!(paths.len(), 2);
        Ok(())
    }
}
