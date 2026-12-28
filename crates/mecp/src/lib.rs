//! MECP (Mesh Emergency Communication Protocol) messages: `MECP/<severity>/<codes> [freetext]`.
//!
//! Section numbers refer to `SPEC.md` of the MECP release copied in `spec/`.

mod codebook;
mod decode;
mod encode;

pub use codebook::{CODEBOOK, Category, Codebook, Severity};
pub use decode::decode;
pub use encode::{EncodeError, MAX_MESSAGE_BYTES, canonicalize};

/// A decoded message, or the fields of one to encode.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Message {
    /// 0 (Mayday) to 3 (Routine).
    pub severity: u8,
    pub codes: Vec<String>,
    pub conventions: Conventions,
    /// The free text that is left after the conventions are taken out.
    pub freetext: String,
}

/// The values that §6.1 reads from the free text.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Conventions {
    /// The app that defines the message's private-use `U` codes.
    pub app_designator: Option<String>,
    pub gps: Option<Gps>,
    /// `HH:MM` in the sender's local time.
    pub timestamp: Option<String>,
    pub language: Option<String>,
    pub callsign: Option<String>,
    pub reference: Option<String>,
    pub pax: Option<u64>,
    /// Minutes. Only messages with the code `R03` have a duration.
    pub duration: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Gps {
    pub lat: f64,
    pub lon: f64,
}

/// The whitespace of §6.6, which separates tokens. U+FEFF and U+000B are not in it.
fn is_space(c: char) -> bool {
    matches!(
        c,
        '\t' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}' | '\u{202F}' | '\u{205F}' | '\u{3000}'
    )
}

/// §6.6 rule 3: one space for each run of whitespace, and none at the ends.
fn collapse_spaces(text: &str) -> String {
    text.split(is_space)
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// §6.1 reference identity.
fn normalize_reference(tag: &str) -> String {
    let mut id = String::with_capacity(tag.len());
    for c in tag.chars() {
        let c = if c == '_' {
            '-'
        } else {
            c.to_ascii_lowercase()
        };
        if c != '-' || !id.ends_with('-') {
            id.push(c);
        }
    }
    id
}
