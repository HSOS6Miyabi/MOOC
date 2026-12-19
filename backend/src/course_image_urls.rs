use uuid::Uuid;

pub(crate) fn internal_image_id(value: &str) -> Option<Uuid> {
    let id = value.strip_prefix("/api/v1/assets/")?;
    // The only relative URL allowed is the canonical application asset route.
    let uuid = id.parse::<Uuid>().ok()?;
    uuid.hyphenated()
        .to_string()
        .eq_ignore_ascii_case(id)
        .then_some(uuid)
}

fn decode_image_path(path: &str) -> Option<String> {
    let mut bytes = path.bytes();
    let mut decoded = Vec::with_capacity(path.len());
    while let Some(byte) = bytes.next() {
        decoded.push(if byte == b'%' {
            let hi = char::from(bytes.next()?).to_digit(16)?;
            let lo = char::from(bytes.next()?).to_digit(16)?;
            u8::try_from(hi * 16 + lo).ok()?
        } else {
            byte
        });
    }
    String::from_utf8(decoded).ok()
}

// This is an ordinary browser img resource, not an open proxy or a server-side
// fetch. Keep credentials, local hostnames/IP literals, special protocols and
// explicit SVG URLs out. A DNS hostname is not proof of a public DNS result.
pub(crate) fn external_image_url(value: &str) -> Option<url::Url> {
    if value.len() > 2048
        || value
            .bytes()
            .any(|byte| byte <= b' ' || byte == 127 || byte == b'\\')
    {
        return None;
    }
    let (scheme, rest) = value.split_once("://")?;
    if !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains(['@', '%']) {
        return None;
    }
    let url = url::Url::parse(value).ok()?;
    if url.as_str().len() > 2048
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let url::Host::Domain(host) = url.host()? else {
        return None;
    };
    let labels: Vec<_> = host.split('.').collect();
    let suffix = labels.last()?;
    if labels.len() < 2
        || labels.iter().any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        || !((suffix.len() >= 2 && suffix.bytes().all(|b| b.is_ascii_alphabetic()))
            || suffix.starts_with("xn--"))
        || [
            "localhost",
            "local",
            "internal",
            "test",
            "invalid",
            "example",
            "onion",
            "lan",
            "home",
            "arpa",
            "intranet",
            "corp",
        ]
        .contains(suffix)
    {
        return None;
    }
    let path = decode_image_path(url.path())?;
    if path.bytes().any(|b| b < b' ' || b == 127 || b == b'\\')
        || path
            .to_ascii_lowercase()
            .split(['/', '?', ';'])
            .any(|part| part.ends_with(".svg") || part.ends_with(".svgz"))
    {
        return None;
    }
    Some(url)
}

pub(crate) fn render(markdown: &str, external: bool) -> String {
    use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd, html};
    let mut blocked_image_depth = 0;
    let parser = Parser::new_ext(
        markdown,
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS,
    )
    .filter_map(|event| match event {
        Event::Html(v) | Event::InlineHtml(v) => Some(Event::Text(v)),
        Event::Start(Tag::Image {
            link_type,
            dest_url,
            title,
            id,
        }) => {
            let source = internal_image_id(&dest_url)
                .map(|id| format!("/api/v1/assets/{id}"))
                .or_else(|| {
                    external
                        .then(|| external_image_url(&dest_url))
                        .flatten()
                        .map(|url| url.to_string())
                });
            if source.is_none() || blocked_image_depth > 0 {
                // Do not emit an active image (or an empty src). Keep its alt text.
                blocked_image_depth += 1;
                return None;
            }
            source.map(|src| {
                Event::Start(Tag::Image {
                    link_type,
                    dest_url: src.into(),
                    title,
                    id,
                })
            })
        }
        Event::End(TagEnd::Image) if blocked_image_depth > 0 => {
            blocked_image_depth -= 1;
            None
        }
        event => Some(event),
    });
    let mut out = String::new();
    html::push_html(&mut out, parser);
    ammonia::clean(&out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_canonical_internal_asset_ids_and_public_https_shape() {
        let internal = "/api/v1/assets/aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
        assert!(internal_image_id(internal).is_some());
        assert!(internal_image_id(&format!("{internal}?proxy=1")).is_none());
        assert!(internal_image_id("/api/v1/assets/aaaaaaaaaaaa4aaa8aaa000000000001").is_none());
        for accepted in [
            "https://images.example.com/photo.png",
            "HTTPS://images.example.com:443/a%20b.avif?width=400",
            "https://cdn.example.com/path/image?format=webp",
        ] {
            assert!(external_image_url(accepted).is_some(), "{accepted}");
        }
        for rejected in [
            "http://images.example.com/photo.png",
            "https://site-user@images.example.com/photo.png",
            "https://127.0.0.1/photo.png",
            "https://[::1]/photo.png",
            "https://images.internal/photo.png",
            "https://images.example.com:8443/photo.png",
            "https://images.example.com/photo.SVG",
            "https://images.example.com/photo%2e%73vg;download",
            "https://images.example.com/photo.png#",
            "//images.example.com/photo.png",
            "data:image/png;base64,AA==",
            "ftp://images.example.com/photo.png",
        ] {
            assert!(external_image_url(rejected).is_none(), "{rejected}");
        }
    }

    #[test]
    fn render_scopes_external_images_and_preserves_existing_sanitizer() {
        let source = "![photo](https://images.example.com/photo.png)\n\
          ![drawing](https://images.example.com/drawing.svg)\n\
          ![owned](/api/v1/assets/aaaaaaaa-aaaa-4aaa-8aaa-000000000001)\n\
          <iframe src=\"https://images.example.com/file.html\"></iframe>";
        assert!(render(source, false).contains("<p>photo"));
        assert_eq!(render(source, false).matches("<img").count(), 1);
        let course = render(source, true);
        assert!(course.contains("src=\"https://images.example.com/photo.png\""));
        assert!(course.contains("drawing"));
        assert!(!course.contains("src=\"https://images.example.com/drawing.svg\""));
        assert_eq!(course.matches("<img").count(), 2);
        assert!(!course.contains("<iframe"));
    }
}
