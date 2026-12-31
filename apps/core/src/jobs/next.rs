//! Pure wall-clock scheduling shared by plugin previews and enqueue operations.
use crate::{Error, Result};
use chrono::{DateTime, NaiveDateTime, TimeZone, Utc};
use chrono_tz::Tz;
use croner::Cron;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    timezone: String,
    after: i64,
    once: Option<String>,
    cron: Option<String>,
}

pub(super) fn calculate(input: Value) -> Result<i64> {
    if input.get("cron").is_some() == input.get("once").is_some() {
        return Err(Error::invalid("Supply either cron or once"));
    }
    let Request {
        timezone,
        after,
        once,
        cron,
    } = serde_json::from_value(input)?;
    let zone = timezone
        .parse::<Tz>()
        .map_err(|_| Error::invalid("Unknown IANA time zone"))?;
    if !(0..=253_402_300_799_999).contains(&after) {
        return Err(Error::invalid(
            "Expected Unix milliseconds through year 9999",
        ));
    }
    if let Some(date) = once {
        const FORMAT: &str = "%Y-%m-%dT%H:%M";
        let wall = NaiveDateTime::parse_from_str(&date, FORMAT)
            .ok()
            .filter(|wall| date.len() == 16 && wall.format(FORMAT).to_string() == date)
            .ok_or_else(|| Error::invalid("Expected local time in YYYY-MM-DDTHH:mm format"))?;
        let at = zone
            .from_local_datetime(&wall)
            .single()
            .ok_or_else(|| Error::invalid("Local time is missing or ambiguous in this time zone"))?
            .timestamp_millis();
        if at <= after {
            return Err(Error::invalid("Local time must follow the reference time"));
        }
        return Ok(at);
    }
    cron.and_then(|expr| next_cron(&expr, zone, after))
        .ok_or_else(|| {
            Error::invalid("Expected a valid five-field cron expression with a future occurrence")
        })
}

fn next_cron(raw: &str, zone: Tz, after: i64) -> Option<i64> {
    if raw.len() > 128
        || raw.split_ascii_whitespace().count() != 5
        || raw
            .split_ascii_whitespace()
            .any(|field| field.split(',').any(str::is_empty))
        || raw
            .bytes()
            .any(|b| !b.is_ascii_alphanumeric() && !b" ,-*/".contains(&b))
    {
        return None;
    }
    let cron = raw.parse::<Cron>().ok()?;
    // Search in wall time, then localize each candidate. This avoids firing
    // twice on a fold and shifts no job into a different hour on a gap.
    let mut wall = DateTime::<Utc>::from_timestamp_millis(after)?
        .with_timezone(&zone)
        .naive_local()
        .and_utc();
    // Bound even the every-minute case across a skipped calendar day.
    for _ in 0..=24 * 60 {
        wall = cron.find_next_occurrence(&wall, false).ok()?;
        if let Some(instant) = zone.from_local_datetime(&wall.naive_utc()).earliest()
            && instant.timestamp_millis() > after
        {
            return Some(instant.timestamp_millis());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn time(value: &str) -> i64 {
        DateTime::parse_from_rfc3339(value)
            .unwrap()
            .timestamp_millis()
    }

    #[test]
    fn one_off_local_time_must_be_unambiguous_and_in_the_future() {
        let now = time("2026-03-08T06:35:12.123Z");
        let once = |at: &str| {
            calculate(serde_json::json!({"once":at,"timezone":"America/New_York","after":now}))
        };
        assert_eq!(
            once("2026-03-08T03:05").unwrap(),
            time("2026-03-08T07:05:00Z")
        );
        for at in [
            "2026-03-08T02:05",
            "2026-11-01T01:05",
            "2026-03-08T01:35",
            "2026-02-29T04:30",
            "2026-03-08T25:30",
            "2026-3-8T1:00",
            "2026-08-03T05:30Z",
        ] {
            assert_eq!(once(at).unwrap_err().code, "invalid_params");
        }
    }

    #[test]
    fn next_occurrence_handles_leaps_steps_names_day_or_and_dst() {
        for (expr, zone, now, expected) in [
            (
                "*/15 8-18 * * mon-fri",
                "Asia/Kathmandu",
                "2026-01-02T12:15:00Z",
                "2026-01-02T12:30:00Z",
            ),
            (
                "5,25 9 * * 1-5",
                "Europe/Moscow",
                "2026-01-02T06:25:00Z",
                "2026-01-05T06:05:00Z",
            ),
            (
                "0 0 29 FEB *",
                "UTC",
                "2096-02-29T00:00:00Z",
                "2104-02-29T00:00:00Z",
            ),
            (
                "0 0 2 * 7",
                "UTC",
                "2026-01-03T00:00:00Z",
                "2026-01-04T00:00:00Z",
            ),
            (
                "30 2 * * *",
                "America/New_York",
                "2026-03-08T00:00:00Z",
                "2026-03-09T06:30:00Z",
            ),
            (
                "30 1 * * *",
                "America/New_York",
                "2026-11-01T05:29:00Z",
                "2026-11-01T05:30:00Z",
            ),
            (
                "30 1 * * *",
                "America/New_York",
                "2026-11-01T05:30:00Z",
                "2026-11-02T06:30:00Z",
            ),
            (
                "30 1 * * *",
                "America/New_York",
                "2026-11-01T06:15:00Z",
                "2026-11-02T06:30:00Z",
            ),
        ] {
            assert_eq!(
                next_cron(expr, zone.parse().unwrap(), time(now)),
                Some(time(expected)),
                "{expr}"
            );
        }
        for bad in [
            "* * * *",
            "* * * * * *",
            "0 0 31 2 *",
            "60 * * * *",
            "*/0 * * * *",
            "0 0 * * 8",
            "0 12 * * fri-mon",
            "0 +2 * * *",
            "*/2, * * * *",
            "0 0 * * 1\n",
        ] {
            assert_eq!(next_cron(bad, Tz::UTC, 0), None, "{bad}");
        }
    }
}
