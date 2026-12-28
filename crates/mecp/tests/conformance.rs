//! Runs every case of the official MECP suite. There is no list of known failures.

use mecp::{CODEBOOK, Conventions, Gps, MAX_MESSAGE_BYTES, Message, canonicalize, decode};
use serde_json::{Map, Value, json};

fn read(json: &str) -> Value {
    serde_json::from_str(json).expect("valid JSON")
}

fn cases() -> Vec<Value> {
    let Value::Array(cases) = read(include_str!("../spec/freetext/tests.json")) else {
        panic!("tests.json is a list");
    };
    assert_eq!(cases.len(), 167);
    cases
}

/// The decode in the suite's shape: `expect` without its null values, and `message`.
fn decoded(message: &Message) -> Value {
    let values = &message.conventions;
    let conventions: Map<String, Value> = [
        (
            "appDesignator",
            values.app_designator.clone().map(Value::from),
        ),
        (
            "gps",
            values
                .gps
                .map(|gps| json!({ "lat": gps.lat, "lon": gps.lon })),
        ),
        ("timestamp", values.timestamp.clone().map(Value::from)),
        ("language", values.language.clone().map(Value::from)),
        ("callsign", values.callsign.clone().map(Value::from)),
        ("reference", values.reference.clone().map(Value::from)),
        ("pax", values.pax.map(Value::from)),
        ("duration", values.duration.map(Value::from)),
    ]
    .into_iter()
    .filter_map(|(name, value)| Some((name.to_owned(), value?)))
    .collect();
    json!({
        "expect": conventions,
        "message": { "severity": message.severity, "codes": message.codes, "freetext": message.freetext },
    })
}

/// The same shape, with every number as a float so that `8` equals `8.0`.
fn comparable(value: &Value) -> Value {
    match value {
        Value::Number(number) => json!(number.as_f64()),
        Value::Array(items) => items.iter().map(comparable).collect(),
        Value::Object(fields) => fields
            .iter()
            .filter(|(_, value)| !value.is_null())
            .map(|(name, value)| (name.clone(), comparable(value)))
            .collect(),
        other => other.clone(),
    }
}

fn message_of(case: &Value) -> Message {
    let (expect, message) = (&case["expect"], &case["message"]);
    let text = |value: &Value| value.as_str().map(str::to_owned);
    Message {
        severity: message["severity"]
            .as_u64()
            .and_then(|level| level.try_into().ok())
            .expect("severity"),
        codes: message["codes"]
            .as_array()
            .expect("codes")
            .iter()
            .filter_map(text)
            .collect(),
        conventions: Conventions {
            app_designator: text(&expect["appDesignator"]),
            gps: expect["gps"]["lat"]
                .as_f64()
                .zip(expect["gps"]["lon"].as_f64())
                .map(|(lat, lon)| Gps { lat, lon }),
            timestamp: text(&expect["timestamp"]),
            language: text(&expect["language"]),
            callsign: text(&expect["callsign"]),
            reference: text(&expect["reference"]),
            pax: expect["pax"].as_u64(),
            duration: expect["duration"].as_u64(),
        },
        freetext: text(&message["freetext"]).expect("freetext"),
    }
}

#[test]
fn this_code_reads_the_release_in_spec() {
    let manifest = read(include_str!("../spec/freetext/manifest.json"));
    assert_eq!(manifest["protocolVersion"], "1.6.1");
    assert_eq!(manifest["schemaVersion"], 3);
    // The decoder's order and validation are code, so a change to them here needs a code change.
    let patterns = read(include_str!("../spec/freetext/patterns.json"));
    assert_eq!(
        patterns["decodeOrder"],
        json!([
            "appDesignator",
            "gps",
            "timestamp",
            "language",
            "callsign",
            "reference",
            "pax",
            "duration"
        ])
    );
    assert_eq!(
        patterns["gps"]["limits"],
        json!({ "lat": { "min": -90, "max": 90 }, "lon": { "min": -180, "max": 180 } })
    );
    assert_eq!(patterns["callsign"]["limits"], json!({ "maxLength": 12 }));
    assert_eq!(
        patterns["duration"]["decodeKinds"],
        json!(["hm", "h", "min", "d", "bare"])
    );
}

#[test]
fn decodes_every_official_case() {
    for case in cases() {
        let actual = decode(case["input"].as_str().expect("input"));
        let expected = (!case["expect"].is_null())
            .then(|| json!({ "expect": case["expect"], "message": case["message"] }));
        assert_eq!(
            actual.map(|message| comparable(&decoded(&message))),
            expected.map(|expected| comparable(&expected)),
            "{}: {}",
            case["title"],
            case["input"]
        );
    }
}

#[test]
fn encodes_every_official_case() {
    for case in cases() {
        let (title, input) = (&case["title"], case["input"].as_str().expect("input"));
        let canonical = case["canonical"].as_str();
        assert_eq!(canonicalize(input).as_deref(), canonical, "{title}");
        let Some(canonical) = canonical else { continue };
        assert_eq!(
            canonicalize(canonical).as_deref(),
            Some(canonical),
            "stable: {title}"
        );

        // The suite's own runner rounds this position from the digits in `input`, because the
        // number in `expect` cannot hold them. The assertion above covers it.
        if title == "GPS: round from the capture digit string, not the IEEE double" {
            continue;
        }
        let message = message_of(&case);
        assert_eq!(message.canonical(), canonical, "from fields: {title}");
        // `encode` adds the byte limit, and refuses the U+FEFF that a decoder must accept.
        if canonical.len() <= MAX_MESSAGE_BYTES && !canonical.contains('\u{FEFF}') {
            assert_eq!(message.encode().as_deref(), Ok(canonical), "{title}");
        } else {
            assert!(message.encode().is_err(), "{title}");
        }
    }
}

#[test]
fn codebook_has_the_126_shared_codes() {
    assert_eq!(CODEBOOK.codes.len(), 126);
    assert_eq!(CODEBOOK.codes["C11"], "Send ambulance");
    assert_eq!(CODEBOOK.severities.len(), 4);
    assert!(CODEBOOK.codes.keys().all(|code| {
        CODEBOOK
            .categories
            .contains_key(&code.chars().next().unwrap())
    }));
}
