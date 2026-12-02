use crate::{Request, Result};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const MATCH_LIMIT: usize = 100;
const FILE_LIMIT: u64 = 4 * 1024 * 1024;

fn read_text(path: &Path) -> std::io::Result<Option<String>> {
    let file = File::open(path)?;
    if file.metadata()?.len() > FILE_LIMIT {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    file.take(FILE_LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > FILE_LIMIT || bytes.contains(&0) {
        return Ok(None);
    }
    Ok(String::from_utf8(bytes).ok())
}

struct Search<'a> {
    request: &'a Request,
    generation: &'a AtomicU64,
    results: Vec<Value>,
    skipped: usize,
    truncated: bool,
}

impl Search<'_> {
    fn current(&self) -> bool {
        self.generation.load(Ordering::Relaxed) == self.request.id
    }

    fn add(&mut self, value: Value) {
        if self.results.len() == MATCH_LIMIT {
            self.truncated = true;
        } else {
            self.results.push(value);
        }
    }

    fn lines(&mut self, path: &Path, text: &str) {
        // CodeMirror treats CR, LF and CRLF as line breaks.
        let mut rest = text;
        let mut row = 0usize;
        while !rest.is_empty() && self.current() && !self.truncated {
            let end = rest.find(['\n', '\r']).unwrap_or(rest.len());
            let line = &rest[..end];
            if let Some((before, after)) = line.split_once(&self.request.text) {
                let tail = before
                    .char_indices()
                    .rev()
                    .nth(29)
                    .map_or(0, |(byte, _)| byte);
                self.add(json!({"path":path,"line":row,"column":before.encode_utf16().count(),
                    "before": &before[tail..], "after": after.chars().take(60).collect::<String>()}));
            }
            rest = &rest[end..];
            if let Some(after) = rest.strip_prefix("\r\n") {
                rest = after;
            } else if let Some(after) = rest.strip_prefix(['\r', '\n']) {
                rest = after;
            }
            row += 1;
        }
    }
}

pub(crate) fn find(
    roots: Vec<PathBuf>,
    request: &Request,
    generation: &AtomicU64,
) -> Result<Value> {
    let contents = request.method == "findContent";
    let query = request.text.to_lowercase();
    let mut search = Search {
        request,
        generation,
        results: Vec::new(),
        skipped: 0,
        truncated: false,
    };
    let mut directories = VecDeque::from(roots.clone());
    while let Some(directory) = directories.pop_front() {
        if !search.current() || search.truncated || request.text.is_empty() {
            break;
        }
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(error) if roots.contains(&directory) => {
                return Err(format!("无法读取工程目录。{error}"));
            }
            Err(_) => {
                search.skipped += 1;
                continue;
            }
        };
        for entry in entries {
            if !search.current() || search.truncated {
                break;
            }
            let Ok(entry) = entry else {
                search.skipped += 1;
                continue;
            };
            let Ok(kind) = entry.file_type() else {
                search.skipped += 1;
                continue;
            };
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                let Ok(metadata) = entry.metadata() else {
                    search.skipped += 1;
                    continue;
                };
                if metadata.file_attributes() & 0x400 != 0 {
                    continue;
                }
            }
            let path = entry.path();
            let name = entry.file_name();
            if kind.is_dir() {
                if !roots.contains(&path)
                    && !matches!(
                        name.to_str(),
                        Some(".git" | "node_modules" | "target" | "dist" | "dist-shell")
                    )
                {
                    directories.push_back(path);
                }
            } else if kind.is_file() {
                if !contents {
                    if name.to_string_lossy().to_lowercase().contains(&query) {
                        search.add(json!(path));
                    }
                } else if let Some(buffer) = request.documents.get(&path) {
                    search.lines(&path, buffer);
                } else {
                    match read_text(&path) {
                        Ok(Some(text)) => {
                            search.lines(&path, text.strip_prefix('\u{feff}').unwrap_or(&text))
                        }
                        Ok(None) => {}
                        Err(_) => search.skipped += 1,
                    }
                }
            }
        }
    }
    if contents {
        search.results.sort_by(|left, right| {
            left["path"]
                .as_str()
                .cmp(&right["path"].as_str())
                .then_with(|| left["line"].as_u64().cmp(&right["line"].as_u64()))
        });
        Ok(json!({"matches":search.results,"truncated":search.truncated,"skipped":search.skipped}))
    } else {
        search
            .results
            .sort_by(|left, right| left.as_str().cmp(&right.as_str()));
        Ok(json!(search.results))
    }
}
