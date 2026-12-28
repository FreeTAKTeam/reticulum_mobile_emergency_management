use std::{collections::BTreeMap, sync::LazyLock};

use serde::Deserialize;

/// The shared codebook (§6.5). Private-use `U` codes are not in it.
#[derive(Debug, Deserialize)]
pub struct Codebook {
    pub severities: BTreeMap<u8, Severity>,
    pub categories: BTreeMap<char, Category>,
    /// Meaning of each code, such as `M01` → `Injury`.
    pub codes: BTreeMap<String, String>,
}

#[derive(Debug, Deserialize)]
pub struct Severity {
    pub label: String,
}

#[derive(Debug, Deserialize)]
pub struct Category {
    pub name: String,
}

pub static CODEBOOK: LazyLock<Codebook> = LazyLock::new(|| {
    // The file is compiled in and every test reads it, so this cannot fail on a user's device.
    serde_json::from_str(include_str!("../spec/languages/en.json")).expect("valid MECP codebook")
});
