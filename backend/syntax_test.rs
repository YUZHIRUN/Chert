use super::*;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

fn corpus_files(directory: &Path, files: &mut Vec<PathBuf>) -> std::io::Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_dir() {
            corpus_files(&entry.path(), files)?;
        } else if kind.is_file() && crate::definition::supports(&entry.path()) {
            files.push(entry.path());
        }
    }
    Ok(())
}

#[test]
#[ignore = "requires the local Zed checkout and BSW source directory"]
fn zed_queries_match_bsw() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let zed = PathBuf::from(std::env::var_os("CHERT_ZED_GRAMMARS").ok_or("CHERT_ZED_GRAMMARS")?);
    let bsw = PathBuf::from(std::env::var_os("CHERT_BSW_CORPUS").ok_or("CHERT_BSW_CORPUS")?);
    let mut configurations = Vec::new();
    for (folder, name, language, highlights, injections) in [
        (
            "c",
            "c",
            tree_sitter_c::LANGUAGE.into(),
            C_HIGHLIGHTS,
            C_INJECTIONS,
        ),
        (
            "cpp",
            "c++",
            tree_sitter_cpp::LANGUAGE.into(),
            CPP_HIGHLIGHTS,
            CPP_INJECTIONS,
        ),
    ] {
        let directory = zed.join(folder);
        let upstream_highlights = fs::read_to_string(directory.join("highlights.scm"))?;
        let upstream_injections = fs::read_to_string(directory.join("injections.scm"))?;
        // The reference checkout and Chert can use different Git line-ending policies.
        let normalize = |source: &str| source.replace("\r\n", "\n");
        assert_eq!(normalize(&upstream_highlights), normalize(highlights));
        assert_eq!(normalize(&upstream_injections), normalize(injections));
        configurations.push(HighlightConfiguration::new(
            language,
            name,
            &upstream_highlights,
            &upstream_injections,
            "",
        )?);
    }
    let mut names: Vec<_> = configurations
        .iter()
        .flat_map(|config| config.names())
        .filter(|capture| !capture.starts_with('_') && !capture.starts_with("injection."))
        .map(|name| (*name).to_owned())
        .collect();
    names.sort_unstable();
    names.dedup();
    for config in &mut configurations {
        config.configure(&names);
    }

    let mut reference = Highlighter::new();
    let mut chert = Service::new()?;
    let mut files = Vec::new();
    corpus_files(&bsw, &mut files)?;
    files.sort();
    assert!(!files.is_empty(), "the BSW corpus is empty");
    let mut compared = 0;
    let mut documented = 0;
    let mut slowest = std::time::Duration::ZERO;
    let total = Instant::now();
    for (index, path) in files.iter().enumerate() {
        let text = fs::read_to_string(path)?;
        let text = text
            .strip_prefix('\u{feff}')
            .unwrap_or(&text)
            .replace("\r\n", "\n");
        let dialect = if path.extension().is_some_and(|ext| ext == "c") {
            Dialect::C
        } else {
            Dialect::Cpp
        };
        let rows: Vec<_> = text.split('\n').collect();
        let columns: Vec<_> = rows
            .iter()
            .map(|line| line.encode_utf16().count())
            .collect();
        let mut line_offsets = vec![0];
        for line in &rows {
            line_offsets.push(line_offsets.last().copied().ok_or("line offset")? + line.len() + 1);
        }
        let config = &configurations[usize::from(dialect == Dialect::Cpp)];
        let mut expected: Vec<_> = columns.iter().map(|length| vec![None; *length]).collect();
        let mut stack = Vec::new();
        for event in reference.highlight(config, text.as_bytes(), None, None, |language| {
            configurations
                .iter()
                .find(|config| config.language_name == language)
        })? {
            match event? {
                HighlightEvent::HighlightStart(mark) => stack.push((mark.0, None)),
                HighlightEvent::HighlightEnd => {
                    stack.pop();
                }
                HighlightEvent::Source { start, end } => {
                    let Some((scope, documentation)) = stack.last_mut() else {
                        continue;
                    };
                    let mut name = names[*scope].as_str();
                    if name == "comment"
                        && *documentation.get_or_insert_with(|| {
                            ["/**", "/*!", "///", "//!"]
                                .into_iter()
                                .any(|prefix| text[start..end].starts_with(prefix))
                        })
                    {
                        name = "documentation";
                    }
                    let line = line_offsets.partition_point(|offset| *offset <= start) - 1;
                    for (row, values) in expected.iter_mut().enumerate().skip(line) {
                        let begin = line_offsets[row];
                        if begin >= end {
                            break;
                        }
                        let text_end = begin + rows[row].len();
                        let start = start.max(begin);
                        let end = end.min(text_end);
                        if start < end {
                            let first = text[begin..start].encode_utf16().count();
                            let last = first + text[start..end].encode_utf16().count();
                            values[first..last].fill(Some(name));
                        }
                    }
                }
            }
        }

        let time = Instant::now();
        let result = chert.highlight(Request {
            editor: index as u64,
            revision: 1,
            language: dialect,
            source: Some(text.clone()),
            from: 1,
            to: rows.len(),
            overview: 0,
        })?;
        slowest = slowest.max(time.elapsed());
        let packet = result.viewport.ok_or("missing syntax result")?;
        assert_eq!(packet.offsets.len(), rows.len() + 1);
        for (index, expected) in expected.iter().enumerate() {
            let mut actual = vec![None; columns[index]];
            let range = packet.offsets[index]..packet.offsets[index + 1];
            for span in packet.tokens[range].chunks_exact(4) {
                let [from, to, role, _] = span else {
                    return Err("invalid span".into());
                };
                let scope = result
                    .roles
                    .get(*role as usize - 1)
                    .ok_or("capture index")?;
                actual[*from as usize..*to as usize].fill(Some(scope.as_str()));
            }
            for (column, (&expected, &actual)) in expected.iter().zip(&actual).enumerate() {
                if expected == Some("documentation") {
                    assert!(
                        actual.is_some(),
                        "unclassified documentation in {}",
                        path.display()
                    );
                    documented += usize::from(actual == Some("comment.doc.tag"));
                    continue;
                }
                assert_eq!(
                    actual,
                    expected,
                    "{}:{} UTF-16 column {}",
                    path.display(),
                    index + 1,
                    column + 1
                );
                compared += usize::from(expected.is_some());
            }
        }
    }
    println!(
        "Zed corpus: {} files, {compared} highlighted UTF-16 units, {documented} Doxygen tag units. Slowest parse {slowest:?}, total {:?}.",
        files.len(),
        total.elapsed()
    );
    Ok(())
}
