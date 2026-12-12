use axum::http::HeaderMap;
use std::collections::BTreeSet;

#[derive(Clone)]
pub struct AllowedOrigins {
    primary: String,
    values: BTreeSet<String>,
}

impl AllowedOrigins {
    pub fn parse(primary: &str, additional: &str) -> anyhow::Result<Self> {
        fn normalize(value: &str) -> anyhow::Result<String> {
            let url = url::Url::parse(value)?;
            anyhow::ensure!(
                matches!(url.scheme(), "http" | "https")
                    && url.host_str().is_some_and(|host| !host.contains('*'))
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.path() == "/"
                    && url.query().is_none()
                    && url.fragment().is_none(),
                "Site origins must be HTTP or HTTPS URLs without credentials, paths, queries or fragments"
            );
            Ok(url.origin().ascii_serialization())
        }
        let primary = normalize(primary)?;
        let mut values = BTreeSet::from([primary.clone()]);
        for value in additional
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            values.insert(normalize(value)?);
        }
        Ok(Self { primary, values })
    }

    pub fn contains(&self, value: &str) -> bool {
        self.values.contains(value)
    }

    pub fn browser_origin<'a>(&self, headers: &'a HeaderMap) -> Option<&'a str> {
        let mut values = headers.get_all("origin").iter();
        let value = values.next()?.to_str().ok()?;
        if values.next().is_some() || !self.contains(value) {
            return None;
        }
        Some(value)
    }

    pub fn request_origin<'a>(&'a self, headers: &HeaderMap) -> Option<&'a str> {
        if headers.contains_key("origin") {
            return self
                .values
                .get(self.browser_origin(headers)?)
                .map(String::as_str);
        }
        self.host_origin(headers)
    }

    fn host_origin(&self, headers: &HeaderMap) -> Option<&str> {
        let host = match headers.get("host") {
            Some(value) => Some(value.to_str().ok()?),
            None => None,
        };
        let matches_host = |origin: &&String| {
            let Some(host) = host else {
                return false;
            };
            if host
                .chars()
                .any(|value| value.is_whitespace() || matches!(value, '/' | '\\' | '?' | '#' | '@'))
            {
                return false;
            }
            url::Url::parse(origin).is_ok_and(|configured| {
                url::Url::parse(&format!("{}://{}", configured.scheme(), host))
                    .is_ok_and(|request| request.origin() == configured.origin())
            })
        };
        if host.is_some() {
            if self
                .values
                .iter()
                .filter(matches_host)
                .any(|origin| origin == &self.primary)
            {
                return Some(&self.primary);
            }
            return self
                .values
                .iter()
                .filter(matches_host)
                .max_by_key(|origin| origin.starts_with("https://"))
                .map(String::as_str);
        }
        Some(&self.primary)
    }

    pub fn canonical_redirect(&self, headers: &HeaderMap, path: &str) -> Option<String> {
        let origin = self.request_origin(headers)?;
        (origin != self.primary.as_str()).then(|| format!("{}{}", self.primary, path))
    }

    pub fn secure_request(&self, headers: &HeaderMap) -> bool {
        self.browser_origin(headers)
            .or_else(|| self.host_origin(headers))
            .unwrap_or(&self.primary)
            .starts_with("https://")
    }
}

#[cfg(test)]
#[path = "origins_tests.rs"]
mod tests;
