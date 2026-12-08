#[cfg(test)]
#[path = "syntax_test.rs"]
mod tests;

use crate::Result;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use tree_sitter::{Language, QueryError};
use tree_sitter_highlight::{HighlightConfiguration, HighlightEvent, Highlighter};
use tree_sitter_language::LanguageFn;

const C_HIGHLIGHTS: &str = include_str!("queries/c/highlights.scm");
const C_INJECTIONS: &str = include_str!("queries/c/injections.scm");
const CPP_HIGHLIGHTS: &str = include_str!("queries/cpp/highlights.scm");
const CPP_INJECTIONS: &str = include_str!("queries/cpp/injections.scm");
const DOXYGEN_HIGHLIGHTS: &str = include_str!("queries/doxygen/highlights.scm");
const DOXYGEN_INJECTIONS: &str = include_str!("queries/doxygen/injections.scm");

unsafe extern "C" {
    fn tree_sitter_doxygen() -> *const ();
}

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Dialect {
    C,
    Cpp,
}

#[derive(Deserialize)]
pub struct Request {
    editor: u64,
    revision: u64,
    language: Dialect,
    source: Option<String>,
    from: usize,
    to: usize,
    #[serde(default)]
    overview: usize,
}

#[derive(Serialize)]
struct Packet {
    from: usize,
    offsets: Vec<usize>,
    tokens: Vec<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response<'a> {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    needs_source: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    viewport: Option<Packet>,
    #[serde(skip_serializing_if = "Option::is_none")]
    overview: Option<Packet>,
    roles: &'a [String],
}

struct Span {
    line: usize,
    from: u32,
    to: u32,
    capture: u32,
    bracket_depth: u8,
}

struct Document {
    editor: u64,
    revision: u64,
    language: Dialect,
    lines: usize,
    spans: Vec<Span>,
}

impl Document {
    fn rows(&self, from: usize, to: usize) -> Result<Packet> {
        if from == 0 || to < from || to > self.lines {
            return Err("语法着色请求的行号超出文档。".into());
        }
        let mut offsets = Vec::with_capacity(to - from + 2);
        let mut tokens = Vec::new();
        let first = self.spans.partition_point(|span| span.line < from);
        let mut spans = self.spans[first..].iter().peekable();
        for line in from..=to {
            offsets.push(tokens.len());
            while let Some(span) = spans.next_if(|span| span.line == line) {
                tokens.extend([
                    span.from,
                    span.to,
                    span.capture,
                    u32::from(span.bracket_depth),
                ]);
            }
        }
        offsets.push(tokens.len());
        Ok(Packet {
            from,
            offsets,
            tokens,
        })
    }
}

pub struct Service {
    c: HighlightConfiguration,
    cpp: HighlightConfiguration,
    doxygen: HighlightConfiguration,
    captures: Vec<String>,
    highlighter: Highlighter,
    documents: VecDeque<Document>,
}

impl Service {
    pub fn new() -> std::result::Result<Self, QueryError> {
        let mut c = HighlightConfiguration::new(
            tree_sitter_c::LANGUAGE.into(),
            "c",
            C_HIGHLIGHTS,
            C_INJECTIONS,
            "",
        )?;
        let mut cpp = HighlightConfiguration::new(
            tree_sitter_cpp::LANGUAGE.into(),
            "c++",
            CPP_HIGHLIGHTS,
            CPP_INJECTIONS,
            "",
        )?;
        let language = Language::new(unsafe { LanguageFn::from_raw(tree_sitter_doxygen) });
        // Keep the upstream node queries. Give the documentation keywords a distinct theme role.
        let documentation = DOXYGEN_HIGHLIGHTS
            .replace("@keyword", "@comment.doc.tag")
            .replace("@tag", "@comment.doc.tag")
            .replace("@_param", "@comment.doc.tag");
        let mut doxygen = HighlightConfiguration::new(
            language,
            "doxygen",
            &documentation,
            DOXYGEN_INJECTIONS,
            "",
        )?;
        let mut captures: Vec<_> = c
            .names()
            .iter()
            .chain(cpp.names())
            .chain(doxygen.names())
            .filter(|name| !name.starts_with('_') && !name.starts_with("injection."))
            .map(|name| (*name).to_owned())
            .collect();
        captures.sort_unstable();
        captures.dedup();
        for config in [&mut c, &mut cpp, &mut doxygen] {
            config.configure(&captures);
        }
        Ok(Self {
            c,
            cpp,
            doxygen,
            captures,
            highlighter: Highlighter::new(),
            documents: VecDeque::new(),
        })
    }

    pub fn highlight(&mut self, request: Request) -> Result<Response<'_>> {
        let matches = |document: &Document| {
            document.editor == request.editor
                && document.revision == request.revision
                && document.language == request.language
        };
        let existing = self.documents.iter().position(matches);
        let document = if let Some(index) = existing {
            self.documents
                .remove(index)
                .ok_or("无法读取语法着色缓存。")?
        } else if let Some(source) = request.source {
            if source.len() as u64 > crate::EDITABLE_FILE_LIMIT {
                return Err("文件超过语法着色支持的大小。".into());
            }
            let (lines, spans) = self.parse(request.language, &source)?;
            self.documents
                .retain(|entry| entry.editor != request.editor);
            Document {
                editor: request.editor,
                revision: request.revision,
                language: request.language,
                lines,
                spans,
            }
        } else {
            return Ok(Response {
                needs_source: true,
                viewport: None,
                overview: None,
                roles: &self.captures,
            });
        };

        let viewport = document.rows(request.from, request.to)?;
        let overview = (request.overview > 0)
            .then(|| document.rows(1, request.overview))
            .transpose()?;
        self.documents.push_back(document);
        if self.documents.len() > 6 {
            self.documents.pop_front();
        }
        Ok(Response {
            needs_source: false,
            viewport: Some(viewport),
            overview,
            roles: &self.captures,
        })
    }

    fn parse(&mut self, dialect: Dialect, source: &str) -> Result<(usize, Vec<Span>)> {
        let configuration = match dialect {
            Dialect::C => &self.c,
            Dialect::Cpp => &self.cpp,
        };
        let events = self
            .highlighter
            .highlight(
                configuration,
                source.as_bytes(),
                None,
                None,
                |language| match language {
                    "c" | "C" => Some(&self.c),
                    "c++" | "cpp" | "C++" => Some(&self.cpp),
                    "doxygen" => Some(&self.doxygen),
                    _ => None,
                },
            )
            .map_err(|error| format!("Tree-sitter 无法着色。{error}"))?;

        let bracket_capture = self
            .captures
            .iter()
            .position(|capture| capture == "punctuation.bracket")
            .map(|index| index as u32 + 1);
        let mut open_brackets: Vec<(&str, usize, u8)> = Vec::new();
        let mut active = Vec::new();
        let mut spans: Vec<Span> = Vec::new();
        let mut line = 1;
        let mut column = 0;
        for event in events {
            match event.map_err(|error| format!("Tree-sitter 无法着色。{error}"))? {
                HighlightEvent::HighlightStart(highlight) => {
                    let capture =
                        u32::try_from(highlight.0 + 1).map_err(|error| error.to_string())?;
                    active.push(capture);
                }
                HighlightEvent::HighlightEnd => {
                    active.pop();
                }
                HighlightEvent::Source { start, end } => {
                    let chunk = source
                        .get(start..end)
                        .ok_or("语法标记的 UTF-8 位置无效。")?;
                    for part in chunk.split_inclusive('\n') {
                        let text = part.strip_suffix('\n').unwrap_or(part);
                        let length = u32::try_from(text.encode_utf16().count())
                            .map_err(|error| error.to_string())?;
                        if let Some(&capture) = active.last()
                            && length > 0
                        {
                            let mut bracket_depth = 0;
                            if Some(capture) == bracket_capture {
                                match text {
                                    "(" | "[" | "{" => {
                                        let close = match text {
                                            "(" => ")",
                                            "[" => "]",
                                            _ => "}",
                                        };
                                        let depth = (open_brackets.len() % 6 + 1) as u8;
                                        open_brackets.push((close, spans.len(), depth));
                                    }
                                    ")" | "]" | "}" => {
                                        if let Some(&(close, index, depth)) = open_brackets.last()
                                            && close == text
                                        {
                                            open_brackets.pop();
                                            spans[index].bracket_depth = depth;
                                            bracket_depth = depth;
                                        }
                                    }
                                    _ => {}
                                }
                            }
                            spans.push(Span {
                                line,
                                from: column,
                                to: column + length,
                                capture,
                                bracket_depth,
                            });
                        }
                        if text.len() < part.len() {
                            line += 1;
                            column = 0;
                        } else {
                            column += length;
                        }
                    }
                }
            }
        }
        Ok((line, spans))
    }
}
