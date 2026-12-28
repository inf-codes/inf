//! Wall-clock rules are interpreted on the owner using bundled IANA data.
//! The client previews the same calculation that commits the schedule.
use chrono::{DateTime, Datelike, NaiveDateTime, TimeZone, Timelike, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Schedule {
    Delay { minutes: u32 },
    Once { at: String },
    Cron { expression: String },
}

impl Schedule {
    pub(super) fn recurring(&self) -> bool {
        matches!(self, Self::Cron { .. })
    }

    pub(super) fn next(&self, zone: &str, now: i64) -> Result<i64, &'static str> {
        let zone = zone.parse::<Tz>().map_err(|_| "timezone")?;
        match self {
            Self::Delay { minutes } => {
                if !(1..=525_600).contains(minutes) {
                    return Err("delay");
                }
                now.checked_add(i64::from(*minutes) * 60_000).ok_or("delay")
            }
            Self::Once { at } => {
                let format = "%Y-%m-%dT%H:%M";
                let wall = NaiveDateTime::parse_from_str(at, format).map_err(|_| "date")?;
                if at.len() != 16 || wall.format(format).to_string() != *at {
                    return Err("date");
                }
                // Refuse to guess which of two instants a one-off means.
                let next = zone
                    .from_local_datetime(&wall)
                    .single()
                    .ok_or("dst")?
                    .timestamp_millis();
                if next <= now {
                    return Err("past");
                }
                Ok(next)
            }
            Self::Cron { expression } => cron(expression, zone, now).ok_or("cron"),
        }
    }
}

struct Field {
    mask: u64,
    wildcard: bool,
}

impl Field {
    fn parse(raw: &str, min: u32, max: u32, names: &[&str]) -> Option<Self> {
        let number = |value: &str| {
            if value.len() > 2 || !value.bytes().all(|c| c.is_ascii_digit()) {
                return None;
            }
            value.parse::<u32>().ok()
        };
        let bound = |value: &str| {
            number(value)
                .or_else(|| {
                    names
                        .iter()
                        .position(|name| name.eq_ignore_ascii_case(value))
                        .map(|n| n as u32 + min)
                })
                .filter(|n| (min..=max).contains(n))
        };
        let mut mask = 0;
        for term in raw.split(',') {
            let (range, step) = match term.split_once('/') {
                Some((range, step)) => (
                    range,
                    number(step).filter(|n| (1..=max + 1 - min).contains(n))?,
                ),
                None => (term, 1),
            };
            let (from, to) = match range {
                "*" => (min, max),
                _ => match range.split_once('-') {
                    Some((start, end)) => (bound(start)?, bound(end)?),
                    None if step == 1 && term == range => (bound(range)?, bound(range)?),
                    _ => return None,
                },
            };
            if from > to {
                return None;
            }
            for n in (from..=to).step_by(step as usize) {
                mask |= 1_u64 << n;
            }
        }
        Some(Self {
            mask,
            wildcard: raw.starts_with('*'),
        })
    }

    fn has(&self, n: u32) -> bool {
        self.mask & (1_u64 << n) != 0
    }
}

fn cron(raw: &str, zone: Tz, now: i64) -> Option<i64> {
    if raw.len() > 128 || raw.chars().any(char::is_control) {
        return None;
    }
    let mut fields = raw.split_ascii_whitespace();
    let minute = Field::parse(fields.next()?, 0, 59, &[])?;
    let hour = Field::parse(fields.next()?, 0, 23, &[])?;
    let dom = Field::parse(fields.next()?, 1, 31, &[])?;
    let month = Field::parse(
        fields.next()?,
        1,
        12,
        &[
            "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
        ],
    )?;
    let dow = Field::parse(
        fields.next()?,
        0,
        7,
        &["sun", "mon", "tue", "wed", "thu", "fri", "sat"],
    )?;
    if fields.next().is_some() {
        return None;
    }

    let start = DateTime::<Utc>::from_timestamp_millis(now)?.with_timezone(&zone);
    let mut date = start.date_naive();
    // Jump by calendar days, including the eight-year gap around 2100.
    // Impossible expressions such as February 31 have bounded cost.
    for day in 0..=366 * 8 {
        let weekday = date.weekday().num_days_from_sunday();
        let by_week = dow.has(weekday) || (weekday == 0 && dow.has(7));
        let by_month = dom.has(date.day());
        let matches = if dom.wildcard || dow.wildcard {
            by_week && by_month
        } else {
            by_week || by_month
        };
        if matches && month.has(date.month()) {
            let first = if day == 0 {
                start.hour() * 60 + start.minute() + 1
            } else {
                0
            };
            for h in first / 60..24 {
                if !hour.has(h) {
                    continue;
                }
                for m in first.saturating_sub(h * 60)..60 {
                    if !minute.has(m) {
                        continue;
                    }
                    // Skip nonexistent minutes, take only the first copy of a folded minute.
                    let wall = date.and_hms_opt(h, m, 0)?;
                    if let Some(at) = zone.from_local_datetime(&wall).earliest()
                        && at.timestamp_millis() > now
                    {
                        return Some(at.timestamp_millis());
                    }
                }
            }
        }
        date = date.succ_opt()?;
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
    fn exact_delays_and_strict_dates() {
        let now = time("2026-03-08T06:35:12.123Z");
        let zone = "America/New_York";
        assert_eq!(
            Schedule::Delay { minutes: 60 }.next(zone, now),
            Ok(time("2026-03-08T07:35:12.123Z"))
        );
        for minutes in [0, 525_601] {
            assert_eq!(Schedule::Delay { minutes }.next(zone, now), Err("delay"));
        }
        let once = |at: &str| Schedule::Once { at: at.into() }.next(zone, now);
        assert_eq!(once("2026-03-08T02:05"), Err("dst"));
        assert_eq!(once("2026-11-01T01:05"), Err("dst"));
        assert_eq!(once("2026-03-08T03:05"), Ok(time("2026-03-08T07:05:00Z")));
        assert_eq!(once("2026-03-08T01:35"), Err("past"));
        for at in [
            "2026-02-29T04:30",
            "2026-03-08T25:30",
            "2026-3-8T1:00",
            "2026-08-03T05:30Z",
        ] {
            assert_eq!(once(at), Err("date"));
        }
        assert_eq!(
            Schedule::Delay { minutes: 60 }.next("Mars/Base", now),
            Err("timezone")
        );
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
                cron(expr, zone.parse().unwrap(), time(now)),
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
            assert_eq!(cron(bad, Tz::UTC, 0), None, "{bad}");
        }
    }
}
