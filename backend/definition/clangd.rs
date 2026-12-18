use super::{Client, Diagnostic, DocumentDiagnostics, REFERENCE_LIMIT, log_path_key, uri};
use crate::{Result, absolute, read_bytes};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

#[derive(Clone, Default, PartialEq, Eq, Deserialize, Serialize)]
pub struct CompilationOptions {
    database: Option<PathBuf>,
    #[serde(skip_serializing)]
    clangd: Option<PathBuf>,
    #[serde(default)]
    generation: u64,
}

#[derive(Default)]
pub(super) struct CompilationLog {
    databases: BTreeSet<String>,
    commands: HashMap<String, CompilationCommand>,
    pub(super) index_progress: Option<Value>,
}

#[derive(Debug, PartialEq, Eq)]
enum CompilationCommand {
    Database,
    Inferred(String),
    Fallback,
}

#[derive(Serialize)]
struct MissingHeader {
    line: u64,
    message: String,
}

impl Diagnostic {
    fn missing_header(&self) -> Option<MissingHeader> {
        matches!(
            self.code.as_deref(),
            Some("pp_file_not_found" | "err_pp_file_not_found" | "file_not_found")
        )
        .then(|| MissingHeader {
            line: self.line,
            message: self.message.clone(),
        })
    }
}

impl CompilationLog {
    pub(super) fn record(&mut self, line: &str) -> bool {
        let Some(message) = line.split_once("] ").map(|(_, message)| message) else {
            return false;
        };
        if let Some(path) = message.strip_prefix("Loaded compilation database from ") {
            return self.databases.insert(path.trim().to_owned());
        }
        if let Some((path, command)) = message
            .strip_prefix("ASTWorker building file ")
            .and_then(|line| line.split_once(" with command"))
            .and_then(|(prefix, command)| {
                prefix
                    .rsplit_once(" version ")
                    .map(|(path, _)| (path, command.trim()))
            })
        {
            let command = if command.starts_with("clangd fallback") {
                CompilationCommand::Fallback
            } else if let Some(source) = command.strip_prefix("inferred from ") {
                CompilationCommand::Inferred(source.trim_end_matches(':').trim_end().to_owned())
            } else {
                CompilationCommand::Database
            };
            self.commands.insert(log_path_key(path), command);
            return true;
        }
        if let Some(path) = message.strip_prefix("Failed to find compilation database for ") {
            self.commands
                .insert(log_path_key(path.trim()), CompilationCommand::Fallback);
            return true;
        }
        false
    }
}

pub(super) fn should_log_clangd_error(
    line: &str,
    unresolved_includes: &mut BTreeSet<String>,
) -> bool {
    let Some((_, message)) = line
        .strip_prefix("E[")
        .and_then(|line| line.split_once("] "))
    else {
        return false;
    };
    let message = message.trim_end();
    if !message
        .starts_with("IncludeCleaner: Failed to get an entry for resolved path '' from include ")
    {
        return true;
    }
    // AUTOSAR headers can be included many times per translation unit.
    if unresolved_includes.contains(message) {
        return false;
    }
    if unresolved_includes.len() < 128 {
        unresolved_includes.insert(message.to_owned());
    }
    true
}

pub(super) fn command(compilation: &CompilationOptions) -> Result<Command> {
    let executable = compilation
        .clangd
        .clone()
        .or_else(|| std::env::var_os("CHERT_CLANGD").map(PathBuf::from))
        .unwrap_or_else(|| "clangd".into());
    let mut command = Command::new(executable);
    command
        .args(["--background-index", "--log=info"])
        .arg(format!("--limit-references={}", REFERENCE_LIMIT + 1));
    if let Some(file) = &compilation.database {
        if !file.is_absolute()
            || file
                .file_name()
                .is_none_or(|name| name != "compile_commands.json")
            || !file.is_file()
        {
            return Err("找不到所选的 compile_commands.json，请重新选择或使用自动查找。".into());
        }
        let directory = file.parent().ok_or("无法确定编译数据库目录。")?;
        command.arg(format!("--compile-commands-dir={}", directory.display()));
    } else if let Some(database) = std::env::var_os("CHERT_CLANGD_COMPILE_COMMANDS") {
        let database = PathBuf::from(database);
        if database.is_absolute() && database.is_dir() {
            command.arg(format!("--compile-commands-dir={}", database.display()));
        }
    }

    Ok(command)
}

pub(super) fn language(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "c" => Some("c"),
        "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh" => Some("cpp"),
        _ => None,
    }
}

impl Client {
    pub(super) fn warm_index(&mut self, path: PathBuf) -> Result<()> {
        // An empty overlay hides this translation unit’s own symbols from the dynamic index.
        let bytes = read_bytes(&path)?;
        let text = String::from_utf8_lossy(&bytes).into_owned();
        self.update_document(path.clone(), text, None)?;
        // This request lets clangd load the selected database and queues the background work.
        self.connection.call(
            "textDocument/documentSymbol",
            json!({"textDocument":{"uri":uri(&path)?}}),
        )?;
        self.close(&path)
    }

    pub(super) fn index_status(&mut self) -> Result<Value> {
        self.connection.check()?;
        let log = self.events.0.lock().map_err(|error| error.to_string())?;
        let log = &log.compilation;
        let status = match log
            .index_progress
            .as_ref()
            .and_then(|progress| progress.get("kind"))
            .and_then(Value::as_str)
        {
            Some("end") => "complete",
            Some("begin" | "report") => "indexing",
            _ if !log.databases.is_empty() => "started",
            _ => "waiting",
        };
        Ok(json!({
            "status": status,
            "percentage": log.index_progress.as_ref().and_then(|progress| progress.get("percentage")),
            "files": log.databases,
        }))
    }

    pub(super) fn compilation_status(&self, path: &Path) -> Value {
        let key = log_path_key(&path.to_string_lossy());
        let version = self.documents.get(path).map(|document| document.version);
        let current_diagnostics = |diagnostics: &DocumentDiagnostics| {
            Some(diagnostics.version) == version && diagnostics.items.is_some()
        };
        let (log, signal) = self.events.as_ref();
        let Ok(log) = log.lock() else {
            return json!({"files":[],"status":"unknown"});
        };
        // Compilation logs and diagnostics may arrive on either stream after the AST response.
        let Ok((log, _)) = signal.wait_timeout_while(log, Duration::from_millis(180), |log| {
            !log.compilation.commands.contains_key(&key)
                || !log.diagnostics.get(&key).is_some_and(current_diagnostics)
        }) else {
            return json!({"files":[],"status":"unknown"});
        };
        let missing = log
            .diagnostics
            .get(&key)
            .filter(|diagnostics| current_diagnostics(diagnostics))
            .and_then(|diagnostics| diagnostics.items.as_ref())
            .into_iter()
            .flatten()
            .filter_map(Diagnostic::missing_header)
            .collect::<Vec<_>>();
        let command = log.compilation.commands.get(&key);
        let inferred_from = match command {
            Some(CompilationCommand::Inferred(source)) => Some(source),
            _ => None,
        };
        match command {
            Some(CompilationCommand::Fallback) => {
                json!({"files":[],"status":"fallback","missingHeaders":missing})
            }
            Some(_) if !log.compilation.databases.is_empty() => json!({
                "files": log.compilation.databases, "status": "loaded",
                "missingHeaders": missing, "inferredFrom": inferred_from,
            }),
            _ => json!({
                "files": [], "status": "unknown",
                "missingHeaders": missing, "inferredFrom": inferred_from,
            }),
        }
    }

    pub(super) fn prepare_symbols(&mut self) -> Result<()> {
        if !self.symbol_index_checked {
            if self.documents.is_empty() && self.index_status()?["status"] == "waiting" {
                let database = self.compilation.database.clone().or_else(|| {
                    ["compile_commands.json", "build/compile_commands.json"]
                        .iter()
                        .map(|name| self.root.join(name))
                        .find(|path| path.is_file())
                });
                if let Some(database) = database {
                    // With only the project open, clangd first needs a real translation unit to discover the database.
                    let bytes = read_bytes(&database)?;
                    let commands: Vec<Value> = serde_json::from_slice(&bytes)
                        .map_err(|e| format!("无法读取编译数据库。{e}"))?;
                    let base = database.parent().unwrap_or(&self.root);
                    let source = commands
                        .iter()
                        .filter_map(|command| {
                            let directory = base.join(command["directory"].as_str()?);
                            absolute(&directory.join(command["file"].as_str()?)).ok()
                        })
                        .find(|file| file.starts_with(&self.root) && language(file).is_some());
                    if let Some(path) = source {
                        self.warm_index(path)?;
                    }
                }
            }
            self.symbol_index_checked = true;
        }

        Ok(())
    }
    pub(super) fn retry_header_completion(
        &mut self,
        request: &crate::Request,
        reply: &Value,
    ) -> Result<Option<Value>> {
        let items = reply.as_array().or_else(|| reply["items"].as_array());
        if request.header_completion
            && items.is_none_or(|entries| {
                !entries
                    .iter()
                    .any(|item| matches!(item["kind"].as_u64(), Some(17 | 19)))
            })
        {
            // clangd may use the previous preamble immediately after inserting an include.
            self.connection.call(
                "textDocument/documentSymbol",
                json!({"textDocument":{"uri":uri(&request.path)?}}),
            )?;
            return self
                .symbol_request("textDocument/completion", request)
                .map(Some);
        }

        Ok(None)
    }
}
