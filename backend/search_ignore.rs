use ignore::gitignore::{Gitignore, GitignoreBuilder};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

#[derive(Clone, Default)]
struct DirectoryRules {
    hidden: bool,
    matchers: Vec<Arc<Gitignore>>,
}

impl DirectoryRules {
    fn ignores(&self, path: &Path, directory: bool) -> bool {
        self.hidden
            || self
                .matchers
                .iter()
                .rev()
                .map(|matcher| matcher.matched(path, directory))
                .find(|result| !result.is_none())
                .is_some_and(|result| result.is_ignore())
    }
}

struct Root {
    path: PathBuf,
    boundary: PathBuf,
    directories: RwLock<HashMap<PathBuf, Arc<DirectoryRules>>>,
}

impl Root {
    fn rules(&self, directory: &Path) -> Arc<DirectoryRules> {
        if let Some(rules) = self
            .directories
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(directory)
        {
            return rules.clone();
        }
        let inherited = directory
            .parent()
            .filter(|_| directory != self.boundary)
            .map(|parent| self.rules(parent))
            .unwrap_or_default();
        let rules = if inherited.hidden {
            inherited
        } else if !self.path.starts_with(directory) && inherited.ignores(directory, true) {
            // An ignored ancestor cannot hide an explicitly opened project.
            Arc::new(DirectoryRules {
                hidden: true,
                matchers: Vec::new(),
            })
        } else {
            let file = directory.join(".gitignore");
            match file.symlink_metadata() {
                Ok(metadata) if metadata.is_file() && !is_link(&metadata) => {
                    let mut builder = GitignoreBuilder::new(directory);
                    let result = builder
                        .case_insensitive(cfg!(any(windows, target_os = "macos")))
                        .and_then(|builder| {
                            if let Some(warning) = builder.add(&file) {
                                eprintln!("无法应用 {} 的部分忽略规则。{warning}", file.display());
                            }
                            builder.build()
                        });
                    let matcher = match result {
                        Ok(matcher) => matcher,
                        Err(error) => {
                            eprintln!("无法编译 {}。{error}", file.display());
                            Gitignore::empty()
                        }
                    };
                    if matcher.is_empty() {
                        inherited
                    } else {
                        let mut rules = (*inherited).clone();
                        rules.matchers.push(Arc::new(matcher));
                        Arc::new(rules)
                    }
                }
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                    eprintln!("无法读取 {}。{error}", file.display());
                    inherited
                }
                _ => inherited,
            }
        };
        self.directories
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .entry(directory.to_owned())
            .or_insert(rules)
            .clone()
    }
}

pub(crate) fn is_link(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

pub(crate) struct SearchIgnores(Vec<Root>);

impl SearchIgnores {
    pub(crate) fn new(paths: &[PathBuf]) -> Self {
        let mut roots: Vec<_> = paths
            .iter()
            .map(|path| {
                // Opening just a subdirectory of a repository still inherits its parent rules.
                let boundary = path
                    .ancestors()
                    .find(|parent| parent.join(".git").exists())
                    .unwrap_or_else(|| {
                        paths
                            .iter()
                            .filter(|candidate| path.starts_with(candidate))
                            .min_by_key(|candidate| candidate.components().count())
                            .map_or(path.as_path(), PathBuf::as_path)
                    });
                Root {
                    path: path.clone(),
                    boundary: boundary.to_owned(),
                    directories: RwLock::default(),
                }
            })
            .collect();
        roots.sort_by_key(|root| std::cmp::Reverse(root.path.components().count()));
        Self(roots)
    }

    pub(crate) fn ignores(&self, path: &Path, directory: bool) -> bool {
        let Some(root) = self.0.iter().find(|root| path.starts_with(&root.path)) else {
            return true;
        };
        // All ancestors must be visited before a negation in a descendant .gitignore can apply.
        if path == root.path {
            return false;
        }
        path.parent()
            .is_some_and(|parent| root.rules(parent).ignores(path, directory))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Request, search::find};
    use serde_json::json;
    use std::collections::BTreeSet;
    use std::fs;
    use std::sync::atomic::AtomicU64;

    fn results(
        roots: &[PathBuf],
        request: &Request,
    ) -> Result<Vec<PathBuf>, Box<dyn std::error::Error>> {
        let value = serde_json::to_value(find(
            roots.to_owned(),
            request,
            &AtomicU64::new(request.id),
        )?)?;
        assert_eq!(value["truncated"], false);
        if request.method == "findFile" {
            return Ok(serde_json::from_value(value["paths"].clone())?);
        }
        assert_eq!(value["skipped"], 0);
        let rows = value["matches"].as_array().ok_or("缺少搜索结果")?;
        Ok(rows
            .iter()
            .map(|hit| serde_json::from_value(hit["path"].clone()))
            .collect::<Result<_, _>>()?)
    }

    #[test]
    fn search_shares_ignore_rules_across_disk_buffers_and_file_names()
    -> Result<(), Box<dyn std::error::Error>> {
        let temp = tempfile::tempdir()?;
        let repo = temp.path().join("repo");
        let outer = repo.join("workspace");
        let nested = outer.join("nested");
        let independent = nested.join("independent");
        let standalone = temp.path().join("standalone");
        let standalone_child = standalone.join("another");
        for dir in [
            repo.join(".git"),
            independent.join(".git"),
            nested.join("deeper"),
            outer.join("closed"),
            outer.join("plain"),
            outer.join("target"),
            outer.join("dist"),
            outer.join("dist-shell"),
            outer.join("node_modules"),
            standalone_child.clone(),
        ] {
            fs::create_dir_all(dir)?;
        }
        fs::write(temp.path().join(".gitignore"), "*.outside\n")?;
        fs::write(repo.join(".gitignore"), "/workspace/*.parent\n*.repo\n")?;
        fs::write(
            outer.join(".gitignore"),
            "*.tmp\n!keep.tmp\nclosed/\nplain/*\n!plain/keep.rs\n*.LOG\n",
        )?;
        fs::write(outer.join("closed/.gitignore"), "!recover.rs\n")?;
        fs::write(
            nested.join(".gitignore"),
            "!nested.tmp\n!dirty.tmp\n!closed/recover.rs\n",
        )?;
        fs::write(standalone.join(".gitignore"), "*.local\n")?;
        let visible = [
            outer.join("ordinary.rs"),
            outer.join("keep.tmp"),
            outer.join("plain/keep.rs"),
            nested.join("deeper/nested.tmp"),
            independent.join("own.repo"),
            standalone.join("keep.outside"),
            standalone_child.join("visible.rs"),
        ];
        let suppressed = [
            outer.join("skip.parent"),
            outer.join("discard.tmp"),
            nested.join("discard.repo"),
            outer.join("plain/lost.rs"),
            outer.join("closed/recover.rs"),
            outer.join("target/cache.rs"),
            outer.join("dist/bundle.rs"),
            outer.join("dist-shell/main.rs"),
            outer.join("node_modules/dependency.rs"),
            standalone.join("ignore.local"),
            standalone_child.join("also.local"),
        ];
        fs::create_dir_all(outer.join("src/NODE_MODULES"))?;
        let case_variant = outer.join("src/NODE_MODULES/case.rs");
        fs::write(&case_variant, "needle")?;
        let lower_log = outer.join("mixed.log");
        let metadata_file = independent.join(".git/internal.rs");
        for file in visible
            .iter()
            .chain(&suppressed)
            .chain([&metadata_file, &lower_log])
        {
            fs::write(file, "needle")?;
        }
        let dirty = nested.join("deeper/dirty.tmp");
        let removed = nested.join("removed.rs");
        let hidden_dirty = nested.join("deeper/hidden.tmp");
        let hidden_removed = nested.join("removed.repo");
        fs::write(&dirty, "stale")?;
        fs::write(&hidden_dirty, "stale")?;
        let roots = vec![
            outer.clone(),
            nested.clone(),
            independent,
            standalone,
            standalone_child,
        ];
        let mut request: Request = serde_json::from_value(json!({
            "id": 67, "method": "findContent", "text": "needle", "details": true,
            "respectIgnoreFiles": true
        }))?;
        for path in [
            &dirty,
            &removed,
            &hidden_dirty,
            &hidden_removed,
            &metadata_file,
        ] {
            request.documents.insert(path.clone(), "needle".into());
        }
        for enabled in [true, false] {
            assert_eq!(request.respect_ignore_files, enabled);
            let mut expected: BTreeSet<_> = visible.iter().cloned().collect();
            expected.insert(dirty.clone());
            expected.insert(removed.clone());
            if !enabled {
                expected.extend(suppressed.iter().cloned());
                expected.extend([hidden_dirty.clone(), hidden_removed.clone()]);
            }
            if !enabled || !cfg!(any(windows, target_os = "macos")) {
                expected.insert(lower_log.clone());
                expected.insert(case_variant.clone());
            }
            let matches = results(&roots, &request)?;
            assert_eq!(
                matches.len(),
                expected.len(),
                "nested roots must not duplicate matches"
            );
            assert_eq!(matches.into_iter().collect::<BTreeSet<_>>(), expected);
            request.method = "findFile".into();
            request.text = ".".into();
            let names: BTreeSet<_> = results(&roots, &request)?
                .into_iter()
                .filter(|path| path.file_name().is_some_and(|name| name != ".gitignore"))
                .collect();
            expected.remove(&removed);
            expected.remove(&hidden_removed);
            assert_eq!(names, expected);
            request.respect_ignore_files = false;
            request.method = "findContent".into();
            request.text = "needle".into();
        }
        request.include = "target, dist".into();
        request.exclude = "dist".into();
        assert_eq!(results(&roots, &request)?, [outer.join("target/cache.rs")]);
        Ok(())
    }

    #[test]
    fn explicitly_opened_root_is_searchable_even_when_its_parent_ignores_it()
    -> Result<(), Box<dyn std::error::Error>> {
        let temp = tempfile::tempdir()?;
        let repo = temp.path();
        let root = repo.join("sample-board/IAR");
        fs::create_dir_all(repo.join(".git"))?;
        fs::create_dir_all(&root)?;
        fs::write(repo.join(".gitignore"), "sample*/\n*.generated\n")?;
        fs::write(root.join(".gitignore"), "*.local\n")?;
        let source = root.join("needle.c");
        let parent_ignored = root.join("needle.generated");
        let locally_ignored = root.join("needle.local");
        for file in [&source, &parent_ignored, &locally_ignored] {
            fs::write(file, "needle")?;
        }
        let roots = [root];
        for method in ["findContent", "findFile"] {
            let mut request: Request = serde_json::from_value(json!({
                "id": 4, "method": method, "text": "needle", "details": true
            }))?;
            assert!(!request.respect_ignore_files);
            let matches = results(&roots, &request)?
                .into_iter()
                .collect::<BTreeSet<_>>();
            assert_eq!(
                matches,
                BTreeSet::from([
                    source.clone(),
                    parent_ignored.clone(),
                    locally_ignored.clone()
                ])
            );

            request.respect_ignore_files = true;
            assert_eq!(results(&roots, &request)?, [source.clone()]);
        }
        Ok(())
    }

    #[test]
    fn ignored_files_are_excluded_before_opening_and_counting()
    -> Result<(), Box<dyn std::error::Error>> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        fs::write(root.join(".gitignore"), "silenced/\n")?;
        fs::create_dir(root.join("silenced"))?;
        fs::write(root.join("silenced/dense.rs"), "needle ".repeat(10_001))?;
        fs::write(root.join("silenced/bad.rs"), [0, 0xff])?;
        for sequence in 0..105 {
            fs::write(root.join(format!("silenced/needle{sequence}.rs")), "")?;
        }
        let visible = root.join("needle.rs");
        fs::write(&visible, "needle")?;
        let mut request: Request = serde_json::from_value(
            json!({"id":4,"method":"findContent","text":"needle","details":true,"respectIgnoreFiles":true}),
        )?;
        request
            .documents
            .insert(root.join("silenced/missing.rs"), "needle ".repeat(10_001));
        let roots = vec![root.to_owned()];
        for mode in ["findContent", "findFile"] {
            request.method = mode.into();
            assert_eq!(results(&roots, &request)?, [visible.clone()]);
        }
        Ok(())
    }
}
