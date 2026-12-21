//! HTTPS downloads: images whose addresses came with an import, and app updates. Only after the user agreed.

use std::time::Duration;

fn agent(https_only: bool, timeout: Duration) -> ureq::Agent {
    // https_only also applies to every redirect.
    ureq::Agent::config_builder()
        .https_only(https_only)
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_global(Some(timeout))
        .build()
        .into()
}

pub fn image(url: &str, max_bytes: u64) -> Result<Vec<u8>, String> {
    let valid = url.parse::<ureq::http::Uri>().is_ok_and(|u| {
        u.scheme_str() == Some("https") && u.authority().is_some_and(|a| !a.host().is_empty() && !a.as_str().contains('@'))
    });
    if !valid {
        return Err("Nur vollständige HTTPS-Adressen ohne Zugangsdaten sind erlaubt.".into());
    }
    fetch(&agent(true, Duration::from_secs(60)), url, max_bytes)
}

/// A file from a fixed address of this app, such as an installer; slow connections get more time.
pub fn file(url: &str, max_bytes: u64) -> Result<Vec<u8>, String> {
    fetch(&agent(true, Duration::from_secs(30 * 60)), url, max_bytes)
}

fn fetch(agent: &ureq::Agent, url: &str, max_bytes: u64) -> Result<Vec<u8>, String> {
    let failed = |e: ureq::Error| match e {
        ureq::Error::BodyExceedsLimit(_) => "Das Foto überschreitet 30 MiB.".to_string(),
        _ => "Das Bild konnte nicht geladen werden.".to_string(),
    };
    let mut response = agent.get(url).header("Accept", "image/*").call().map_err(failed)?;
    // The limit applies while reading, so an endless answer is cut off.
    response.body_mut().with_config().limit(max_bytes).read_to_vec().map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    /// Serves one answer on localhost and returns its address.
    fn serve(answer: Vec<u8>) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/a.jpg", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.read(&mut [0; 2048]);
            let _ = stream.write_all(&answer);
        });
        url
    }

    #[test]
    fn only_plain_https_addresses() {
        for url in ["http://example.com/a.jpg", "https://user:pw@example.com/a.jpg", "file:///etc/hosts", "/a.jpg", "https://", ""] {
            assert!(image(url, 10).unwrap_err().starts_with("Nur vollständige HTTPS"), "{url}");
        }
        // The agent itself refuses http too, which covers redirects.
        assert!(matches!(agent(true, Duration::from_secs(5)).get("http://127.0.0.1:9/").call(), Err(ureq::Error::RequireHttpsOnly(_))));
    }

    #[test]
    fn reads_the_body_up_to_the_limit() {
        let ok = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n12345".to_vec();
        assert_eq!(fetch(&agent(false, Duration::from_secs(5)), &serve(ok.clone()), 10).unwrap(), b"12345");
        assert_eq!(fetch(&agent(false, Duration::from_secs(5)), &serve(ok), 4).unwrap_err(), "Das Foto überschreitet 30 MiB.");
        let missing = b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_vec();
        assert_eq!(fetch(&agent(false, Duration::from_secs(5)), &serve(missing), 10).unwrap_err(), "Das Bild konnte nicht geladen werden.");
    }
}
