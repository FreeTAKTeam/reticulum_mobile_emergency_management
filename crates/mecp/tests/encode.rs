//! What the encoder refuses. The official suite only has messages that it accepts.

use mecp::{Conventions, EncodeError, Gps, Message};

fn message(freetext: &str) -> Message {
    Message {
        severity: 2,
        codes: vec!["P01".to_owned()],
        freetext: freetext.to_owned(),
        ..Message::default()
    }
}

fn with(conventions: Conventions) -> Result<String, EncodeError> {
    Message {
        conventions,
        ..message("")
    }
    .encode()
}

#[test]
fn refuses_a_message_over_200_bytes() {
    assert_eq!(
        message(&"x".repeat(189)).encode().map(|text| text.len()),
        Ok(200)
    );
    assert_eq!(
        message(&"x".repeat(190)).encode(),
        Err(EncodeError::TooLong { bytes: 201 })
    );
    // Bytes, not characters: 95 of these are 190 bytes.
    assert_eq!(
        message(&"é".repeat(95)).encode(),
        Err(EncodeError::TooLong { bytes: 201 })
    );
}

#[test]
fn sends_typed_text_as_it_is_with_plain_spaces() {
    assert_eq!(
        message(" 3 pax\tat\u{A0} #Hut ").encode().as_deref(),
        Ok("MECP/2/P01 3 pax at #Hut")
    );
    for text in ["a\nb", "a\u{2028}b", "a\u{C}b", "a\u{FEFF}b"] {
        assert_eq!(
            message(text).encode(),
            Err(EncodeError::FreetextCharacter),
            "{text:?}"
        );
    }
}

#[test]
fn refuses_text_that_would_be_read_as_another_code() {
    assert_eq!(
        message("M01 help").encode(),
        Err(EncodeError::FreetextStartsWithCode)
    );
    assert_eq!(
        message("near M01").encode().as_deref(),
        Ok("MECP/2/P01 near M01")
    );
}

#[test]
fn refuses_severities_and_codes_outside_the_format() {
    assert_eq!(
        Message {
            severity: 4,
            ..message("")
        }
        .encode(),
        Err(EncodeError::Severity)
    );
    for codes in [vec![], vec!["p01".to_owned()], vec!["P01 M01".to_owned()]] {
        assert_eq!(
            Message {
                codes,
                ..message("")
            }
            .encode(),
            Err(EncodeError::Codes)
        );
    }
}

#[test]
fn refuses_values_that_a_decoder_would_not_read() {
    let gps = |lat, lon| Conventions {
        gps: Some(Gps { lat, lon }),
        ..Conventions::default()
    };
    for conventions in [gps(91.0, 0.0), gps(f64::NAN, 0.0), gps(0.0, f64::INFINITY)] {
        assert_eq!(with(conventions), Err(EncodeError::Convention("position")));
    }
    let callsign = |sign: &str| Conventions {
        callsign: Some(sign.to_owned()),
        ..Conventions::default()
    };
    assert_eq!(
        with(callsign("ok1abc")).as_deref(),
        Ok("MECP/2/P01 ~OK1ABC")
    );
    for sign in ["", "ABCDEFGHIJKLM", "W1AW-9", "A 4pax"] {
        assert_eq!(
            with(callsign(sign)),
            Err(EncodeError::Convention("callsign")),
            "{sign:?}"
        );
    }
    assert_eq!(
        with(Conventions {
            timestamp: Some("24:00".to_owned()),
            ..Conventions::default()
        }),
        Err(EncodeError::Convention("timestamp"))
    );
    assert_eq!(
        with(Conventions {
            pax: Some(0),
            ..Conventions::default()
        }),
        Err(EncodeError::Convention("person count"))
    );
    // A duration needs the code R03.
    assert_eq!(
        with(Conventions {
            duration: Some(45),
            ..Conventions::default()
        }),
        Err(EncodeError::Convention("duration"))
    );
}
