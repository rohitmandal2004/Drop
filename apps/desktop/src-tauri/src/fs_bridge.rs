use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

pub const MAX_IPC_CHUNK_BYTES: usize = 1024 * 1024; // 1 MiB ceiling per IPC call

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScopedFileHandle {
    pub handle_id: String,
    pub name: String,
    pub size_bytes: u64,
}

#[derive(Default)]
pub struct ScopedFileRegistry {
    read_handles: Mutex<HashMap<String, PathBuf>>,
    write_handles: Mutex<HashMap<String, (PathBuf, PathBuf)>>, // (temp_path, final_path)
}

/// Sanitizes an untrusted filename so received files can never escape the approved directory.
pub fn sanitize_leaf_filename(raw: &str) -> String {
    let candidate = raw
        .split(['/', '\\'])
        .next_back()
        .unwrap_or("untitled")
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        .collect::<String>();

    let trimmed = candidate.trim_start_matches('.').trim();
    if trimmed.is_empty() {
        return "untitled".to_string();
    }
    trimmed.chars().take(255).collect()
}

pub fn ensure_safe_child_path(base_dir: &Path, filename: &str) -> Result<PathBuf, String> {
    let safe_name = sanitize_leaf_filename(filename);
    let candidate = base_dir.join(&safe_name);
    for comp in candidate.strip_prefix(base_dir).map_err(|e| e.to_string())?.components() {
        if !matches!(comp, Component::Normal(_)) {
            return Err("Invalid path traversal component".to_string());
        }
    }
    Ok(candidate)
}

impl ScopedFileRegistry {
    pub fn register_read_path(&self, path: PathBuf) -> Result<ScopedFileHandle, String> {
        let meta = std::fs::metadata(&path).map_err(|e| format!("Failed to stat file: {e}"))?;
        if !meta.is_file() {
            return Err("Selected path is not a regular file".to_string());
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .map(sanitize_leaf_filename)
            .unwrap_or_else(|| "file".to_string());
        let handle_id = Uuid::new_v4().to_string();
        self.read_handles
            .lock()
            .map_err(|_| "Registry lock poisoned")?
            .insert(handle_id.clone(), path);
        Ok(ScopedFileHandle {
            handle_id,
            name,
            size_bytes: meta.len(),
        })
    }

    pub fn read_chunk(&self, handle_id: &str, offset: u64, length: usize) -> Result<Vec<u8>, String> {
        if length > MAX_IPC_CHUNK_BYTES {
            return Err(format!("Chunk length {length} exceeds MAX_IPC_CHUNK_BYTES"));
        }
        let path = self
            .read_handles
            .lock()
            .map_err(|_| "Registry lock poisoned")?
            .get(handle_id)
            .cloned()
            .ok_or_else(|| "Unknown or unauthorized read handle".to_string())?;

        let mut file = File::open(&path).map_err(|e| format!("Open failed: {e}"))?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| format!("Seek failed: {e}"))?;
        let mut buf = vec![0u8; length];
        let n = file.read(&mut buf).map_err(|e| format!("Read failed: {e}"))?;
        buf.truncate(n);
        Ok(buf)
    }

    pub fn register_write_target(
        &self,
        approved_dir: &Path,
        untrusted_filename: &str,
    ) -> Result<String, String> {
        let final_path = ensure_safe_child_path(approved_dir, untrusted_filename)?;
        let temp_path = approved_dir.join(format!(".droplink-{}.part", Uuid::new_v4()));
        File::create(&temp_path).map_err(|e| format!("Failed to create temp file: {e}"))?;

        let handle_id = Uuid::new_v4().to_string();
        self.write_handles
            .lock()
            .map_err(|_| "Registry lock poisoned")?
            .insert(handle_id.clone(), (temp_path, final_path));
        Ok(handle_id)
    }

    pub fn write_chunk(&self, handle_id: &str, offset: u64, bytes: &[u8]) -> Result<(), String> {
        if bytes.len() > MAX_IPC_CHUNK_BYTES {
            return Err("Chunk exceeds MAX_IPC_CHUNK_BYTES".to_string());
        }
        let (temp_path, _) = self
            .write_handles
            .lock()
            .map_err(|_| "Registry lock poisoned")?
            .get(handle_id)
            .cloned()
            .ok_or_else(|| "Unknown or unauthorized write handle".to_string())?;

        let mut file = OpenOptions::new()
            .write(true)
            .open(&temp_path)
            .map_err(|e| format!("Open write target failed: {e}"))?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| format!("Seek failed: {e}"))?;
        file.write_all(bytes)
            .map_err(|e| format!("Write failed: {e}"))?;
        Ok(())
    }

    pub fn finalize_write(&self, handle_id: &str, commit: bool) -> Result<Option<String>, String> {
        let (temp_path, final_path) = self
            .write_handles
            .lock()
            .map_err(|_| "Registry lock poisoned")?
            .remove(handle_id)
            .ok_or_else(|| "Unknown write handle".to_string())?;

        if !commit {
            let _ = std::fs::remove_file(&temp_path);
            return Ok(None);
        }

        let mut file = File::open(&temp_path).map_err(|e| format!("Hash open failed: {e}"))?;
        let mut hasher = Sha256::new();
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = file.read(&mut buf).map_err(|e| format!("Hash read failed: {e}"))?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        let digest = hex::encode(hasher.finalize());
        drop(file);

        std::fs::rename(&temp_path, &final_path)
            .map_err(|e| format!("Finalize rename failed: {e}"))?;
        Ok(Some(digest))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_traversal_names() {
        assert_eq!(sanitize_leaf_filename("../../etc/passwd"), "passwd");
        assert_eq!(sanitize_leaf_filename("..\\..\\evil.exe"), "evil.exe");
    }

    #[test]
    fn streams_read_and_write_via_scoped_handles() {
        let dir = std::env::temp_dir().join(format!("droplink-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("source.bin");
        std::fs::write(&src, b"Hello DropLink Desktop!").unwrap();

        let reg = ScopedFileRegistry::default();
        let handle = reg.register_read_path(src).unwrap();
        let chunk = reg.read_chunk(&handle.handle_id, 6, 8).unwrap();
        assert_eq!(chunk, b"DropLink");

        let wh = reg.register_write_target(&dir, "../../out.bin").unwrap();
        reg.write_chunk(&wh, 0, b"Hello DropLink").unwrap();
        let digest = reg.finalize_write(&wh, true).unwrap();
        assert!(digest.is_some());
        assert_eq!(std::fs::read(dir.join("out.bin")).unwrap(), b"Hello DropLink");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
