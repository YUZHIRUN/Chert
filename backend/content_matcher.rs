use crate::Result;
use memchr::memmem::Finder;
use regex::{Regex, RegexBuilder};

#[derive(Clone)]
enum Engine<'a> {
    Literal(Finder<'a>),
    Pattern(Regex),
}

#[derive(Clone)]
pub(crate) struct ContentMatcher<'a> {
    engine: Engine<'a>,
    pub(crate) overlap: Option<usize>,
    probe_lines: bool,
}

impl<'a> ContentMatcher<'a> {
    pub(crate) fn new(
        query: &'a str,
        case_sensitive: bool,
        whole_word: bool,
        regex_mode: bool,
    ) -> Result<Self> {
        if case_sensitive && !whole_word && !regex_mode {
            return Ok(Self {
                engine: Engine::Literal(Finder::new(query.as_bytes())),
                probe_lines: false,
                overlap: Some(query.len()),
            });
        }
        let source = if regex_mode {
            query.to_owned()
        } else {
            regex::escape(query)
        };
        let source = if whole_word {
            format!(r"\b{{start-half}}(?:{source})\b{{end-half}}")
        } else {
            source
        };
        let pattern = RegexBuilder::new(&source)
            .case_insensitive(!case_sensitive)
            .build()
            .map_err(|error| {
                let message = error.to_string();
                let reason = if message.contains("look-around") {
                    "当前不支持前瞻或后顾断言。"
                } else if message.contains("backreferences") {
                    "当前不支持反向引用。"
                } else if message.contains("unclosed group") {
                    "分组缺少右括号。"
                } else if message.contains("unclosed character class") {
                    "字符组缺少右方括号。"
                } else if message.contains("unrecognized escape") {
                    "转义序列无效。"
                } else if message.contains("repetition") {
                    "请检查重复次数和量词。"
                } else {
                    "请检查括号、字符范围、转义及表达式长度。"
                };
                format!("正则表达式无效。{reason}")
            })?;
        // Unicode simple folding preserves scalar count but can change its encoded byte width.
        let overlap = (!regex_mode).then(|| query.chars().count().saturating_mul(4));
        // Line and text anchors may match a line even when they fail on the combined block.
        let probe_lines = regex_mode
            && !query.contains(['^', '$'])
            && !query.contains(r"\A")
            && !query.contains(r"\z");
        Ok(Self {
            engine: Engine::Pattern(pattern),
            overlap,
            probe_lines,
        })
    }

    pub(crate) fn line_regex(&self) -> Option<&Regex> {
        match &self.engine {
            Engine::Pattern(regex) if self.overlap.is_none() => Some(regex),
            _ => None,
        }
    }

    pub(crate) fn skips_lines(&self, complete_lines: &str) -> bool {
        self.probe_lines
            && matches!(&self.engine, Engine::Pattern(regex) if !regex.is_match(complete_lines))
    }

    pub(crate) fn visit(
        &self,
        text: &str,
        start: usize,
        start_limit: usize,
        mut visit: impl FnMut(usize, usize) -> bool,
    ) {
        match &self.engine {
            Engine::Literal(finder) => {
                let search_end = text
                    .len()
                    .min(start_limit.saturating_add(finder.needle().len().saturating_sub(1)));
                for relative in finder.find_iter(&text.as_bytes()[start..search_end]) {
                    let from = start + relative;
                    if !visit(from, from + finder.needle().len()) {
                        break;
                    }
                }
            }
            Engine::Pattern(regex) if self.overlap.is_none() => {
                for found in regex.find_iter(text) {
                    if !visit(found.start(), found.end()) {
                        break;
                    }
                }
            }
            Engine::Pattern(regex) => {
                let mut offset = start;
                while let Some(found) = regex.find_at(text, offset) {
                    if found.start() >= start_limit || !visit(found.start(), found.end()) {
                        break;
                    }
                    offset = found.end();
                }
            }
        }
    }
}
