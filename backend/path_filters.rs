use crate::Result;
use std::path::{Path, PathBuf};
use wax::{Glob, Program};

struct Rule {
    pattern: Glob<'static>,
    absolute: bool,
    directory_only: bool,
    fold_class_case: bool,
}

impl Rule {
    fn matches(&self, path: &Path, relative: &Path, directory: bool) -> bool {
        let candidate = if self.absolute { path } else { relative };
        let candidate = if self.directory_only && !directory {
            let Some(parent) = candidate.parent() else {
                return false;
            };
            parent
        } else {
            candidate
        };
        candidate
            .ancestors()
            .filter(|part| !part.as_os_str().is_empty())
            .any(|part| {
                if self.fold_class_case || self.absolute {
                    let mut candidate = part.to_string_lossy().into_owned();
                    if self.fold_class_case {
                        candidate = candidate.to_lowercase();
                    }
                    if self.absolute {
                        candidate = candidate.replace('\\', "/");
                        self.pattern.is_match(candidate.trim_matches('/'))
                    } else {
                        self.pattern.is_match(candidate.as_str())
                    }
                } else {
                    self.pattern.is_match(part)
                }
            })
    }
}

pub(crate) struct PathFilters {
    include: Vec<Rule>,
    exclude: Vec<Rule>,
}

pub(crate) fn relative_path<'a>(path: &'a Path, roots: &[PathBuf]) -> Option<&'a Path> {
    roots
        .iter()
        .filter_map(|root| path.strip_prefix(root).ok())
        .min_by_key(|relative| relative.components().count())
}

impl PathFilters {
    pub(crate) fn new(include: &str, exclude: &str) -> Result<Self> {
        Ok(Self {
            include: rules(include, "包含")?,
            exclude: rules(exclude, "排除")?,
        })
    }

    pub(crate) fn allows(&self, path: &Path, roots: &[PathBuf], directory: bool) -> bool {
        if self.exclude.is_empty() && (directory || self.include.is_empty()) {
            return true;
        }
        let Some(relative) = relative_path(path, roots) else {
            return false;
        };
        !self
            .exclude
            .iter()
            .any(|rule| rule.matches(path, relative, directory))
            && (directory
                || self.include.is_empty()
                || self
                    .include
                    .iter()
                    .any(|rule| rule.matches(path, relative, false)))
    }
}

fn rules(source: &str, field: &str) -> Result<Vec<Rule>> {
    let mut rules = Vec::new();
    let mut start = 0;
    let mut braces = 0usize;
    let mut class = false;
    for (index, character) in source.char_indices() {
        match character {
            ']' if class => class = false,
            _ if class => {}
            '[' => class = true,
            '{' => braces += 1,
            '}' => braces = braces.saturating_sub(1),
            ',' if braces == 0 => {
                add_rule(&mut rules, &source[start..index], field)?;
                start = index + 1;
            }
            _ => {}
        }
    }
    add_rule(&mut rules, &source[start..], field)?;
    Ok(rules)
}

fn add_rule(rules: &mut Vec<Rule>, raw: &str, field: &str) -> Result<()> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(());
    }
    let normalized = raw.replace('\\', "/");
    let absolute = Path::new(&normalized).is_absolute();
    let anchored = normalized.starts_with("./");
    let body = normalized
        .strip_prefix("./")
        .unwrap_or(&normalized)
        .trim_end_matches('/');
    let directory_only = normalized.ends_with('/') || body.ends_with("/**");
    let body = body.trim_end_matches("/**");
    let body = if absolute {
        body.trim_start_matches('/')
    } else {
        body
    };
    let mut expression = String::new();
    if !absolute && !anchored && !body.starts_with("**/") && body != "**" {
        expression.push_str("**/");
    }
    if body.is_empty() {
        expression.push_str("**");
    } else {
        let mut characters = body.chars().peekable();
        let mut class = false;
        let mut previous = None;
        while let Some(character) = characters.next() {
            if character == '['
                && !class
                && characters.clone().nth(1) == Some(']')
                && let Some(&literal @ ('[' | ']')) = characters.peek()
            {
                expression.push('\\');
                expression.push(literal);
                characters.next();
                characters.next();
                continue;
            }
            if class
                && character == '-'
                && let (Some(start), Some(&end)) = (previous, characters.peek())
                && end != ']'
                && start > end
            {
                return Err(format!(
                    "{field}文件规则“{raw}”无效。字符范围 {start}-{end} 的起点大于终点。"
                ));
            }
            if !class && matches!(character, '$' | ':' | '<' | '>' | '(' | ')') {
                expression.push('\\');
            }
            expression.push(character);
            previous = if class && character != '-' {
                Some(character)
            } else {
                None
            };
            if character == '[' {
                class = true;
            }
            if character == ']' {
                class = false;
            }
        }
    }
    // Wax follows native case for literals but treats characters inside classes as explicit.
    let fold_class_case = cfg!(windows) && body.contains('[');
    let expression = if fold_class_case {
        expression.to_lowercase()
    } else {
        expression
    };
    let pattern = Glob::new(&expression).map_err(|_| {
        format!("{field}文件规则“{raw}”无效。请检查括号、字符范围及 ** 两侧的路径分隔符。")
    })?;
    rules.push(Rule {
        pattern: pattern.into_owned(),
        fold_class_case,
        absolute,
        directory_only: directory_only && !body.is_empty() && body != "**",
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_rules_apply_to_the_owning_workspace_root() -> Result<()> {
        let roots = vec![
            PathBuf::from("workspace"),
            PathBuf::from("workspace/embedded"),
            PathBuf::from("other"),
        ];
        let allows = |include: &str, exclude: &str, path: &str| -> Result<bool> {
            Ok(PathFilters::new(include, exclude)?.allows(Path::new(path), &roots, false))
        };
        for file in [
            "workspace/src/车.rs",
            "workspace/embedded/src/🚙.rs",
            "other/src/é.rs",
        ] {
            assert!(allows(r".\src\?.{rs,js}, docs", "", file)?);
        }
        assert!(!allows("./src/*.rs", "", "workspace/nested/src/x.rs")?);
        assert!(allows("src/*.rs", "", "workspace/nested/src/x.rs")?);
        assert!(!allows(
            "*.rs",
            "生成, other",
            "workspace/embedded/生成/x.rs"
        )?);
        assert!(allows("配置/[车船].{xml,rs}", "", "workspace/配置/车.xml")?);
        assert!(allows("folder/", "", "workspace/a/folder/one.txt")?);
        assert!(!allows("folder/", "", "workspace/a/folder")?);
        assert!(allows("./", "", "workspace/file")?);
        assert!(allows("**/src/**", "", "workspace/src/sub/hello.rs")?);
        let subtree = PathFilters::new("", "**/generated/**")?;
        assert!(!subtree.allows(Path::new("workspace/dir/generated"), &roots, true));
        assert!(subtree.allows(Path::new("workspace/dir/generated"), &roots, false));
        assert!(subtree.allows(Path::new("workspace/dir/generator"), &roots, true));
        assert!(!allows(
            "*.rs",
            "**/generated/**",
            "workspace/generated/x.rs"
        )?);
        assert!(allows("**/[a,b].rs", "", "workspace/,.rs")?);
        assert!(allows(
            "pkg$(1)/[[]item[]].rs",
            "",
            "workspace/pkg$(1)/[item].rs"
        )?);
        assert!(allows("模块/[a-c].xml", "", "workspace/模块/c.xml")?);
        assert!(!allows("?.rs", "", "workspace/长名.rs")?);
        assert!(
            PathFilters::new("src/[", "").is_err_and(|error| error.starts_with("包含文件规则"))
        );
        assert!(
            PathFilters::new("", "*.{rs,json")
                .is_err_and(|error| error.starts_with("排除文件规则"))
        );
        assert!(PathFilters::new("", "[z-a]").is_err());
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn windows_rules_accept_drive_paths_and_native_case() -> Result<()> {
        let roots = vec![PathBuf::from(r"C:\one"), PathBuf::from(r"D:\two")];
        let filters = PathFilters::new(r"c:\one\SRC\*.Rs", "")?;
        assert!(filters.allows(Path::new(r"C:\one\src\文件.rs"), &roots, false));
        assert!(!filters.allows(Path::new(r"D:\two\src\文件.rs"), &roots, false));
        let classes = PathFilters::new("[A-Z][a-z]?.RS", "[Q]??.rs")?;
        assert!(classes.allows(Path::new(r"C:\\one\\aB车.rs"), &roots, false));
        assert!(!classes.allows(Path::new(r"C:\\one\\qB车.rs"), &roots, false));
        let unc = PathFilters::new(r"\\server\share\src\*.rs", "")?;
        let network_roots = vec![PathBuf::from(r"\\server\share")];
        assert!(unc.allows(Path::new(r"\\server\share\src\a.rs"), &network_roots, false));
        Ok(())
    }
}
