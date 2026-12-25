//! The UI sends only sealed replacements to the worker. Bind each key to its
//! destination as well as its random ID, including during the legacy import.
use super::*;
use rusqlite::{Connection, params};

pub(super) fn seal(dir: &Path, id: &str, scope: &str, key: &str) -> Result<Vec<u8>> {
    ensure!(
        !key.is_empty() && key.bytes().all(|b| b.is_ascii_graphic()),
        "API Key 格式错误"
    );
    platform::seal(dir, format!("{id}/{scope}").as_bytes(), key.as_bytes())
}

pub(super) fn read(dir: &Path, db: &Connection, id: &str, scope: &str) -> Result<String> {
    let sealed: Vec<u8> = db
        .query_row("SELECT sealed FROM credentials WHERE id=?1", [id], |r| {
            r.get(0)
        })
        .context("请重新填写 API Key")?;
    let plain = platform::read(dir, format!("{id}/{scope}").as_bytes(), &sealed)
        .map_err(|_| anyhow::anyhow!("无法解密已保存的 API Key，请重新填写"))?;
    String::from_utf8(plain).map_err(|_| anyhow::anyhow!("密钥数据无效"))
}

pub(super) fn insert(db: &Connection, id: &str, sealed: &[u8]) -> Result<()> {
    db.execute(
        "INSERT INTO credentials(id,sealed) VALUES(?1,?2)",
        params![id, sealed],
    )?;
    Ok(())
}

pub(super) fn remove(db: &Connection, id: &str) -> Result<()> {
    db.execute("DELETE FROM credentials WHERE id=?1", [id])?;
    Ok(())
}

#[cfg(unix)]
mod platform {
    use super::*;
    use ring::{
        aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
        rand::{SecureRandom, SystemRandom},
    };
    use std::{
        io::Write,
        os::unix::fs::{DirBuilderExt, MetadataExt},
    };

    fn random<const N: usize>() -> Result<[u8; N]> {
        let mut buf = [0; N];
        SystemRandom::new()
            .fill(&mut buf)
            .map_err(|_| anyhow::anyhow!("无法生成安全随机数"))?;
        Ok(buf)
    }

    fn key(_dir: &Path, create: bool) -> Result<LessSafeKey> {
        #[cfg(test)]
        let root = _dir.join("private");
        #[cfg(not(test))]
        let root = std::env::home_dir()
            .context("无法定位用户目录")?
            .join(".local/share/com.pubbleup.codexskin");
        let path = root.join("vault-v1.key");
        if create && !path.try_exists()? {
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(&root)?;
            let meta = fs::symlink_metadata(&root)?;
            ensure!(
                meta.is_dir() && meta.mode() & 0o077 == 0,
                "密钥目录需要仅当前用户可访问"
            );
            let mut temp = tempfile::NamedTempFile::new_in(&root)?;
            temp.write_all(&random::<32>()?)?;
            temp.as_file().sync_all()?;
            if let Err(e) = temp.persist_noclobber(&path)
                && e.error.kind() != std::io::ErrorKind::AlreadyExists
            {
                return Err(e.error.into());
            }
        }
        let meta = fs::symlink_metadata(&path)?;
        ensure!(
            meta.is_file() && meta.len() == 32 && meta.mode() & 0o077 == 0,
            "本机密钥文件格式或权限错误"
        );
        let bytes = fs::read(path)?;
        Ok(LessSafeKey::new(
            UnboundKey::new(&AES_256_GCM, &bytes).map_err(|_| anyhow::anyhow!("本机密钥无效"))?,
        ))
    }

    pub(super) fn seal(dir: &Path, aad: &[u8], plain: &[u8]) -> Result<Vec<u8>> {
        let nonce = random::<12>()?;
        let mut data = plain.to_vec();
        key(dir, true)?
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(aad),
                &mut data,
            )
            .map_err(|_| anyhow::anyhow!("密钥加密失败"))?;
        Ok([nonce.as_slice(), &data].concat())
    }
    pub(super) fn read(dir: &Path, aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>> {
        let (nonce, cipher) = sealed.split_at_checked(12).context("密钥数据不完整")?;
        let mut data = cipher.to_vec();
        let plain = key(dir, false)?
            .open_in_place(
                Nonce::assume_unique_for_key(nonce.try_into()?),
                Aad::from(aad),
                &mut data,
            )
            .map_err(|_| anyhow::anyhow!("密钥解密失败"))?;
        Ok(plain.to_vec())
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use windows::Win32::{
        Foundation::{HLOCAL, LocalFree},
        Security::Cryptography::{
            CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
        },
    };
    fn blob(data: &[u8]) -> Result<CRYPT_INTEGER_BLOB> {
        Ok(CRYPT_INTEGER_BLOB {
            cbData: data.len().try_into()?,
            pbData: data.as_ptr().cast_mut(),
        })
    }
    fn protect(aad: &[u8], data: &[u8], encrypt: bool) -> Result<Vec<u8>> {
        let input = blob(data)?;
        let entropy = blob(aad)?;
        let mut out = CRYPT_INTEGER_BLOB::default();
        // DPAPI borrows both input buffers for this call and allocates the result with LocalAlloc.
        unsafe {
            if encrypt {
                CryptProtectData(
                    &input,
                    windows::core::PCWSTR::null(),
                    Some(&entropy),
                    None,
                    None,
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut out,
                )?;
            } else {
                CryptUnprotectData(
                    &input,
                    None,
                    Some(&entropy),
                    None,
                    None,
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut out,
                )?;
            }
            ensure!(!out.pbData.is_null(), "凭据处理失败");
            let result = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
            let _ = LocalFree(HLOCAL(out.pbData.cast()));
            Ok(result)
        }
    }
    pub(super) fn seal(_: &Path, aad: &[u8], data: &[u8]) -> Result<Vec<u8>> {
        protect(aad, data, true)
    }
    pub(super) fn read(_: &Path, aad: &[u8], data: &[u8]) -> Result<Vec<u8>> {
        protect(aad, data, false)
    }
}
