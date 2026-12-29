use crate::content_matcher::ContentMatcher;
use crate::path_filters::{PathFilters, relative_path};
use crate::search_ignore::{SearchIgnores, is_link};
use crate::{EDITABLE_FILE_LIMIT, Request, Result, write_message};
use ignore::{DirEntry, WalkBuilder, WalkState};
use memchr::{memchr, memchr_iter, memchr2, memrchr2};
use nucleo_matcher::{
    Config, Matcher, Utf32Str,
    pattern::{Atom, AtomKind, CaseMatching, Normalization},
};
use serde::Serialize;
use std::cmp::Reverse;
use std::collections::BTreeSet;
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

mod file_index;
pub(crate) use file_index::{DirectoryCache, FileIndex};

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
    matched: String,
    #[serde(rename = "matchLength")]
    match_length: usize,
    #[serde(rename = "matchHash", skip_serializing_if = "Option::is_none")]
    match_hash: Option<u32>,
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
    Warmed(bool),
    Files(Vec<PathBuf>),
    FileDetails {
        paths: Vec<PathBuf>,
        truncated: bool,
        limit: usize,
    },
    Content(ContentResults),
}

#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
enum NameMatchQuality {
    ExactName,
    ExactStem,
    Prefix,
    Contains,
    Fuzzy,
}

#[derive(Eq, Ord, PartialEq, PartialOrd)]
struct RankedFileName {
    score: NameScore,
    recent: usize,
    depth: usize,
    path: PathBuf,
}

#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
struct NameScore {
    quality: NameMatchQuality,
    folder: Reverse<u16>,
    fuzzy: Reverse<u16>,
    start: usize,
    length: usize,
}

struct FileMatcher {
    name: String,
    folder: String,
    name_atom: Atom,
    folder_atom: Atom,
    matcher: Matcher,
    buffer: Vec<char>,
}

impl FileMatcher {
    fn new(text: &str) -> Self {
        let normalized = text.replace('\\', "/");
        let (folder, name) = normalized.rsplit_once('/').unwrap_or(("", &normalized));
        let atom = |value: &str| {
            Atom::new(
                value,
                CaseMatching::Ignore,
                Normalization::Never,
                AtomKind::Fuzzy,
                false,
            )
        };
        Self {
            name: name.to_owned(),
            folder: folder.trim_matches('/').to_owned(),
            name_atom: atom(name),
            folder_atom: atom(folder.trim_matches('/')),
            matcher: Matcher::new(Config::DEFAULT.match_paths()),
            buffer: Vec::new(),
        }
    }

    fn score(&mut self, name: &str) -> Option<NameScore> {
        let lower = name.to_lowercase();
        let (quality, start, fuzzy) = if let Some(start) = lower.find(&self.name) {
            let quality = if lower == self.name {
                NameMatchQuality::ExactName
            } else if Path::new(&lower).file_stem().and_then(|stem| stem.to_str())
                == Some(self.name.as_str())
            {
                NameMatchQuality::ExactStem
            } else if start == 0 {
                NameMatchQuality::Prefix
            } else {
                NameMatchQuality::Contains
            };
            (quality, start, 0)
        } else {
            if self.name.len() < 2 || self.name.len() > 1024 {
                return None;
            }
            let score = self
                .name_atom
                .score(Utf32Str::new(name, &mut self.buffer), &mut self.matcher)?;
            (NameMatchQuality::Fuzzy, 0, score)
        };
        Some(NameScore {
            quality,
            folder: Reverse(0),
            fuzzy: Reverse(fuzzy),
            start,
            length: lower.len(),
        })
    }

    fn in_directory(
        &mut self,
        mut score: NameScore,
        directory: &Path,
        roots: &[PathBuf],
    ) -> Option<NameScore> {
        if self.folder.is_empty() {
            return Some(score);
        }
        let relative = relative_path(directory, roots)?
            .to_string_lossy()
            .replace('\\', "/");
        let lower = relative.to_lowercase();
        let rank = if lower == self.folder || lower.ends_with(&format!("/{}", self.folder)) {
            u16::MAX
        } else if lower.contains(&self.folder) {
            u16::MAX - 1
        } else {
            if self.folder.len() > 1024 {
                return None;
            }
            self.folder_atom.score(
                Utf32Str::new(&relative, &mut self.buffer),
                &mut self.matcher,
            )?
        };
        score.folder = Reverse(rank);
        Some(score)
    }
}

#[derive(Default)]
struct Collector {
    recent: HashMap<PathBuf, usize>,
    content: ContentResults,
    names: BTreeSet<RankedFileName>,
    preview: BTreeSet<RankedFileName>,
    names_truncated: bool,
    last_sent: usize,
    last_batch: Option<Instant>,
    output_error: Option<String>,
}

impl Collector {
    fn add_file(&mut self, score: NameScore, path: impl FnOnce() -> PathBuf) -> bool {
        if self.names.len() == FILE_NAME_LIMIT
            && self.names.last().is_some_and(|last| score > last.score)
        {
            return !std::mem::replace(&mut self.names_truncated, true);
        }
        // A better exact match may be the last change for a long time on a large tree.
        // Only two upgrades can bypass the batch interval: exact stem, then exact name.
        if score.quality <= NameMatchQuality::ExactStem
            && self
                .names
                .first()
                .is_some_and(|best| score.quality < best.score.quality)
        {
            self.last_batch = None;
        }
        let path = path();
        let candidate = RankedFileName {
            score,
            recent: self.recent.get(&path).copied().unwrap_or(usize::MAX),
            depth: path.components().count(),
            path,
        };
        if self.names.len() == FILE_NAME_LIMIT
            && self.names.last().is_some_and(|last| candidate > *last)
        {
            return !std::mem::replace(&mut self.names_truncated, true);
        }
        if !self.names.insert(candidate) {
            return false;
        }
        if self.names.len() <= FILE_NAME_LIMIT {
            return true;
        }
        self.names_truncated = true;
        self.names.pop_last();
        true
    }

    fn can_skip_names_below(&self, directory: &Path) -> bool {
        // A later directory may still contain a better match unless the list is full of exact names.
        self.recent.is_empty()
            && self.names_truncated
            && self.names.last().is_some_and(|last| {
                last.score.folder == Reverse(0)
                    && last.score.quality == NameMatchQuality::ExactName
                    && directory.components().count() >= last.depth
            })
    }

    fn finish_names(self, details: bool) -> Results {
        let paths = self.names.into_iter().map(|name| name.path).collect();
        if details {
            Results::FileDetails {
                paths,
                truncated: self.names_truncated,
                limit: FILE_NAME_LIMIT,
            }
        } else {
            Results::Files(paths)
        }
    }

    fn publish_names(&mut self, id: u64) {
        if self
            .last_batch
            .is_some_and(|last| last.elapsed() < Duration::from_millis(100))
        {
            return;
        }
        #[derive(Serialize)]
        struct Batch<'a> {
            id: u64,
            event: &'static str,
            paths: Vec<&'a Path>,
            truncated: bool,
        }
        if let Err(error) = write_message(&Batch {
            id,
            event: "searchBatch",
            paths: self
                .names
                .union(&self.preview)
                .take(FILE_NAME_LIMIT)
                .map(|name| name.path.as_path())
                .collect(),
            truncated: self.names_truncated,
        }) {
            self.output_error = Some(error.to_string());
            return;
        }
        self.last_batch = Some(Instant::now());
    }

    fn publish(&mut self, hits: Vec<Hit>, id: u64) {
        let remaining = MATCH_LIMIT - self.content.matches.len();
        self.content.truncated |= hits.len() > remaining;
        self.content
            .matches
            .extend(hits.into_iter().take(remaining));
        let batch = &self.content.matches[self.last_sent..];
        if batch.is_empty()
            || (batch.len() < 128
                && self
                    .last_batch
                    .is_some_and(|last| last.elapsed() < Duration::from_millis(35)))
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
        self.last_batch = Some(Instant::now());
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
    finder: &'a ContentMatcher<'a>,
    path: &'a Path,
    large: bool,
    limit: usize,
    position: Position,
    hits: Vec<Hit>,
}

impl DocumentScan<'_> {
    fn window(
        &mut self,
        text: &str,
        mut cursor: usize,
        end: usize,
        current: &impl Fn() -> bool,
    ) -> usize {
        if self.hits.len() > self.limit || (self.finder.overlap.is_some() && cursor >= end) {
            return end.max(cursor);
        }
        self.finder.visit(text, cursor, end, |from, to| {
            if !current() {
                return false;
            }
            self.position.advance(&text[cursor..from]);
            let before = &text[..from];
            let after = &text[to..];
            let original = &text[from..to];
            let prefix = before
                .char_indices()
                .rev()
                .take(BEFORE_CHARS)
                .take_while(|(_, ch)| !matches!(ch, '\r' | '\n'))
                .last()
                .map_or(from, |(index, _)| index);
            let suffix = after
                .char_indices()
                .take(AFTER_CHARS)
                .take_while(|(_, ch)| !matches!(ch, '\r' | '\n'))
                .last()
                .map_or(0, |(index, ch)| index + ch.len_utf8());
            let preview_end = original
                .char_indices()
                .nth(256)
                .map_or(original.len(), |(index, _)| index);
            let (match_length, match_hash) = if preview_end == original.len() {
                (original.encode_utf16().count(), None)
            } else {
                let (mut length, mut hash) = (0, 2166136261u32);
                for (index, unit) in original.encode_utf16().enumerate() {
                    if index % BLOCK_BYTES == 0 && !current() {
                        return false;
                    }
                    hash = (hash ^ u32::from(unit)).wrapping_mul(16777619);
                    length += 1;
                }
                (length, Some(hash))
            };
            self.hits.push(Hit {
                path: self.path.to_owned(),
                line: self.position.line,
                column: self.position.column,
                before: before[prefix..].to_owned(),
                matched: original[..preview_end].to_owned(),
                match_length,
                match_hash,
                after: after[..suffix].to_owned(),
                large: self.large,
            });
            self.position.column += match_length;
            if from != to {
                self.position.after_cr = false;
            }
            cursor = to;
            self.hits.len() <= self.limit
        });
        if self.finder.overlap.is_some() && cursor < end && self.hits.len() <= self.limit {
            self.position.advance(&text[cursor..end]);
        }
        end.max(cursor)
    }
}

#[derive(Default)]
struct RegexLines {
    pending: String,
    after_cr: bool,
}

impl RegexLines {
    fn complete(
        &mut self,
        text: &str,
        document: &mut DocumentScan<'_>,
        current: &impl Fn() -> bool,
    ) {
        if document.hits.len() <= document.limit {
            if self.pending.is_empty() {
                document.window(text, 0, text.len(), current);
            } else {
                self.pending.push_str(text);
                document.window(&self.pending, 0, self.pending.len(), current);
                self.pending.clear();
            }
        }
        document.position.line += 1;
        document.position.column = 0;
    }

    fn consume(
        &mut self,
        text: &str,
        eof: bool,
        document: &mut DocumentScan<'_>,
        current: &impl Fn() -> bool,
    ) {
        if text.is_empty() && !eof {
            return;
        }
        let mut start = usize::from(self.after_cr && text.starts_with('\n'));
        self.after_cr = false;
        let bytes = text.as_bytes();
        let mut check_block = true;
        while let Some(distance) = memchr2(b'\r', b'\n', &bytes[start..]) {
            if !current() || document.hits.len() > document.limit {
                return;
            }
            if check_block && self.pending.is_empty() {
                check_block = false;
                if let Some(last) = memrchr2(b'\n', b'\r', &bytes[start..]) {
                    let after = start + last + 1;
                    let complete = &text[start..after];
                    if document.finder.skips_lines(complete) {
                        let mut skipped = Position::default();
                        skipped.advance(complete);
                        document.position.line += skipped.line;
                        self.after_cr = after == bytes.len() && bytes[after - 1] == b'\r';
                        start = after;
                        break;
                    }
                }
            }
            let end = start + distance;
            self.complete(&text[start..end], document, current);
            start = end + 1;
            if bytes[end] == b'\r' {
                if bytes.get(start) == Some(&b'\n') {
                    start += 1;
                } else {
                    self.after_cr = start == bytes.len();
                }
            }
        }
        if eof {
            self.complete(&text[start..], document, current);
        } else if document.hits.len() <= document.limit {
            self.pending.push_str(&text[start..]);
        }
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
        let mut lines = RegexLines::default();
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
            if first {
                if disk && !eof && self.window.len() < 3 {
                    continue;
                }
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
            let keep = if let Some(overlap) = document.finder.overlap {
                let end = if eof {
                    text.len()
                } else {
                    text.floor_char_boundary(
                        text.len()
                            .saturating_sub(overlap.saturating_add(4 * AFTER_CHARS)),
                    )
                };
                cursor = if document.hits.len() <= document.limit {
                    document.window(text, cursor, end, &current)
                } else {
                    text.len()
                };
                text.floor_char_boundary(cursor.saturating_sub(4 * BEFORE_CHARS))
            } else {
                // Unbounded regexes need the complete logical line to preserve greediness and anchors.
                lines.consume(text, eof, document, &current);
                cursor = text.len();
                cursor
            };
            if eof {
                break;
            }
            if keep > 0 {
                self.window.copy_within(keep.., 0);
                self.window.truncate(self.window.len() - keep);
                cursor -= keep;
            }
        }
        Ok(())
    }
}

fn named(component: &std::ffi::OsStr, reserved: &str) -> bool {
    if cfg!(any(windows, target_os = "macos")) {
        component.eq_ignore_ascii_case(reserved)
    } else {
        component == reserved
    }
}

fn excluded_directory(name: &std::ffi::OsStr, respect_ignores: bool) -> bool {
    respect_ignores
        && ["node_modules", "target", "dist", "dist-shell"]
            .iter()
            .any(|reserved| named(name, reserved))
}

fn skip_entry(entry: &DirEntry, roots: &[PathBuf], respect_ignores: bool) -> bool {
    if entry.depth() == 0 {
        return entry
            .path()
            .components()
            .any(|part| named(part.as_os_str(), ".git"));
    }
    if named(entry.file_name(), ".git") {
        return true;
    }
    #[cfg(windows)]
    if entry.metadata().is_ok_and(|metadata| is_link(&metadata)) {
        return true;
    }
    entry.file_type().is_none_or(|kind| {
        kind.is_symlink()
            || (kind.is_dir()
                && (excluded_directory(entry.file_name(), respect_ignores)
                    || roots.iter().any(|root| root == entry.path())))
    })
}

fn overlay_in_scope(path: &Path, roots: &[PathBuf], respect_ignores: bool) -> bool {
    if path
        .components()
        .any(|part| named(part.as_os_str(), ".git"))
    {
        return false;
    }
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
    if relative.parent().is_some_and(|parent| {
        parent
            .components()
            .any(|part| excluded_directory(part.as_os_str(), respect_ignores))
    }) {
        return false;
    }
    path.ancestors()
        .take(relative.components().count())
        .all(|ancestor| match std::fs::symlink_metadata(ancestor) {
            Ok(metadata) => !is_link(&metadata),
            Err(error) => error.kind() == io::ErrorKind::NotFound,
        })
}

#[cfg(test)]
pub(crate) fn find(
    roots: Vec<PathBuf>,
    request: &Request,
    generation: &AtomicU64,
) -> Result<Results> {
    find_with_index(roots, request, generation, &mut FileIndex::default())
}

pub(crate) fn find_with_index(
    roots: Vec<PathBuf>,
    request: &Request,
    generation: &AtomicU64,
    file_index: &mut FileIndex,
) -> Result<Results> {
    let content = request.method == "findContent";
    if content && request.text.contains(['\r', '\n', '\0']) {
        return Err("请输入单行搜索文本。".into());
    }
    let filters = PathFilters::new(&request.include, &request.exclude)?;
    let ignores = request
        .respect_ignore_files
        .then(|| SearchIgnores::new(&roots));
    let name_query = request.text.to_lowercase();
    let finder = ContentMatcher::new(
        &request.text,
        !content || request.case_sensitive,
        content && request.whole_word,
        content && request.regex,
    )?;
    let stopped = AtomicBool::new(false);
    let current =
        || generation.load(Ordering::Relaxed) == request.id && !stopped.load(Ordering::Relaxed);
    let mut collector = Collector {
        recent: request
            .files
            .iter()
            .take(64)
            .enumerate()
            .map(|(rank, path)| (path.clone(), rank))
            .collect(),
        content: ContentResults {
            limit: MATCH_LIMIT,
            ..ContentResults::default()
        },
        ..Collector::default()
    };
    let Some(first) = roots.first() else {
        return Err("请先打开工程。".into());
    };
    // Filename-only indexing cannot reuse a filtered or unwatched filesystem snapshot.
    if !content
        && current()
        && (!name_query.is_empty() || request.method == "warmFiles")
        && !request.respect_ignore_files
        && request.include.is_empty()
        && request.exclude.is_empty()
        && let Some(version) = request.file_list_generation
    {
        file_index.search(
            &roots,
            version,
            request,
            &name_query,
            &mut collector,
            current,
        )?;
        if request.method == "warmFiles" {
            return Ok(Results::Warmed(file_index.complete()));
        }
        return Ok(collector.finish_names(request.details));
    }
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
            if !filters.allows(path, &roots, false)
                || !overlay_in_scope(path, &roots, request.respect_ignore_files)
                || ignores
                    .as_ref()
                    .is_some_and(|rules| rules.ignores(path, false))
            {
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
            let finder = finder.clone();
            let filters = &filters;
            let ignores = &ignores;
            let mut names = (!content).then(|| FileMatcher::new(&name_query));
            let stopped = &stopped;
            let mut scratch = Scratch::new(request.text.len());
            Box::new(move |entry| {
                if !current() {
                    return WalkState::Quit;
                }
                if entry.as_ref().is_ok_and(|entry| {
                    let directory = entry.file_type().is_some_and(|kind| kind.is_dir());
                    skip_entry(entry, roots, request.respect_ignore_files)
                        || (!content
                            && directory
                            && result.lock().is_ok_and(|collector| {
                                collector.can_skip_names_below(entry.path())
                            }))
                        || (entry.depth() > 0
                            && (!filters.allows(entry.path(), roots, directory)
                                || ignores
                                    .as_ref()
                                    .is_some_and(|rules| rules.ignores(entry.path(), directory))))
                }) {
                    return WalkState::Skip;
                }
                if !content {
                    let Ok(entry) = entry else {
                        return WalkState::Continue;
                    };
                    if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                        return WalkState::Continue;
                    }
                    let path = entry.path();
                    let Some(matcher) = names.as_mut() else {
                        return WalkState::Quit;
                    };
                    let Some(score) = matcher
                        .score(&entry.file_name().to_string_lossy())
                        .and_then(|score| matcher.in_directory(score, path.parent()?, roots))
                    else {
                        return WalkState::Continue;
                    };
                    let Ok(mut collector) = result.lock() else {
                        return WalkState::Quit;
                    };
                    if !current() {
                        return WalkState::Quit;
                    }
                    if collector.add_file(score, || path.to_owned()) && request.progress {
                        collector.publish_names(request.id);
                    }
                    if collector.output_error.is_some() {
                        stopped.store(true, Ordering::Relaxed);
                        return WalkState::Quit;
                    }
                    return WalkState::Continue;
                }
                let process = || -> io::Result<Option<Vec<Hit>>> {
                    let entry = entry.map_err(io::Error::other)?;
                    let Some(kind) = entry.file_type() else {
                        return Ok(None);
                    };
                    if !kind.is_file() {
                        return Ok(None);
                    }
                    let path = entry.path();
                    if request.documents.contains_key(path)
                        || path.extension().is_some_and(|ext| {
                            ext.eq_ignore_ascii_case(std::ffi::OsStr::new("pdf"))
                        })
                    {
                        return Ok(None);
                    }
                    let file = File::open(path)?;
                    let mut document = DocumentScan {
                        finder: &finder,
                        path,
                        large: false,
                        limit: MATCH_LIMIT,
                        position: Position::default(),
                        hits: Vec::new(),
                    };
                    document.large = file.metadata()?.len() > EDITABLE_FILE_LIMIT;
                    if let Err(error) = scratch.scan(file, &mut document, true, current) {
                        if error.kind() != io::ErrorKind::InvalidData
                            || document.large
                            || !current()
                            || (scratch.window.is_empty()
                                && !matches!(
                                    scratch.input.as_slice(),
                                    [0xff, 0xfe, ..] | [0xfe, 0xff, ..]
                                ))
                        {
                            return Err(error);
                        }
                        let bytes = crate::read_bytes(path).map_err(io::Error::other)?;
                        let decoded = crate::decode(&bytes, None).map_err(io::Error::other)?;
                        document.position = Position::default();
                        document.hits.clear();
                        scratch.scan(decoded.text.as_bytes(), &mut document, false, current)?;
                    }
                    Ok((!document.hits.is_empty()).then_some(document.hits))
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
                    Ok(Some(hits)) => collector.publish(hits, request.id),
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
        Ok(collector.finish_names(request.details))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_matches_are_published_without_waiting_for_another_hit() -> Result<()> {
        let mut names = FileMatcher::new("m13");
        let mut collector = Collector::default();
        for (name, immediate) in [
            ("m13-d01.c", false),
            ("M13.md", true),
            ("m13.js", false),
            ("m13", true),
            ("m13.h", false),
        ] {
            collector.last_batch = Some(Instant::now());
            let score = names.score(name).ok_or("缺少匹配")?;
            collector.add_file(score, || PathBuf::from(name));
            assert_eq!(collector.last_batch.is_none(), immediate, "{name}");
        }
        Ok(())
    }

    struct ShortReads<'a>(&'a [u8], usize);

    impl Read for ShortReads<'_> {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            let end = buffer.len().min(self.1);
            self.0.read(&mut buffer[..end])
        }
    }

    fn scan_options(
        source: &[u8],
        needle: &str,
        case: bool,
        word: bool,
        regex: bool,
        chunk: usize,
        limit: usize,
    ) -> io::Result<Vec<Hit>> {
        let finder = ContentMatcher::new(needle, case, word, regex).map_err(io::Error::other)?;
        let mut document = DocumentScan {
            finder: &finder,
            path: Path::new("source"),
            large: false,
            limit,
            position: Position::default(),
            hits: vec![],
        };
        Scratch::new(needle.len()).scan(ShortReads(source, chunk), &mut document, true, || true)?;
        Ok(document.hits)
    }

    #[test]
    fn unicode_and_whole_words_use_source_text_and_original_columns() -> io::Result<()> {
        let text = "😀KS kſ 识别KS _ks ks_ sks Ks\r\nKſ";
        for chunk in [1, 7, BLOCK_BYTES] {
            let hits = scan_options(
                text.as_bytes(),
                "ks",
                false,
                true,
                false,
                chunk,
                MATCH_LIMIT,
            )?;
            let actual: Vec<_> = hits
                .iter()
                .map(|hit| (hit.line, hit.column, hit.matched.as_str(), hit.match_length))
                .collect();
            assert_eq!(
                actual,
                [
                    (0, 2, "KS", 2),
                    (0, 5, "kſ", 2),
                    (0, 25, "Ks", 2),
                    (1, 0, "Kſ", 2)
                ]
            );
            let literal = scan_options(
                "u C++! C++x .c Xc".as_bytes(),
                "C++",
                true,
                true,
                false,
                chunk,
                MATCH_LIMIT,
            )?;
            assert_eq!(literal.len(), 1);
            let dots = scan_options(b".C xc", ".c", false, false, false, chunk, MATCH_LIMIT)?;
            assert_eq!(dots.len(), 1);
            assert_eq!(dots[0].matched, ".C");
        }
        let padding = "x".repeat(BLOCK_BYTES - 227);
        let boundary = format!("{padding} Kſ KSx KS");
        let hits = scan_options(
            boundary.as_bytes(),
            "ks",
            false,
            true,
            false,
            BLOCK_BYTES,
            MATCH_LIMIT,
        )?;
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].column, padding.len() + 1);
        Ok(())
    }

    #[test]
    fn line_regex_keeps_unbounded_matches_and_reports_bounded_previews() -> io::Result<()> {
        let body = "🚙a".repeat(BLOCK_BYTES);
        let source = format!("\u{feff}前BEGIN{body}END后\r\n\r尾\n");
        let hits = scan_options(
            source.as_bytes(),
            "begin.*end",
            false,
            false,
            true,
            BLOCK_BYTES,
            MATCH_LIMIT,
        )?;
        assert_eq!(hits.len(), 1);
        let hit = &hits[0];
        assert_eq!(
            (
                hit.line,
                hit.column,
                hit.before.as_str(),
                hit.after.as_str()
            ),
            (0, 1, "前", "后")
        );
        let whole = format!("BEGIN{body}END");
        assert_eq!(hit.matched, whole.chars().take(256).collect::<String>());
        assert_eq!(hit.match_length, 3 * BLOCK_BYTES + 8);
        let hash = whole.encode_utf16().fold(2166136261u32, |hash, unit| {
            (hash ^ u32::from(unit)).wrapping_mul(16777619)
        });
        assert_eq!(hit.match_hash, Some(hash));
        for chunk in [1, 2, 13, BLOCK_BYTES] {
            let empty = scan_options(
                "ab\r\n\r尾\n".as_bytes(),
                "^$|$",
                true,
                false,
                true,
                chunk,
                MATCH_LIMIT,
            )?;
            let coords: Vec<_> = empty.iter().map(|hit| (hit.line, hit.column)).collect();
            assert_eq!(coords, [(0, 2), (1, 0), (2, 1), (3, 0)]);
            assert!(
                empty
                    .iter()
                    .all(|hit| hit.matched.is_empty() && hit.match_length == 0)
            );
            let full = scan_options(b"a  abc!", "a|abc", true, true, true, chunk, MATCH_LIMIT)?;
            assert_eq!(
                full.iter()
                    .map(|item| item.matched.as_str())
                    .collect::<Vec<_>>(),
                ["a", "abc"]
            );
        }
        let invalid = [source.as_bytes(), &[0xff]].concat();
        assert!(scan_options(&invalid, ".*", false, false, true, BLOCK_BYTES, 1).is_err());
        assert!(
            ContentMatcher::new("([", false, false, true)
                .is_err_and(|error| error.starts_with("正则表达式"))
        );
        Ok(())
    }

    #[test]
    fn skipped_regex_blocks_preserve_line_anchors_and_exclude_cross_line_matches() -> io::Result<()>
    {
        let text = format!("{}\r\nfoo\rbar\nMARK\rmArK\n", "无匹配\r\n".repeat(120));
        for chunk in [3, 64, BLOCK_BYTES] {
            for needle in ["ma[r]k", "^ma[r]k$", r"\Ama[r]k\z", r"\bmark\b"] {
                let hits = scan_options(
                    text.as_bytes(),
                    needle,
                    false,
                    false,
                    true,
                    chunk,
                    MATCH_LIMIT,
                )?;
                assert_eq!(
                    hits.iter()
                        .map(|hit| (hit.line, hit.column))
                        .collect::<Vec<_>>(),
                    [(123, 0), (124, 0)]
                );
            }
            assert!(
                scan_options(
                    text.as_bytes(),
                    r"foo\s+bar",
                    false,
                    false,
                    true,
                    chunk,
                    MATCH_LIMIT
                )?
                .is_empty()
            );
            let empty = scan_options(b"", "^$", true, false, true, chunk, 1)?;
            assert_eq!(empty.len(), 1);
            let zeros = scan_options(
                "🥕".repeat(10005).as_bytes(),
                "^|x*",
                false,
                false,
                true,
                chunk,
                MATCH_LIMIT,
            )?;
            assert_eq!(zeros.len(), MATCH_LIMIT + 1);
            assert_eq!(zeros.last().map(|hit| hit.column), Some(2 * MATCH_LIMIT));
        }
        Ok(())
    }

    #[test]
    fn short_reads_preserve_unicode_columns_and_context() -> io::Result<()> {
        let needle = "🌱针";
        let finder = ContentMatcher::new(needle, true, false, false).map_err(io::Error::other)?;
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
