use dom_query::Document;
use regex::{Captures, Regex};
use std::sync::LazyLock;

static LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\[([^\]\n]+)\]\(https?://[^\s)]+\)|<https?://[^<>\s]+>|https?://[^\s<>]+")
        .unwrap()
});
static EMPHASIS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\*\*([^*\n]+)\*\*|__([^_\n]+)__").unwrap());

fn clean(text: &str) -> String {
    let text = LINK.replace_all(text, |m: &Captures| {
        if let Some(label) = m.get(1) {
            return label.as_str().to_owned();
        }
        let url = m[0].trim_matches(['<', '>']);
        let bare = url.trim_end_matches(['.', ',', ';', ':', '!', '?', ')', '»']);
        let host = bare
            .split_once("://")
            .unwrap()
            .1
            .split(['/', '?', '#'])
            .next()
            .unwrap();
        format!("{}{}", host.rsplit('@').next().unwrap(), &url[bare.len()..])
    });
    let text = EMPHASIS.replace_all(&text, "$1$2");
    text.split_whitespace()
        .flat_map(|word| std::iter::once(' ').chain(word.chars()))
        .skip(1)
        .take(160)
        .collect::<String>()
        .trim_end()
        .to_owned()
}

pub fn preview(html: &str, plain: &str) -> String {
    if !html.is_empty() {
        let doc = Document::from(html);
        doc.select(
            "head,script,style,template,noscript,iframe,object,svg,[hidden],[aria-hidden=true]",
        )
        .remove();
        for node in doc.select("[style]").nodes() {
            let style = node.attr_or("style", "").to_ascii_lowercase();
            if style
                .split(';')
                .filter_map(|s| s.split_once(':'))
                .any(|(k, v)| {
                    matches!(
                        (k.trim(), v.split('!').next().unwrap().trim()),
                        ("display", "none") | ("visibility", "hidden") | ("mso-hide", "all")
                    )
                })
            {
                node.remove_from_parent();
            }
        }
        for image in doc.select("img[alt]").nodes() {
            image.set_text(image.attr_or("alt", ""));
        }
        let snippet = clean(&doc.select("body").formatted_text());
        // Older HTML-only messages store a tag-stripped copy (including CSS) in plain.
        if !snippet.is_empty() || plain == crate::mail::html_text(html) {
            return snippet;
        }
        let lower = plain.to_lowercase();
        if [
            "html-capable",
            "html-enabled",
            "client that supports html",
            "клиент с поддержкой html",
        ]
        .iter()
        .any(|notice| lower.contains(notice))
        {
            return String::new();
        }
    }
    if plain.contains('&') && plain.contains(';') {
        // Escape literal tags in plain mail while letting the HTML parser decode entities.
        let doc = Document::from(format!("<pre>{}</pre>", plain.replace('<', "&lt;")));
        return clean(&doc.select("pre").text());
    }
    clean(plain)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_only_html_uses_alt_then_real_plain_text() {
        let image = "<img src='https://example.org/track'>";
        assert_eq!(preview("<img alt='Чек №5'>", ""), "Чек №5");
        assert_eq!(
            preview(image, "Подробнее: https://example.org/doc?id=1."),
            "Подробнее: example.org."
        );
        assert_eq!(preview(image, "Please use an HTML-capable client."), "");
        assert_eq!(preview("<style>hidden css</style>", " hidden css "), "");
    }
}
