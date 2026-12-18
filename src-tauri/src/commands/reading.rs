use crate::state::AppState;
use scraper::{Html, Selector};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::State;

fn valid_path(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 512
        && s.split('/').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                && part != "."
                && part != ".."
        })
}

fn page_props(body: &str) -> Result<Value, String> {
    let doc = Html::parse_document(body);
    let selector = Selector::parse("script#__NEXT_DATA__").unwrap();
    let script = doc
        .select(&selector)
        .next()
        .ok_or("Reading page has no data")?;
    let mut data: Value = serde_json::from_str(&script.inner_html()).map_err(|e| e.to_string())?;
    Ok(data["props"]["pageProps"].take())
}

fn cool_page(html: &str, op: &str) -> Result<Value, String> {
    let doc = Html::parse_document(html);
    let select = |css| Selector::parse(css).unwrap();
    let text = |node: scraper::ElementRef<'_>| node.text().collect::<String>().trim().to_owned();
    let path = |raw: &str| {
        raw.strip_prefix("https://www.novelcool.com")
            .unwrap_or(raw)
            .to_owned()
    };
    match op {
        "search" => {
            let mut rows = Vec::new();
            let novel = select(".book-type-novel");
            let link = select("a[href]");
            let image = select("img");
            for item in doc.select(&select(".book-pic")) {
                if item.select(&novel).next().is_none() {
                    continue;
                }
                let Some(href) = item.select(&link).next().and_then(|a| a.attr("href")) else {
                    continue;
                };
                let url = path(href);
                let Some(id) = url
                    .strip_prefix("/novel/")
                    .and_then(|s| s.strip_suffix(".html"))
                else {
                    continue;
                };
                if !valid_path(id) || id.contains('/') {
                    continue;
                }
                let cover = item
                    .select(&image)
                    .next()
                    .and_then(|i| i.attr("cover_url").or_else(|| i.attr("src")));
                rows.push(json!({"id":id,"name":item.attr("title").unwrap_or("").trim(),"url":url,"cover":cover}));
            }
            Ok(Value::Array(rows))
        }
        "chapters" => {
            let title = doc.select(&select("h1")).next().map(text);
            let mut rows = Vec::new();
            for link in doc.select(&select(".chp-item a[href]")) {
                let url = path(link.attr("href").unwrap_or(""));
                let Some(id) = url.trim_end_matches('/').strip_prefix("/chapter/") else {
                    continue;
                };
                if !valid_path(id) {
                    continue;
                }
                rows.push(json!({"id":id,"name":link.attr("title").unwrap_or("").trim()}));
            }
            Ok(json!({"title":title,"rows":rows}))
        }
        "read" => {
            let title = doc.select(&select("h1")).next().map(text);
            let paragraphs: Vec<_> = doc
                .select(&select(".site-content .overflow-hidden p"))
                .map(text)
                .filter(|line| !line.is_empty())
                .collect();
            if paragraphs.is_empty() {
                return Err("NovelCool returned no text".into());
            }
            Ok(json!({"title":title,"paragraphs":paragraphs}))
        }
        _ => Err("Unknown NovelCool operation".into()),
    }
}

// Only public provider endpoints. Keep large HTML documents and unrelated site
// configuration out of the WebView, and return only the fields the reader uses.
#[tauri::command]
pub async fn reading_source(
    source: String,
    operation: String,
    key: String,
    offset: Option<u32>,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let client = state.client.client();
    let host = match source.as_str() {
        "buddy" => "novelbuddy.me",
        "cool" => "www.novelcool.com",
        "comizy" => "comizy.io",
        "dex" => "mangadex.org",
        _ => return Err("Unknown reading source".into()),
    };
    if key.trim().is_empty() || key.len() > 512 || (operation != "search" && !valid_path(&key)) {
        return Err("Invalid source key".into());
    }
    let dex = source == "dex";
    let req = match (dex, operation.as_str()) {
        (true, "search") => client.get("https://api.mangadex.org/manga").query(&[
            ("title", key.as_str()),
            ("limit", "16"),
            ("availableTranslatedLanguage[]", "en"),
        ]),
        (true, "chapters") => client
            .get(format!("https://api.mangadex.org/manga/{key}/feed"))
            .query(&[
                ("translatedLanguage[]", "en"),
                ("order[chapter]", "desc"),
                ("limit", "500"),
                ("offset", &offset.unwrap_or_default().to_string()),
            ]),
        (true, "read") => client.get(format!("https://api.mangadex.org/at-home/server/{key}")),
        (false, "search") if source == "cool" => client
            .get("https://www.novelcool.com/search")
            .query(&[("name", key.as_str())]),
        (false, "chapters") if source == "cool" => {
            client.get(format!("https://www.novelcool.com/novel/{key}.html"))
        }
        (false, "read") if source == "cool" => {
            client.get(format!("https://www.novelcool.com/chapter/{key}/"))
        }
        (false, "search") => client
            .get(format!("https://{host}/search"))
            .query(&[("q", key.as_str())]),
        (false, "chapters") => client.get(format!("https://api.{host}/titles/{key}/chapters")),
        (false, "read") => client.get(format!("https://{host}/{key}")),
        _ => return Err("Unknown reading operation".into()),
    };
    let req = if dex {
        req.header(reqwest::header::ACCEPT, "application/json")
            .header(
                reqwest::header::USER_AGENT,
                concat!("Yorumi/", env!("CARGO_PKG_VERSION")),
            )
    } else {
        req
    };
    let mut response = req
        .timeout(Duration::from_secs(9))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("{host} HTTP {}", response.status().as_u16()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > 12 * 1024 * 1024 {
            return Err("Reading response too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if source == "cool" {
        return cool_page(&String::from_utf8_lossy(&bytes), &operation);
    }
    if dex || operation == "chapters" {
        if dex && String::from_utf8_lossy(&bytes).contains("Browser verification") {
            return Err("MangaDex requires browser verification".into());
        }
        return serde_json::from_slice(&bytes).map_err(|e| e.to_string());
    }
    let mut props = page_props(&String::from_utf8_lossy(&bytes))?;
    if operation == "search" {
        let rows = props["ssrItems"]
            .as_array()
            .ok_or("Missing search results")?;
        return Ok(Value::Array(
            rows.iter()
                .map(|r| {
                    json!({
                        "id":r["id"], "name":r["name"], "url":r["url"]
                    })
                })
                .collect(),
        ));
    }
    let chapter = props["initialChapter"].take();
    if chapter.is_null() {
        return Err("Chapter is unavailable".into());
    }
    Ok(json!({
        "title":chapter["name"], "pages":chapter["pages"], "content":chapter["content"],
        "prev":props["previousChapter"]["url"], "next":props["nextChapter"]["url"]
    }))
}
