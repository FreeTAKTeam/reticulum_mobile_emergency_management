//! MECP event text for the app. The shared `mecp` crate decodes and encodes it.

use mecp::CODEBOOK;
use serde::{Deserialize, Serialize};

/// REM's own code, which is not in the MECP codebook.
const HOUSEHOLD_STATUS: (&str, &str) = ("B04", "Household / community status");

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DecodedEvent {
    severity: u8,
    /// Category letter of the first code that has a known category.
    category: Option<char>,
    codes: Vec<DecodedCode>,
    app_designator: Option<String>,
    position: Option<Position>,
    /// `HH:MM` in the sender's local time.
    timestamp: Option<String>,
    language: Option<String>,
    callsign: Option<String>,
    reference: Option<String>,
    pax: Option<u64>,
    eta_minutes: Option<u64>,
    /// The free text without the values above.
    details: String,
    warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
struct DecodedCode {
    code: String,
    /// `None` when the code is not known.
    label: Option<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
struct Position {
    latitude: f64,
    longitude: f64,
}

/// What the operator chose in the event form.
#[derive(Debug, Deserialize)]
pub(crate) struct EventDraft {
    severity: u8,
    code: String,
    #[serde(default)]
    details: String,
}

pub(crate) fn encode_event(draft: EventDraft) -> Result<String, mecp::EncodeError> {
    mecp::Message {
        severity: draft.severity,
        codes: vec![draft.code],
        freetext: draft.details,
        ..mecp::Message::default()
    }
    .encode()
}

/// `None` when the text is not MECP.
pub(crate) fn decode_event(content: &str) -> Option<DecodedEvent> {
    let text = crate::runtime::expand_event_wire_content(content);
    let mut warnings = Vec::new();
    let message = mecp::decode(&text).or_else(|| {
        warnings.push("Not valid MECP: it has extra spaces or a line break.".to_string());
        mecp::decode(&repair_spacing(&text)?)
    })?;
    let category = message
        .codes
        .iter()
        .filter_map(|code| code.chars().next())
        .find(|letter| CODEBOOK.categories.contains_key(letter));
    // Text without the prefix is only a compact MECP body when it starts with a known category.
    if category.is_none() && !content.trim_start().starts_with("MECP/") {
        return None;
    }

    let details = tidy_details(&message);
    let codes = message
        .codes
        .into_iter()
        .map(|code| DecodedCode {
            label: code_label(&code),
            code,
        })
        .collect::<Vec<_>>();
    warnings.extend(
        codes
            .iter()
            .filter(|code| code.label.is_none())
            .map(|DecodedCode { code, .. }| {
                if code.starts_with('U') {
                    format!("\"{code}\" is a private-use code: only the app that sent it knows its meaning.")
                } else {
                    format!("Unknown MECP event code \"{code}\".")
                }
            }),
    );
    warnings.extend(
        message
            .freetext
            .split_whitespace()
            .filter_map(out_of_range_position_warning),
    );
    let values = message.conventions;
    Some(DecodedEvent {
        severity: message.severity,
        category,
        codes,
        app_designator: values.app_designator,
        position: values.gps.map(|gps| Position {
            latitude: gps.lat,
            longitude: gps.lon,
        }),
        timestamp: values.timestamp,
        language: values.language,
        callsign: values.callsign,
        reference: values.reference,
        pax: values.pax,
        eta_minutes: values.duration,
        details,
        warnings,
    })
}

/// Punctuation that only separated a removed value (`#hut, bring water` or `(4pax)`) says nothing.
fn tidy_details(message: &mecp::Message) -> String {
    let text = message.freetext.as_str();
    if message.conventions == mecp::Conventions::default() {
        return text.to_string();
    }
    if !text.contains(char::is_alphanumeric) {
        return String::new();
    }
    text.trim_matches([' ', ',', ';', ':']).to_string()
}

fn code_label(code: &str) -> Option<&'static str> {
    if code == HOUSEHOLD_STATUS.0 {
        return Some(HOUSEHOLD_STATUS.1);
    }
    CODEBOOK.codes.get(code).map(String::as_str)
}

/// The same text with its line breaks and spaces put right, so that wrong spacing does not hide a
/// Mayday.
fn repair_spacing(text: &str) -> Option<String> {
    let (prefix, rest) = text.split_at_checked("MECP/0/".len())?;
    let words = rest.split_whitespace().collect::<Vec<_>>();
    Some(format!("{prefix}{}", words.join(" ")))
}

/// The decoder leaves such a position in the text; the operator should know that it is wrong.
fn out_of_range_position_warning(token: &str) -> Option<String> {
    let (latitude, longitude) = token.split_once(',')?;
    let latitude = latitude.parse::<f64>().ok()?;
    let longitude = longitude.parse::<f64>().ok()?;
    (latitude.abs() > 90.0 || longitude.abs() > 180.0)
        .then(|| format!("Coordinates outside valid range: \"{token}\"."))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The app's unit and browser tests show these results, so they must be what Rust sends.
    #[test]
    fn decoded_events_match_the_fixture_of_the_app_tests() {
        let fixture: serde_json::Map<String, serde_json::Value> = serde_json::from_str(
            include_str!("../../../packages/node-client/src/fixtures/mecp-events.json"),
        )
        .expect("fixture");
        for (content, expected) in fixture {
            let decoded = serde_json::to_value(decode_event(&content)).expect("json");
            assert_eq!(decoded, expected, "{content:?}: {decoded}");
        }
    }

    #[test]
    fn the_event_form_of_the_app_offers_every_code_with_its_official_label() {
        let form = include_str!("../../../apps/mobile/src/utils/mecpCodes.ts");
        let codes = CODEBOOK
            .codes
            .iter()
            .map(|(code, label)| (code.as_str(), label.as_str()));
        let mut count = 0;
        for (code, label) in codes.chain([HOUSEHOLD_STATUS]) {
            let row = format!("{{ code: \"{code}\", label: \"{label}\" }}");
            assert!(form.contains(&row), "missing: {row}");
            count += 1;
        }
        assert_eq!(
            form.matches("{ code: \"").count(),
            count + CODEBOOK.categories.len()
        );
    }

    #[test]
    fn text_that_is_not_mecp_has_no_decoded_event() {
        for content in [
            "",
            "Bridge closed",
            "Z99 hello",
            "h01 hello",
            "MECP/4/M01",
            "MECP/2/",
            "MECP/2/bridge closed",
            "MÉCP/é",
        ] {
            assert_eq!(decode_event(content), None, "{content:?}");
        }
    }

    #[test]
    fn events_that_rem_writes_itself_decode_without_warnings() {
        for (content, reference) in [
            (
                "MECP/2/B04 #HH_0123456789abcdef REMCS1:eyJhIjowfQ",
                "hh-0123456789abcdef",
            ),
            (
                "MECP/0/B01 #SOS_e6fcf8f0_1792422590074",
                "sos-e6fcf8f0-1792422590074",
            ),
            (
                "MECP/2/P02 #HH_0123456789abcdef north school",
                "hh-0123456789abcdef",
            ),
        ] {
            let decoded = decode_event(content).expect("MECP");
            assert_eq!(decoded.reference.as_deref(), Some(reference));
            assert!(
                decoded.warnings.is_empty(),
                "{content}: {:?}",
                decoded.warnings
            );
        }
    }

    #[test]
    fn a_draft_becomes_the_text_to_send() {
        let encode = |severity, code: &str, details: &str| {
            encode_event(EventDraft {
                severity,
                code: code.to_string(),
                details: details.to_string(),
            })
        };
        assert_eq!(encode(2, "P01", "  ").as_deref(), Ok("MECP/2/P01"));
        assert_eq!(
            encode(2, "P01", " north  gate ").as_deref(),
            Ok("MECP/2/P01 north gate")
        );
        assert!(encode(4, "P01", "").is_err());
        assert!(encode(2, "P01", "M01 help").is_err());
        assert!(encode(2, "P01", &"a".repeat(200)).is_err());
    }
}
