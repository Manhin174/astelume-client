//! Standalone local test peer compiled by unit tests. It has no dependencies,
//! does not proxy traffic and never starts another program.
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    time::Duration,
};
fn field<'a>(input: &'a str, prefix: &str) -> &'a str {
    input
        .split_once(prefix)
        .unwrap()
        .1
        .split(['"', ',', '}'])
        .next()
        .unwrap()
}
fn control(mut socket: TcpStream, secret: &str) -> bool {
    socket
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let mut reader = BufReader::new(&socket);
    let mut headers = String::new();
    while !headers.ends_with("\r\n\r\n") {
        if reader.read_line(&mut headers).unwrap() == 0 {
            return false;
        }
    }
    assert!(headers.contains(&format!("Authorization: Bearer {secret}\r\n")));
    let length = headers
        .split_once("Content-Length: ")
        .unwrap()
        .1
        .lines()
        .next()
        .unwrap()
        .parse()
        .unwrap();
    let mut body = vec![0; length];
    reader.read_exact(&mut body).unwrap();
    let text = String::from_utf8(body).unwrap();
    let status = if headers.starts_with("GET /configs ") {
        assert!(text.is_empty());
        "200 OK"
    } else {
        assert!(headers.starts_with("PUT /configs?force=true "));
        assert!(text.contains("payload") && text.contains("dialer-proxy"));
        if text.contains("reject-load") {
            "400 Bad Request"
        } else {
            "204 No Content"
        }
    };
    write!(
        socket,
        "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    text.contains("simulate-crash")
}
fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args == ["version"] {
        println!("sing-box version 1.12.0");
        return;
    }
    if args == ["-v"] {
        println!("Mihomo Meta v1.19.2 windows amd64 test fixture");
        return;
    }
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    if args[0] == "check" || args[0] == "run" {
        assert!(args[1..] == ["-c", "stdin"]);
        assert!(input.contains("detour") && !input.contains("invalid-config"));
        assert!(!input.contains("external-controller") && !input.contains("secret"));
        if args[0] == "check" {
            return;
        }
        assert!(!input.contains("reject-load"));
        let port: u16 = field(&input, "\"listen_port\":").parse().unwrap();
        let mixed = TcpListener::bind(("127.0.0.1", port)).unwrap();
        let label = field(&input, "\"label\":\"");
        for mut socket in mixed.incoming().flatten() {
            let _ = socket.write_all(label.as_bytes());
        }
    } else if args[0] == "-d" {
        assert!(args[2..4] == ["-f", "-"]);
        assert!(input.contains("dialer-proxy") && !input.contains("invalid-config"));
        if args.last().unwrap() == "-t" {
            return;
        }
        let port: u16 = field(&input, "\"mixed-port\":").parse().unwrap();
        let _mixed = TcpListener::bind(("127.0.0.1", port)).unwrap();
        let controller = field(&input, "\"external-controller\":\"");
        assert!(controller.starts_with("127.0.0.1:"));
        let secret = field(&input, "\"secret\":\"");
        let local = TcpListener::bind(controller).unwrap();
        for result in local.incoming() {
            if control(result.unwrap(), secret) {
                return;
            }
        }
    } else {
        assert!(args.windows(2).any(|a| a == ["--sandbox", "read-only"]));
        assert!(args.iter().any(|a| a == "--ignore-user-config"));
        assert!(args.last().unwrap() == "-");
        assert!(!std::path::Path::new("note.txt").exists());
        assert!(input.contains("before") && input.contains("note.txt"));
        if input.contains("cancel fixture") {
            std::thread::sleep(Duration::from_secs(30));
        }
        println!(
            "{}",
            r#"{"type":"item.completed","item":{"type":"agent_message","text":"{\"replacement\":\"proposed\\n\"}"}}"#
        );
    }
}
