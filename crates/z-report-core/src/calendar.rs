use jiff::{
    civil::{Date, DateTime},
    tz::TimeZone,
    Timestamp, ToSpan,
};

pub fn local_time(timestamp: Timestamp) -> DateTime {
    TimeZone::system().to_datetime(timestamp)
}

pub fn parse(day: &str) -> Result<Date, jiff::Error> {
    Date::strptime("%Y-%m-%d", day)
}

pub fn offset(day: &str, days: i64) -> String {
    parse(day)
        .and_then(|date| date.checked_add(days.days()))
        .map(|date| date.to_string())
        .unwrap_or_else(|_| day.to_owned())
}

pub fn format(day: &str, format: &str) -> String {
    parse(day)
        .map(|date| date.strftime(format).to_string())
        .unwrap_or_else(|_| day.to_owned())
}
