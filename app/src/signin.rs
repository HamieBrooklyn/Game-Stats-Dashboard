//! Signing in with Roblox, in the person's own browser. The browser hands the answer to a small server that's only on
//! this computer and only there while someone's signing in. What it hands over is worth nothing without `verifier`.

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as BASE64};
use sha2::{Digest, Sha256};
use std::{io, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
};

const PATIENCE: Duration = Duration::from_secs(10 * 60); // as long as the collector waits

pub struct SignIn {
    listener: TcpListener,
    state: String,
    pub verifier: String,
    /// The page to open in the browser
    pub address: String,
}

fn random() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("this computer has no random numbers");
    BASE64.encode(bytes)
}

impl SignIn {
    pub async fn start(home: &str) -> io::Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let (state, verifier) = (random(), random());
        let challenge = BASE64.encode(Sha256::digest(verifier.as_bytes()));
        let address = format!(
            "{home}/auth/app?challenge={challenge}&port={}&state={state}",
            listener.local_addr()?.port()
        );
        Ok(Self {
            listener,
            state,
            verifier,
            address,
        })
    }

    /// Waits for the browser. Ok: the code. Err: why not (the collector's auth_error), for the page to put in words.
    pub async fn code(&self) -> Result<String, String> {
        let wait = async {
            loop {
                let Ok((mut stream, _)) = self.listener.accept().await else {
                    continue;
                };
                // (a browser may open a connection and say nothing on it)
                match tokio::time::timeout(Duration::from_secs(5), self.heard(&mut stream)).await {
                    Ok(Ok(Some(result))) => return result,
                    _ => continue,
                }
            }
        };
        tokio::time::timeout(PATIENCE, wait).await.unwrap_or_else(|_| Err("expired".into()))
    }

    async fn heard(&self, stream: &mut TcpStream) -> io::Result<Option<Result<String, String>>> {
        let mut line = String::new();
        let (reader, mut writer) = stream.split();
        let mut reader = BufReader::new(tokio::io::AsyncReadExt::take(reader, 16 * 1024));
        reader.read_line(&mut line).await?;
        let result = self.read(&line);
        // The rest of the request is read too: closing on unread bytes can lose the answer
        let mut rest = String::new();
        while reader.read_line(&mut rest).await? > 2 {
            rest.clear();
        }
        let (status, title, text) = match &result {
            Some(Ok(_)) => (
                "200 OK",
                "You're signed in",
                "Go back to the Game Stats app. You can close this tab.",
            ),
            Some(Err(_)) => (
                "200 OK",
                "That didn't work",
                "Go back to the Game Stats app to see why. You can close this tab.",
            ),
            None => ("404 Not Found", "Nothing here", ""),
        };
        let page = format!(
            "<!doctype html><html lang=en><meta charset=utf-8><meta name=color-scheme content='light dark'><title>{title}</title>\
             <style>body{{font:17px/1.5 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;margin:0 24px;text-align:center}}h1{{margin:0}}</style>\
             <h1>{title}</h1><p>{text}</p></html>"
        );
        let head = format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n",
            page.len()
        );
        writer.write_all(head.as_bytes()).await?;
        writer.write_all(page.as_bytes()).await?;
        writer.shutdown().await?;
        Ok(result)
    }

    /// GET /signed-in?state=..&code=.. (or &auth_error=..) HTTP/1.1, and only with the state this one started with
    fn read(&self, line: &str) -> Option<Result<String, String>> {
        let query = line.strip_prefix("GET /signed-in?")?.split(' ').next()?;
        let value = |name: &str| {
            query
                .split('&')
                .find_map(|pair| pair.strip_prefix(name)?.strip_prefix('='))
                .map(str::to_string)
        };
        if value("state")? != self.state {
            return None;
        }
        Some(value("code").ok_or_else(|| value("auth_error").unwrap_or_else(|| "failed".into())))
    }
}
