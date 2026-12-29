use crate::content_matcher::ContentMatcher;
use crate::{
    EDITABLE_FILE_LIMIT, Request, Result, Workspace, decode, persist_checked, read_bytes, version,
};
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::borrow::Cow;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::ErrorKind;
use std::ops::Range;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Site {
    line: usize,
    column: usize,
    match_length: usize,
    matched: String,
    match_hash: Option<u32>,
    before: Option<String>,
    after: Option<String>,
    #[serde(rename = "override")]
    replacement_override: Option<String>,
}

#[derive(Serialize)]
struct Edit<'a> {
    line: usize,
    column: usize,
    from: usize,
    to: usize,
    before: &'a str,
    after: String,
    #[serde(skip)]
    bytes: Range<usize>,
    #[serde(skip)]
    input_index: usize,
}

fn conflict() -> String {
    "冲突：搜索结果或文件内容已改变，请重新搜索并预览。".into()
}

fn normalized(value: &str) -> Cow<'_, str> {
    if value.contains('\r') {
        Cow::Owned(value.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(value)
    }
}

fn capture_replacement(
    regex: &Regex,
    captures: &Captures<'_>,
    replacement: &str,
    remaining: usize,
) -> Result<String> {
    let mut result = String::new();
    let mut too_large = false;
    regex_automata::util::interpolate::string(
        replacement,
        |index, output| {
            if let Some(capture) = captures.get(index) {
                if !too_large && capture.len() <= remaining.saturating_sub(output.len()) {
                    output.push_str(capture.as_str());
                } else {
                    too_large = true;
                }
            }
        },
        |name| regex.capture_names().position(|entry| entry == Some(name)),
        &mut result,
    );
    if too_large || result.len() > remaining {
        return Err("替换后的内容超过 32 MiB 编辑上限。".into());
    }
    Ok(result)
}

fn expected(site: &Site, found: &str) -> bool {
    if let Some(expected_hash) = site.match_hash {
        found.starts_with(&site.matched)
            && found.encode_utf16().fold(2166136261u32, |hash, unit| {
                (hash ^ u32::from(unit)).wrapping_mul(16777619)
            }) == expected_hash
    } else {
        found == site.matched
    }
}

fn edits_for<'a>(text: &'a str, request: &Request) -> Result<Vec<Edit<'a>>> {
    if request.text.is_empty() || request.text.contains(['\r', '\n', '\0']) {
        return Err("请输入非空的单行搜索文本。".into());
    }
    if request.sites.is_empty() || request.sites.len() > 10_000 {
        return Err("请选择 1 至 10000 处搜索结果。".into());
    }
    let matcher = ContentMatcher::new(
        &request.text,
        request.case_sensitive,
        request.whole_word,
        request.regex,
    )?;
    let mut sites: Vec<_> = request.sites.iter().enumerate().collect();
    sites.sort_unstable_by_key(|(_, site)| (site.line, site.column));
    let mut pending = sites.into_iter().peekable();
    let replacement = normalized(&request.replacement);
    if replacement.contains('\0') || replacement.len() as u64 > EDITABLE_FILE_LIMIT {
        return Err("替换文字必须是 32 MiB 以内的文本。".into());
    }
    let mut edits = Vec::new();
    let mut remaining = EDITABLE_FILE_LIMIT as usize;
    let (mut byte_base, mut utf16_base) = (0, 0);
    for (line_number, line) in text.split('\n').enumerate() {
        let Some((_, next_site)) = pending.peek() else {
            break;
        };
        if next_site.line == line_number {
            let mut last_match = 0;
            let mut column = 0;
            let mut record = |start: usize,
                              end: usize,
                              captures: Option<(&Regex, &Captures<'_>)>|
             -> Result<bool> {
                let Some(&(input_index, site)) = pending.peek() else {
                    return Ok(false);
                };
                if site.line != line_number {
                    return Ok(false);
                }
                column += line[last_match..start].encode_utf16().count();
                last_match = start;
                if site.column < column {
                    return Err(conflict());
                }
                if site.column != column {
                    return Ok(true);
                }
                let found = &line[start..end];
                if found.encode_utf16().count() != site.match_length
                    || !expected(site, found)
                    || site
                        .before
                        .as_ref()
                        .is_some_and(|before| !line[..start].ends_with(before.as_str()))
                    || site
                        .after
                        .as_ref()
                        .is_some_and(|after| !line[end..].starts_with(after.as_str()))
                {
                    return Err(conflict());
                }
                let after = if let Some(value) = site.replacement_override.as_deref() {
                    let value = normalized(value);
                    if value.contains('\0') || value.len() > remaining {
                        return Err("单条替换文字无效或超过 32 MiB 编辑上限。".into());
                    }
                    value.into_owned()
                } else if let Some((regex, captures)) = captures {
                    capture_replacement(regex, captures, &replacement, remaining)?
                } else {
                    if replacement.len() > remaining {
                        return Err("替换后的内容超过 32 MiB 编辑上限。".into());
                    }
                    replacement.to_string()
                };
                remaining -= after.len();
                edits.push(Edit {
                    line: line_number,
                    column,
                    from: utf16_base + column,
                    to: utf16_base + column + site.match_length,
                    before: found,
                    after,
                    bytes: byte_base + start..byte_base + end,
                    input_index,
                });
                pending.next();
                Ok(pending
                    .peek()
                    .is_some_and(|(_, site)| site.line == line_number))
            };
            if let Some(regex) = matcher.line_regex() {
                for captures in regex.captures_iter(line) {
                    let matched = captures.get(0).ok_or("正则匹配缺少完整结果。")?;
                    if !record(matched.start(), matched.end(), Some((regex, &captures)))? {
                        break;
                    }
                }
            } else {
                let mut error = None;
                matcher.visit(line, 0, line.len(), |start, end| {
                    match record(start, end, None) {
                        Ok(more) => more,
                        Err(reason) => {
                            error = Some(reason);
                            false
                        }
                    }
                });
                if let Some(reason) = error {
                    return Err(reason);
                }
            }
            if pending
                .peek()
                .is_some_and(|(_, site)| site.line == line_number)
            {
                return Err(conflict());
            }
        }
        byte_base += line.len() + 1;
        utf16_base += line.encode_utf16().count() + 1;
    }
    if pending.next().is_some() {
        return Err(conflict());
    }
    Ok(edits)
}

fn snapshot(path: &std::path::Path, disk_version: &str, request: &Request) -> String {
    let mut hash = std::hash::DefaultHasher::new();
    (
        path,
        disk_version,
        &request.buffer,
        &request.text,
        &request.replacement,
        request.regex,
        request.whole_word,
        request.case_sensitive,
    )
        .hash(&mut hash);
    format!("{:016x}", hash.finish())
}

impl Workspace {
    pub(crate) fn replace_matches(&mut self, request: Request) -> Result<Value> {
        self.prepare_replacement(request).map_err(|message| {
            if message.starts_with("冲突：") {
                message
            } else {
                format!("失败：{message}")
            }
        })
    }

    fn prepare_replacement(&mut self, request: Request) -> Result<Value> {
        if fs::symlink_metadata(&request.path)
            .is_err_and(|error| error.kind() == ErrorKind::NotFound)
        {
            return Err("冲突：文件已移动或删除，请重新搜索。".into());
        }
        let path = self.tree_target(&request.path, false)?;
        if crate::streamed_format(&path) == Some("PDF") {
            return Err("PDF 文件以只读方式打开。".into());
        }
        let root = self
            .containing_root(&request.path)
            .ok_or("只能替换工程内的文件。")?;
        let mut ancestor = request.path.parent();
        while let Some(directory) = ancestor {
            if directory == root {
                break;
            }
            let metadata = fs::symlink_metadata(directory).map_err(|error| error.to_string())?;
            if crate::search_ignore::is_link(&metadata) {
                return Err("无法替换链接目录中的文件。".into());
            }
            ancestor = directory.parent();
        }
        let disk = read_bytes(&path)?;
        let disk_version = version(&disk);
        if !request.version.is_empty() && request.version != disk_version {
            return Err("冲突：磁盘内容与编辑器打开时的版本不同。".into());
        }
        if request.buffer.is_some()
            && (request.version.is_empty() || !self.opened.contains_key(&path))
        {
            return Err("冲突：未保存的编辑已关闭或缺少磁盘版本。".into());
        }
        let token = snapshot(&path, &disk_version, &request);
        let apply = request.method == "applyReplace";
        if apply && request.snapshot != token {
            return Err(conflict());
        }
        let permissions = fs::metadata(&path)
            .map_err(|error| error.to_string())?
            .permissions();
        if permissions.readonly() {
            return Err("文件为只读，无法替换。".into());
        }
        let crate::text_encoding::Decoded {
            text: disk_text,
            crlf,
            mixed,
            encoding,
        } = decode(&disk, self.encodings.get(&path).map(String::as_str))?;
        if mixed {
            return Err("混合换行文件当前以只读方式打开。".into());
        }
        let source = match request.buffer.as_deref() {
            Some(buffer)
                if buffer.contains(['\r', '\0']) || buffer.len() as u64 > EDITABLE_FILE_LIMIT =>
            {
                return Err("编辑器内容含无效字符或超过 32 MiB 编辑上限。".into());
            }
            Some(buffer) => Cow::Borrowed(buffer),
            None => normalized(&disk_text),
        };
        let mut edits = edits_for(&source, &request)?;
        let replaced_bytes: usize = edits.iter().map(|edit| edit.before.len()).sum();
        let replacement_bytes: usize = edits.iter().map(|edit| edit.after.len()).sum();
        let length = source.len() - replaced_bytes + replacement_bytes;
        let bom_length = if disk.starts_with(&[0xef, 0xbb, 0xbf]) {
            3
        } else {
            0
        };
        let inserted_newlines: usize = edits
            .iter()
            .map(|edit| memchr::memchr_iter(b'\n', edit.after.as_bytes()).count())
            .sum();
        let extra_returns = if crlf {
            memchr::memchr_iter(b'\n', source.as_bytes()).count() + inserted_newlines
        } else {
            0
        };
        if (length + bom_length + extra_returns) as u64 > EDITABLE_FILE_LIMIT {
            return Err("替换后的文件超过 32 MiB 编辑上限。".into());
        }
        let mut saved_version = disk_version;
        if apply && request.buffer.is_none() && edits.iter().any(|edit| edit.before != edit.after) {
            let mut changed = String::with_capacity(length);
            let mut cursor = 0;
            for edit in &edits {
                changed.push_str(&source[cursor..edit.bytes.start]);
                changed.push_str(&edit.after);
                cursor = edit.bytes.end;
            }
            changed.push_str(&source[cursor..]);
            let bytes = crate::text_encoding::encode(&changed, encoding, crlf, Some(&disk))?;
            persist_checked(&path, &disk, &bytes, permissions)?;
            saved_version = version(&bytes);
            if let Some(opened) = self.opened.get_mut(&path) {
                *opened = bytes
            }
        }
        edits.sort_unstable_by_key(|edit| edit.input_index);
        Ok(json!({"snapshot":token,"edits":edits,"version":saved_version}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::error::Error;
    use std::path::Path;

    type TestResult = std::result::Result<(), Box<dyn Error>>;

    fn run(workspace: &mut Workspace, value: &Value) -> Result<Value> {
        workspace.execute(serde_json::from_value(value.clone()).map_err(|error| error.to_string())?)
    }

    fn site(line: usize, column: usize, matched: &str) -> Value {
        json!({"line":line,"column":column,"matched":matched,"matchLength":matched.encode_utf16().count()})
    }

    fn workspace(root: &Path) -> Result<Workspace> {
        Ok(Workspace {
            roots: vec![crate::absolute(root)?],
            ..Workspace::default()
        })
    }

    #[test]
    fn preview_revalidates_visible_search_context_on_the_same_line() -> TestResult {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("context.txt");
        let mut service = workspace(directory.path())?;
        let source = format!("上一行\r\n{}🚗 body 旧值\r\n末行", "前".repeat(22_000));
        fs::write(&path, &source)?;
        let find: Request =
            serde_json::from_value(json!({"id":1,"method":"findContent","text":"body"}))?;
        let hits = serde_json::to_value(crate::search::find(
            service.roots.clone(),
            &find,
            &std::sync::atomic::AtomicU64::new(1),
        )?)?;
        let hit = &hits["matches"][0];
        let before = hit["before"].as_str().ok_or("缺少搜索上下文")?;
        assert!(before.ends_with("🚗 ") && !before.contains(['\r', '\n']));
        assert_eq!(hit["after"], " 旧值");
        let mut request = json!({"id":2,"method":"previewReplace","path":path,"text":"body","replacement":"value","sites":[hit]});
        assert_eq!(run(&mut service, &request)?["edits"][0]["before"], "body");
        for changed in [source.replace('🚗', "🚙"), source.replace("旧值", "新值")] {
            fs::write(&path, &changed)?;
            assert!(
                run(&mut service, &request).is_err_and(|message| message.starts_with("冲突："))
            );
            assert_eq!(fs::read_to_string(&path)?, changed);
        }
        fs::write(&path, source)?;
        request["sites"][0]["before"] = json!("🚗 ");
        request["sites"][0]["after"] = json!(" 旧");
        assert_eq!(run(&mut service, &request)?["edits"][0]["before"], "body");
        Ok(())
    }

    #[test]
    fn selective_apply_keeps_utf8_bom_crlf_and_updates_open_baseline() -> TestResult {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("apply.txt");
        let original = "\u{feff}🚗 error_4 ERROR_404\r\n中文 error_77\r\n";
        fs::write(&path, original.as_bytes())?;
        let mut service = workspace(directory.path())?;
        let opened = run(&mut service, &json!({"id":0,"method":"open","path":path}))?;
        let first = site(0, 3, "error_4");
        let second = site(0, 11, "ERROR_404");
        let third = site(1, 3, "error_77");
        let mut request = json!({"id":1,"method":"previewReplace","path":path,"text":r"(?P<prefix>error)_(\d+)",
            "regex":true,"wholeWord":true,"replacement":"$prefix:$2:$$","version":opened["version"],
            "sites":[third,first,second]});
        let preview = run(&mut service, &request)?;
        let edits = preview["edits"].as_array().ok_or("missing edits")?;
        assert_eq!(edits.len(), 3);
        assert_eq!(edits[0]["after"], "error:77:$");
        assert_eq!(
            (edits[1]["from"].as_u64(), edits[1]["to"].as_u64()),
            (Some(3), Some(10))
        );
        assert_eq!(edits[2]["after"], "ERROR:404:$");
        assert_eq!(fs::read(&path)?, original.as_bytes());
        request["method"] = json!("applyReplace");
        request["snapshot"] = preview["snapshot"].clone();
        request["sites"] = json!([third, second]);
        request["sites"][0]["override"] = json!("");
        request["sites"][1]["override"] = json!("$1\n追加");
        let applied = run(&mut service, &request)?;
        let bytes = fs::read(&path)?;
        assert_eq!(
            bytes,
            "\u{feff}🚗 error_4 $1\r\n追加\r\n中文 \r\n".as_bytes()
        );
        assert_eq!(service.opened.get(&crate::absolute(&path)?), Some(&bytes));
        assert_eq!(applied["version"], version(&bytes));
        assert!(run(&mut service, &request).is_err_and(|error| error.starts_with("冲突：")));
        Ok(())
    }

    #[test]
    fn independent_disk_and_dirty_buffer_changes_are_conflicts() -> TestResult {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("dirty.txt");
        fs::write(&path, "body\n")?;
        let mut service = workspace(directory.path())?;
        let opened = run(&mut service, &json!({"id":0,"method":"open","path":path}))?;
        let mut request = json!({"id":1,"method":"previewReplace","path":path,"text":r"^","replacement":"🚗",
            "buffer":"修改\nbody\n", "version":opened["version"],"regex":true,"sites":[site(1,0,"")]});
        let preview = run(&mut service, &request)?;
        request["method"] = json!("applyReplace");
        request["snapshot"] = preview["snapshot"].clone();
        let edits = run(&mut service, &request)?;
        assert_eq!(edits["edits"][0]["from"], 3);
        assert_eq!(edits["edits"][0]["to"], 3);
        assert_eq!(edits["version"], opened["version"]);
        assert_eq!(fs::read_to_string(&path)?, "body\n");
        request["buffer"] = json!("新的修改\nbody\n");
        assert!(run(&mut service, &request).is_err_and(|message| message.starts_with("冲突：")));
        request["buffer"] = json!("修改\nbody\n");
        fs::write(&path, "external\n")?;
        assert!(run(&mut service, &request).is_err_and(|message| message.starts_with("冲突：")));
        assert_eq!(fs::read_to_string(&path)?, "external\n");
        Ok(())
    }

    #[test]
    fn validates_long_hits_stale_ranges_and_read_only_files() -> TestResult {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("readonly.txt");
        let source = format!("xx {} yy", "界".repeat(320));
        fs::write(&path, &source)?;
        let mut service = workspace(directory.path())?;
        let matched = "界".repeat(320);
        let hash = matched.encode_utf16().fold(2166136261u32, |hash, unit| {
            (hash ^ u32::from(unit)).wrapping_mul(16777619)
        });
        let mut request = json!({"id":9,"method":"previewReplace","path":path,"text":"界+","regex":true,"replacement":"",
            "sites":[{"line":0,"column":3,"matched":"界".repeat(256),"matchLength":320,"matchHash":hash}]});
        let preview = run(&mut service, &request)?;
        assert_eq!(preview["edits"][0]["to"], 323);
        request["method"] = json!("applyReplace");
        request["snapshot"] = preview["snapshot"].clone();
        request["sites"][0]["matchHash"] = json!(0);
        assert!(run(&mut service, &request).is_err_and(|message| message.starts_with("冲突：")));
        request["sites"][0]["matchHash"] = json!(hash);
        let permissions = fs::metadata(&path)?.permissions();
        let mut protected = permissions.clone();
        protected.set_readonly(true);
        fs::set_permissions(&path, protected)?;
        let refused = run(&mut service, &request);
        fs::set_permissions(&path, permissions)?;
        assert!(
            refused.is_err_and(|message| message.starts_with("失败：") && message.contains("只读"))
        );
        assert_eq!(fs::read_to_string(&path)?, source);
        fs::remove_file(&path)?;
        assert!(run(&mut service, &request).is_err_and(|message| message.starts_with("冲突：")));
        Ok(())
    }

    #[test]
    fn rejects_duplicate_sites_changed_patterns_and_mixed_line_endings() -> TestResult {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("file.txt");
        fs::write(&path, "Hello\n")?;
        let mut service = workspace(directory.path())?;
        let mut request = json!({"id":1,"method":"previewReplace","path":path,"text":"hello","replacement":"$1","sites":[site(0,0,"Hello")]});
        let preview = run(&mut service, &request)?;
        assert_eq!(preview["edits"][0]["after"], "$1");
        request["method"] = json!("applyReplace");
        request["snapshot"] = preview["snapshot"].clone();
        request["sites"] = json!([site(0, 0, "Hello"), site(0, 0, "Hello")]);
        assert!(run(&mut service, &request).is_err_and(|message| message.starts_with("冲突：")));
        request["sites"] = json!([site(0, 0, "Hello")]);
        request["wholeWord"] = json!(true);
        assert!(run(&mut service, &request).is_err_and(|message| message.starts_with("冲突：")));
        fs::write(&path, "Hello\r\nworld\n")?;
        request["method"] = json!("previewReplace");
        assert!(run(&mut service, &request).is_err_and(|message| message.contains("只读")));
        Ok(())
    }
}
