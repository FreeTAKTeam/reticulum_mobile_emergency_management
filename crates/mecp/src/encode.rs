use thiserror::Error;

use crate::{Message, collapse_spaces, decode, decode::decode_with_position, normalize_reference};

/// §6.1: a message on the wire has at most this many UTF-8 bytes.
pub const MAX_MESSAGE_BYTES: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum EncodeError {
    #[error("severity must be 0, 1, 2 or 3")]
    Severity,
    #[error("a message needs at least one code, and a code is a capital letter and two digits")]
    Codes,
    #[error("the {0} is not valid")]
    Convention(&'static str),
    #[error("the text must not contain a line break or a byte-order mark")]
    FreetextCharacter,
    #[error("the text must not start with something that reads as a code")]
    FreetextStartsWithCode,
    #[error("the message is {bytes} bytes, and the limit is {MAX_MESSAGE_BYTES}")]
    TooLong { bytes: usize },
}

/// The canonical form (§6.6) of a received message. `None` when it is not an MECP message.
#[must_use]
pub fn canonicalize(input: &str) -> Option<String> {
    let (message, position) = decode_with_position(input)?;
    Some(message.canonical_with(position))
}

impl Message {
    /// The text to send, in canonical form.
    ///
    /// # Errors
    ///
    /// When the fields cannot make a conforming message of at most [`MAX_MESSAGE_BYTES`].
    pub fn encode(&self) -> Result<String, EncodeError> {
        if self.severity > 3 {
            return Err(EncodeError::Severity);
        }
        if self.codes.is_empty() || !self.codes.iter().all(|code| is_code(code)) {
            return Err(EncodeError::Codes);
        }
        let forbidden = [
            '\n', '\r', '\u{C}', '\u{85}', '\u{2028}', '\u{2029}', '\u{FEFF}',
        ];
        if collapse_spaces(&self.freetext).contains(forbidden) {
            return Err(EncodeError::FreetextCharacter);
        }
        let text = self.canonical();
        // Reading the message back applies the decoder's own rules to every value.
        let decoded = decode(&text);
        let read_back = decoded.as_ref().map(Message::tokens).unwrap_or_default();
        if let Some((name, _)) = self
            .tokens()
            .iter()
            .find(|token| !read_back.contains(token))
        {
            return Err(EncodeError::Convention(name));
        }
        if decoded.is_none_or(|decoded| decoded.codes.len() != self.codes.len()) {
            return Err(EncodeError::FreetextStartsWithCode);
        }
        if text.len() > MAX_MESSAGE_BYTES {
            return Err(EncodeError::TooLong { bytes: text.len() });
        }
        Ok(text)
    }

    /// The canonical form (§6.6), unchecked: use [`Message::encode`] for text to send.
    #[must_use]
    pub fn canonical(&self) -> String {
        self.canonical_with(self.position())
    }

    fn canonical_with(&self, position: Option<[String; 2]>) -> String {
        let mut codes = self.codes.clone();
        codes.sort();
        let mut text = format!("MECP/{}/{}", self.severity, codes.join(" "));
        let tokens = self
            .tokens_with(position)
            .into_iter()
            .map(|(_, token)| token);
        for part in tokens.chain([collapse_spaces(&self.freetext)]) {
            if !part.is_empty() {
                text.push(' ');
                text.push_str(&part);
            }
        }
        text
    }

    /// Name and canonical text of each convention, in the order of §6.1 rule 5.
    fn tokens(&self) -> Vec<(&'static str, String)> {
        self.tokens_with(self.position())
    }

    fn position(&self) -> Option<[String; 2]> {
        let gps = self.conventions.gps?;
        Some([gps.lat.to_string(), gps.lon.to_string()])
    }

    fn tokens_with(&self, position: Option<[String; 2]>) -> Vec<(&'static str, String)> {
        let values = &self.conventions;
        [
            ("app designator", values.app_designator.clone()),
            (
                "position",
                position.map(|[lat, lon]| format!("{},{}", coordinate(&lat), coordinate(&lon))),
            ),
            (
                "timestamp",
                values
                    .timestamp
                    .as_ref()
                    .map(|time| format!("@{}", time.replace(':', ""))),
            ),
            (
                "language",
                values
                    .language
                    .as_ref()
                    .map(|tag| format!("@{}", tag.to_ascii_lowercase().replace('_', "-"))),
            ),
            (
                "callsign",
                values
                    .callsign
                    .as_ref()
                    .map(|sign| format!("~{}", sign.to_ascii_uppercase())),
            ),
            (
                "reference",
                values
                    .reference
                    .as_ref()
                    .map(|tag| format!("#{}", normalize_reference(tag))),
            ),
            (
                "person count",
                values.pax.map(|count| format!("{count}pax")),
            ),
            ("duration", values.duration.map(duration)),
        ]
        .into_iter()
        .filter_map(|(name, token)| Some((name, token?)))
        .collect()
    }
}

fn is_code(code: &str) -> bool {
    matches!(code.as_bytes(), [b'A'..=b'Z', b'0'..=b'9', b'0'..=b'9'])
}

fn duration(minutes: u64) -> String {
    match (minutes / 60, minutes % 60) {
        _ if minutes > 0 && minutes % 1440 == 0 => format!("{}d", minutes / 1440),
        (0, rest) => format!("{rest}min"),
        (hours, 0) => format!("{hours}h"),
        (hours, rest) => format!("{hours}h{rest}min"),
    }
}

/// §6.6: at most six decimals and at least one, rounded half away from zero.
fn coordinate(written: &str) -> String {
    let digits = written.trim_start_matches(['+', '-']);
    let (whole, decimals) = digits.split_once('.').unwrap_or((digits, "0"));
    let kept = decimals.get(..6).unwrap_or(decimals);
    let round_up = decimals
        .as_bytes()
        .get(6)
        .is_some_and(|digit| *digit >= b'5');
    let Ok(millionths) = format!("{whole}{kept:0<6}").parse::<u64>() else {
        return written.to_owned(); // Not a number or far out of range, which `encode` refuses.
    };
    let millionths = millionths + u64::from(round_up);
    let sign = if written.starts_with('-') && millionths > 0 {
        "-"
    } else {
        ""
    };
    let decimals = format!("{:06}", millionths % 1_000_000);
    let decimals = match decimals.trim_end_matches('0') {
        "" => "0",
        trimmed => trimmed,
    };
    format!("{sign}{}.{decimals}", millionths / 1_000_000)
}
