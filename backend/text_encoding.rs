use crate::{EDITABLE_FILE_LIMIT, Result};
use encoding_rs::{BIG5, Encoding, GB18030, GBK, SHIFT_JIS, UTF_16BE, UTF_16LE, WINDOWS_1252};
use std::borrow::Cow;

pub struct Decoded<'a> {
    pub text: Cow<'a, str>,
    pub encoding: &'static str,
    pub crlf: bool,
    pub mixed: bool,
}

fn legacy(name: &str) -> Result<(&'static str, &'static Encoding)> {
    match name {
        "GBK" => Ok(("GBK", GBK)),
        "GB18030" => Ok(("GB18030", GB18030)),
        "Big5" => Ok(("Big5", BIG5)),
        "Shift_JIS" => Ok(("Shift_JIS", SHIFT_JIS)),
        "Windows-1252" => Ok(("Windows-1252", WINDOWS_1252)),
        _ => Err("不支持该文件编码。".into()),
    }
}

pub fn decode<'a>(bytes: &'a [u8], requested: Option<&str>) -> Result<Decoded<'a>> {
    let bom = match bytes {
        [0xef, 0xbb, 0xbf, ..] => Some("UTF-8 BOM"),
        [0xff, 0xfe, ..] => Some("UTF-16 LE"),
        [0xfe, 0xff, ..] => Some("UTF-16 BE"),
        _ => None,
    };
    let invalid = "文件内容与编码不匹配，或包含二进制数据。";
    if bom.is_none() && requested.is_none() && bytes.contains(&0) {
        return Err("该文件包含二进制数据。".into());
    }
    let (encoding, text) = match requested.or(bom) {
        Some("UTF-16 LE" | "UTF-16 BE") => {
            let (name, codec, marker) = if requested.or(bom) == Some("UTF-16 LE") {
                ("UTF-16 LE", UTF_16LE, [0xff, 0xfe])
            } else {
                ("UTF-16 BE", UTF_16BE, [0xfe, 0xff])
            };
            let data = bytes.strip_prefix(&marker).unwrap_or(bytes);
            (
                name,
                codec
                    .decode_without_bom_handling_and_without_replacement(data)
                    .ok_or(invalid)?,
            )
        }
        Some("UTF-8" | "UTF-8 BOM") => {
            let data = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
            (
                bom.unwrap_or("UTF-8"),
                Cow::Borrowed(std::str::from_utf8(data).map_err(|_| invalid)?),
            )
        }
        None if let Ok(text) = std::str::from_utf8(bytes) => ("UTF-8", Cow::Borrowed(text)),
        other => {
            let (name, codec) = legacy(other.unwrap_or("GB18030"))?;
            let text = codec
                .decode_without_bom_handling_and_without_replacement(bytes)
                .ok_or(invalid)?;
            // Some code pages map distinct byte sequences to the same character.
            let (encoded, _, errors) = codec.encode(&text);
            if errors || encoded.as_ref() != bytes {
                return Err("无法无损读取该编码。".into());
            }
            (name, text)
        }
    };
    if text.contains('\0') {
        return Err("该文件包含二进制数据。".into());
    }
    let returns = text.matches("\r\n").count();
    let mixed = text.bytes().filter(|&c| c == b'\r').count() != returns
        || (returns > 0 && text.bytes().filter(|&c| c == b'\n').count() != returns);
    Ok(Decoded {
        text,
        encoding,
        crlf: returns > 0,
        mixed,
    })
}

pub fn encode(
    text: &str,
    name: &str,
    crlf: bool,
    same_encoding_source: Option<&[u8]>,
) -> Result<Vec<u8>> {
    if text.contains('\0') {
        return Err("无法保存二进制数据。".into());
    }
    let expanded;
    let text = if crlf {
        expanded = text.replace('\n', "\r\n");
        expanded.as_str()
    } else {
        text
    };
    let bytes = match name {
        "UTF-8" => text.as_bytes().to_vec(),
        "UTF-8 BOM" => [b"\xef\xbb\xbf".as_slice(), text.as_bytes()].concat(),
        "UTF-16 LE" | "UTF-16 BE" => {
            let order = if name == "UTF-16 LE" {
                u16::to_le_bytes
            } else {
                u16::to_be_bytes
            };
            let with_bom =
                same_encoding_source.is_none_or(|bytes| bytes.starts_with(&order(0xfeff)));
            with_bom
                .then_some(0xfeff)
                .into_iter()
                .chain(text.encode_utf16())
                .flat_map(order)
                .collect()
        }
        _ => {
            let (_, codec) = legacy(name)?;
            let (bytes, _, errors) = codec.encode(text);
            if errors
                || codec
                    .decode_without_bom_handling_and_without_replacement(&bytes)
                    .as_deref()
                    != Some(text)
            {
                return Err(format!("{name} 无法完整保存这些字符，请选择 UTF-8。"));
            }
            bytes.into_owned()
        }
    };
    if bytes.len() as u64 > EDITABLE_FILE_LIMIT {
        return Err("编码后文件超过 32 MiB 编辑上限。".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodings_round_trip() -> Result<()> {
        for name in [
            "UTF-8",
            "UTF-8 BOM",
            "UTF-16 LE",
            "UTF-16 BE",
            "GB18030",
            "GBK",
            "Big5",
            "Shift_JIS",
            "Windows-1252",
        ] {
            let text = if name == "Windows-1252" {
                "Café\n"
            } else {
                "日本中文\n"
            };
            let bytes = encode(text, name, true, None)?;
            let decoded = decode(&bytes, Some(name))?;
            assert_eq!(decoded.text, text.replace('\n', "\r\n"));
            assert!(decoded.crlf && !decoded.mixed);
            assert_eq!(
                encode(&decoded.text, decoded.encoding, false, Some(&bytes))?,
                bytes
            );
            if name.starts_with("UTF-16") {
                let bare = bytes.get(2..).ok_or("missing UTF-16 payload")?;
                let decoded = decode(bare, Some(name))?;
                assert_eq!(encode(&decoded.text, name, false, Some(bare))?, bare);
            }
        }
        assert_eq!(decode(&[0xd6, 0xd0, 0xce, 0xc4], None)?.text, "中文");
        assert!(encode("🌐", "GBK", false, None).is_err());
        assert!(decode(&[0xff, 0xfe, 0], None).is_err());
        assert!(decode(b"a\0b", None).is_err());
        Ok(())
    }
}
