use std::{ops::Range, sync::LazyLock};

use regex::{Captures, Regex};
use serde_json::Value;

use crate::{Conventions, Gps, Message, collapse_spaces, is_space, normalize_reference};

/// §6.1 rule 4: the characters that may stand next to a convention.
const BOUNDARY: &str = r#"[\t\n\f\r ,.;:!?'"()\[\]{}\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000\u060C\u061B\u061F\u06D4\u00AB\u00BB\u2013\u2014\u2018-\u201D\u2026\u3001\u3002\u300C-\u300F\u3010\u3011\uFF01\uFF08\uFF09\uFF0C\uFF0E\uFF1A\uFF1B\uFF1F]"#;
const MAX_CALLSIGN_LENGTH: usize = 12;

/// The spec's decode patterns. In a convention, group 1 is the token without its boundaries.
struct Patterns {
    message: Regex,
    app_designator: Regex,
    gps: Regex,
    timestamp: Regex,
    language: Regex,
    callsign: Regex,
    reference: Regex,
    pax: Regex,
    hours_and_minutes: Regex,
    hours: Regex,
    minutes: Regex,
    days: Regex,
    bare_minutes: Regex,
}

static PATTERNS: LazyLock<Patterns> = LazyLock::new(|| {
    // The file is compiled in and every test reads it, so this cannot fail on a user's device.
    let spec: Value = serde_json::from_str(include_str!("../spec/freetext/patterns.json"))
        .expect("valid MECP patterns");
    let source = |path: &str| {
        spec.pointer(path)
            .and_then(Value::as_str)
            .unwrap_or_else(|| panic!("MECP pattern {path}"))
    };
    let convention = |path: &str| {
        let source = source(path);
        Regex::new(&format!("(?:^|{BOUNDARY})({source})(?:{BOUNDARY}|$)"))
            .expect("valid MECP pattern")
    };
    Patterns {
        message: Regex::new(source("/message/decode")).expect("valid MECP pattern"),
        app_designator: convention("/appDesignator/decode"),
        gps: convention("/gps/decode"),
        timestamp: convention("/timestamp/decode"),
        language: convention("/language/decode"),
        callsign: convention("/callsign/decode"),
        reference: convention("/reference/decode"),
        pax: convention("/pax/decode"),
        hours_and_minutes: convention("/duration/decode/0"),
        hours: convention("/duration/decode/1"),
        minutes: convention("/duration/decode/2"),
        days: convention("/duration/decode/3"),
        bare_minutes: convention("/duration/decode/4"),
    }
});

/// Decode one line of text. `None` when it is not an MECP message.
#[must_use]
pub fn decode(input: &str) -> Option<Message> {
    decode_with_position(input).map(|(message, _)| message)
}

/// Also returns the position's digits as written: a float can round them differently (§6.6).
pub(crate) fn decode_with_position(input: &str) -> Option<(Message, Option<[String; 2]>)> {
    let line = input
        .strip_suffix("\r\n")
        .or_else(|| input.strip_suffix(['\n', '\r']))
        .unwrap_or(input)
        .trim_end_matches(is_space);
    let captures = PATTERNS.message.captures(line)?;
    let codes: Vec<String> = captures[2]
        .split(is_space)
        .filter(|code| !code.is_empty())
        .map(str::to_owned)
        .collect();
    let mut freetext = Freetext::new(captures.get(3).map_or("", |text| text.as_str()));
    let (conventions, position) = freetext.conventions(&codes);
    let message = Message {
        severity: captures[1].parse().ok()?,
        codes,
        conventions,
        freetext: freetext.remainder(),
    };
    Some((message, position))
}

struct Freetext<'a> {
    text: &'a str,
    /// The bytes of `text` with a space for each claimed one, as §6.1 rule 6 checks read them.
    unclaimed: Vec<u8>,
    claimed: Vec<Range<usize>>,
}

impl<'a> Freetext<'a> {
    fn new(text: &'a str) -> Self {
        Self {
            text,
            unclaimed: text.as_bytes().to_vec(),
            claimed: Vec::new(),
        }
    }

    /// Every convention, in the decode order of §6.1 rule 5.
    fn conventions(&mut self, codes: &[String]) -> (Conventions, Option<[String; 2]>) {
        let patterns = &*PATTERNS;
        let private_use = codes.iter().any(|code| code.starts_with('U'));
        let mut position = None;
        let conventions = Conventions {
            app_designator: private_use
                .then(|| {
                    self.take(&patterns.app_designator, |_, token| {
                        Some(token[2].to_owned())
                    })
                })
                .flatten(),
            gps: self
                .take(&patterns.gps, |_, token| {
                    let written = [token[2].to_owned(), token[3].to_owned()];
                    let gps = Gps {
                        lat: written[0].parse().ok()?,
                        lon: written[1].parse().ok()?,
                    };
                    (gps.lat.abs() <= 90.0 && gps.lon.abs() <= 180.0).then_some((gps, written))
                })
                .map(|(gps, written)| {
                    position = Some(written);
                    gps
                }),
            timestamp: self.take(&patterns.timestamp, |_, token| {
                Some(format!("{:0>2}:{}", &token[2], &token[3]))
            }),
            language: self.take(&patterns.language, |_, token| {
                Some(token[2].to_ascii_lowercase().replace('_', "-"))
            }),
            callsign: self.take(&patterns.callsign, |_, token| {
                (token[2].len() <= MAX_CALLSIGN_LENGTH).then(|| token[2].to_ascii_uppercase())
            }),
            reference: self.take(&patterns.reference, |_, token| {
                let id = normalize_reference(&token[2]);
                (!id.starts_with('-') && !id.ends_with('-')).then_some(id)
            }),
            pax: self.take(&patterns.pax, |unclaimed, token| {
                // The checks also cover leading zeros, which are in the token but not in the value.
                let number = token.get(1)?.start()..token.get(2)?.end();
                (!is_fraction(unclaimed, number.start) && !is_clock_minutes(unclaimed, number))
                    .then(|| parse_number(&token[2]))
            }),
            duration: codes
                .iter()
                .any(|code| code == "R03")
                .then(|| self.take_duration())
                .flatten(),
        };
        (conventions, position)
    }

    fn take_duration(&mut self) -> Option<u64> {
        let patterns = &*PATTERNS;
        let units = [
            (&patterns.hours_and_minutes, 60),
            (&patterns.hours, 60),
            (&patterns.minutes, 1),
            (&patterns.days, 1440),
        ];
        let first = units
            .into_iter()
            .filter_map(|(pattern, unit)| {
                self.find(pattern, |unclaimed, token| {
                    let number = token.get(2)?.range();
                    let extra = token
                        .get(3)
                        .map_or(0, |minutes| parse_number(minutes.as_str()));
                    let total = parse_number(&token[2])
                        .saturating_mul(unit)
                        .saturating_add(extra);
                    (total > 0
                        && !is_fraction(unclaimed, number.start)
                        && !is_clock_minutes(unclaimed, number))
                    .then_some(total)
                })
            })
            // On a tie this keeps the first one, as the spec asks.
            .min_by_key(|(range, _)| range.start);
        let (range, minutes) = first.or_else(|| {
            self.find(&patterns.bare_minutes, |unclaimed, token| {
                let minutes = parse_number(&token[2]);
                let decimal_or_clock = match &unclaimed[token.get(2)?.end()..] {
                    [b'.' | b',', b'0'..=b'9', ..] | [b':', b'0'..=b'5', b'0'..=b'9', ..] => true,
                    _ => token.get(3).is_some(),
                };
                (minutes > 0 && !decimal_or_clock).then_some(minutes)
            })
        })?;
        self.claim(range);
        Some(minutes)
    }

    /// Claim the first match that `read` accepts (§6.1 rules 5 and 6).
    fn take<T>(
        &mut self,
        pattern: &Regex,
        read: impl Fn(&[u8], &Captures) -> Option<T>,
    ) -> Option<T> {
        let (range, value) = self.find(pattern, read)?;
        self.claim(range);
        Some(value)
    }

    fn find<T>(
        &self,
        pattern: &Regex,
        read: impl Fn(&[u8], &Captures) -> Option<T>,
    ) -> Option<(Range<usize>, T)> {
        let mut from = 0;
        while let Some(captures) = pattern.captures_at(self.text, from) {
            let token = captures.get(1)?.range();
            // The boundary after this token may also be the one before the next.
            from = token.end;
            let overlaps = self
                .claimed
                .iter()
                .any(|claim| claim.start < token.end && token.start < claim.end);
            if overlaps {
                continue;
            }
            if let Some(value) = read(&self.unclaimed, &captures) {
                return Some((token, value));
            }
        }
        None
    }

    fn claim(&mut self, range: Range<usize>) {
        self.unclaimed[range.clone()].fill(b' ');
        self.claimed.push(range);
    }

    /// §6.6 rule 3: the text without the claimed tokens.
    fn remainder(mut self) -> String {
        self.claimed.sort_by_key(|range| range.start);
        let mut remainder = String::with_capacity(self.text.len());
        let mut position = 0;
        for range in &self.claimed {
            remainder.push_str(&self.text[position..range.start]);
            position = range.end;
        }
        remainder.push_str(&self.text[position..]);
        collapse_spaces(&remainder)
    }
}

// shortcut: a number above u64::MAX is read as u64::MAX, change the type if one ever matters.
fn parse_number(digits: &str) -> u64 {
    digits.parse().unwrap_or(u64::MAX)
}

/// The number is the fraction of a decimal, such as the 5 of `1.5`.
fn is_fraction(text: &[u8], start: usize) -> bool {
    matches!(&text[..start], [.., b'0'..=b'9', b'.' | b','])
}

/// The number is the minutes of a clock, such as the 30 of `14:30`.
fn is_clock_minutes(text: &[u8], number: Range<usize>) -> bool {
    let [before @ .., b':'] = &text[..number.start] else {
        return false;
    };
    let digits = before
        .iter()
        .rev()
        .take_while(|byte| byte.is_ascii_digit())
        .count();
    let hour = &before[before.len() - digits..];
    matches!(hour, [_] | [b'0' | b'1', _] | [b'2', b'0'..=b'3'])
        && matches!(&text[number], [b'0'..=b'5', _])
}
