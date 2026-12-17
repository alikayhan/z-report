use jiff::{
    civil::{Date, DateTime},
    tz::TimeZone,
    Timestamp, ToSpan,
};

pub fn local_time(timestamp: Timestamp) -> DateTime {
    TimeZone::system().to_datetime(timestamp)
}

pub fn parse(day: &str) -> Option<Date> {
    Date::strptime("%Y-%m-%d", day).ok()
}

pub fn offset(day: &str, days: i64) -> String {
    parse(day)
        .and_then(|date| date.checked_add(days.days()).ok())
        .map(|date| date.to_string())
        .unwrap_or_else(|| day.to_owned())
}

pub fn format(day: &str, format: &str) -> String {
    parse(day)
        .map(|date| date.strftime(format).to_string())
        .unwrap_or_else(|| day.to_owned())
}
