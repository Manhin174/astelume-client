use super::*;
use futures_util::{SinkExt, StreamExt};
use ring::{aead, agreement, hkdf, hmac};
use serde::de::DeserializeOwned;
use tokio::net::TcpStream;
use tokio_tungstenite::{
    tungstenite::{protocol::WebSocketConfig, Message},
    MaybeTlsStream, WebSocketStream,
};

pub type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
pub fn limits() -> WebSocketConfig {
    WebSocketConfig::default()
        .max_frame_size(Some(MAX_FRAME))
        .max_message_size(Some(MAX_FRAME))
}
async fn receive(socket: &mut Socket) -> Result<Vec<u8>> {
    match socket.next().await {
        Some(Ok(Message::Binary(bytes))) if bytes.len() <= MAX_FRAME => Ok(bytes.to_vec()),
        _ => Err(OFFLINE),
    }
}
async fn send(socket: &mut Socket, bytes: Vec<u8>) -> Result<()> {
    if bytes.len() > MAX_FRAME {
        return Err("远控数据帧超过上限");
    }
    socket
        .send(Message::Binary(bytes.into()))
        .await
        .map_err(|_| OFFLINE)
}
async fn plain<T: DeserializeOwned>(socket: &mut Socket) -> Result<T> {
    let bytes = receive(socket).await?;
    if bytes.len() > 4096 {
        return Err(INVALID);
    }
    serde_json::from_slice(&bytes).map_err(|_| INVALID)
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Hello {
    pub public: String,
    pub ephemeral: String,
    pub nonce: String,
    pub timestamp: i64,
    pub pairing: bool,
}
impl Hello {
    fn new(identity: &Identity, pairing: bool) -> Result<(Self, agreement::EphemeralPrivateKey)> {
        let key =
            agreement::EphemeralPrivateKey::generate(&agreement::X25519, &SystemRandom::new())
                .map_err(|_| AUTH)?;
        let ephemeral = encode(key.compute_public_key().map_err(|_| AUTH)?);
        Ok((
            Self {
                public: identity.public(),
                ephemeral,
                nonce: encode(random::<32>()?),
                timestamp: now(),
                pairing,
            },
            key,
        ))
    }
    fn check(&self) -> Result<()> {
        if self.timestamp.abs_diff(now()) > 60
            || [&self.public, &self.ephemeral, &self.nonce]
                .iter()
                .any(|s| !decode(s).is_ok_and(|v| v.len() == 32))
        {
            return Err(AUTH);
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Proof {
    signed: String,
    pairing_mac: Option<String>,
}
fn transcript(role: &str, client: &Hello, host: &Hello) -> Result<Vec<u8>> {
    payload(&("astelume/ws/v1", role, client, host))
}
fn proof(id: &Identity, bytes: &[u8], code: Option<&str>) -> Proof {
    let pairing_mac = code.map(|value| {
        encode(hmac::sign(
            &hmac::Key::new(hmac::HMAC_SHA256, value.as_bytes()),
            bytes,
        ))
    });
    Proof {
        signed: id.sign(bytes),
        pairing_mac,
    }
}
fn check_proof(public: &str, bytes: &[u8], received: &Proof, code: Option<&str>) -> Result<()> {
    verify(public, bytes, &received.signed)?;
    match (code, &received.pairing_mac) {
        (None, None) => Ok(()),
        (Some(value), Some(mac)) => hmac::verify(
            &hmac::Key::new(hmac::HMAC_SHA256, value.as_bytes()),
            bytes,
            &decode(mac)?,
        )
        .map_err(|_| AUTH),
        _ => Err(AUTH),
    }
}

struct Cipher {
    key: aead::LessSafeKey,
    sequence: u64,
}
impl Cipher {
    fn new(prk: &hkdf::Prk, label: &'static [u8]) -> Result<Self> {
        let mut bytes = [0; 32];
        prk.expand(&[label], hkdf::HKDF_SHA256)
            .map_err(|_| AUTH)?
            .fill(&mut bytes)
            .map_err(|_| AUTH)?;
        let key = aead::UnboundKey::new(&aead::AES_256_GCM, &bytes).map_err(|_| AUTH)?;
        Ok(Self {
            key: aead::LessSafeKey::new(key),
            sequence: 0,
        })
    }
    fn nonce(&mut self) -> Result<aead::Nonce> {
        self.sequence = self.sequence.checked_add(1).ok_or(AUTH)?;
        let mut nonce = [0u8; 12];
        nonce[4..].copy_from_slice(&self.sequence.to_be_bytes());
        Ok(aead::Nonce::assume_unique_for_key(nonce))
    }
    fn seal(&mut self, data: &mut Vec<u8>) -> Result<()> {
        let nonce = self.nonce()?;
        self.key
            .seal_in_place_append_tag(nonce, aead::Aad::from(b"astelume/frame/v1"), data)
            .map_err(|_| AUTH)
    }
    fn open<'a>(&mut self, data: &'a mut [u8]) -> Result<&'a mut [u8]> {
        let nonce = self.nonce()?;
        self.key
            .open_in_place(nonce, aead::Aad::from(b"astelume/frame/v1"), data)
            .map_err(|_| AUTH)
    }
}
pub struct SessionIo {
    socket: Socket,
    inbound: Cipher,
    outbound: Cipher,
}
fn ciphers(
    key: agreement::EphemeralPrivateKey,
    client: &Hello,
    host: &Hello,
    server: bool,
) -> Result<(Cipher, Cipher)> {
    let other = if server { client } else { host };
    let peer = agreement::UnparsedPublicKey::new(&agreement::X25519, decode(&other.ephemeral)?);
    let salt = hkdf::Salt::new(hkdf::HKDF_SHA256, &transcript("session", client, host)?);
    let prk =
        agreement::agree_ephemeral(key, &peer, |data| salt.extract(data)).map_err(|_| AUTH)?;
    let to_host = Cipher::new(&prk, b"astelume/device-to-host/v1")?;
    let to_device = Cipher::new(&prk, b"astelume/host-to-device/v1")?;
    Ok(if server {
        (to_host, to_device)
    } else {
        (to_device, to_host)
    })
}
impl SessionIo {
    pub async fn send<T: Serialize>(&mut self, item: &T) -> Result<()> {
        let mut msg = payload(item)?;
        self.outbound.seal(&mut msg)?;
        send(&mut self.socket, msg).await
    }
    pub async fn read<T: DeserializeOwned>(&mut self) -> Result<T> {
        let mut bytes = receive(&mut self.socket).await?;
        serde_json::from_slice(self.inbound.open(&mut bytes)?).map_err(|_| INVALID)
    }
    pub async fn client(
        mut socket: Socket,
        id: &Identity,
        host_key: Option<&str>,
        code: Option<&str>,
    ) -> Result<(Self, String)> {
        if host_key.is_some() == code.is_some() {
            return Err(AUTH);
        }
        let (client, key) = Hello::new(id, code.is_some())?;
        send(&mut socket, payload(&client)?).await?;
        let (host, signature): (Hello, Proof) = plain(&mut socket).await?;
        host.check()?;
        if client.pairing != host.pairing || host_key.is_some_and(|key| key != host.public) {
            return Err(AUTH);
        }
        check_proof(
            &host.public,
            &transcript("host", &client, &host)?,
            &signature,
            code,
        )?;
        let signature = proof(id, &transcript("device", &client, &host)?, code);
        send(&mut socket, payload(&signature)?).await?;
        let (inbound, outbound) = ciphers(key, &client, &host, false)?;
        Ok((
            Self {
                socket,
                inbound,
                outbound,
            },
            host.public,
        ))
    }
    pub async fn server(
        mut socket: Socket,
        id: &Identity,
        authorize: impl FnOnce(&Hello) -> Result<Option<String>>,
    ) -> Result<(Self, Hello, Option<String>)> {
        let client: Hello = plain(&mut socket).await?;
        client.check()?;
        let code = authorize(&client)?;
        if client.pairing != code.is_some() {
            return Err(AUTH);
        }
        let (host, key) = Hello::new(id, client.pairing)?;
        let signature = proof(id, &transcript("host", &client, &host)?, code.as_deref());
        send(&mut socket, payload(&(&host, signature))?).await?;
        let answer = plain(&mut socket).await?;
        client.check()?;
        check_proof(
            &client.public,
            &transcript("device", &client, &host)?,
            &answer,
            code.as_deref(),
        )?;
        let (inbound, outbound) = ciphers(key, &client, &host, true)?;
        Ok((
            Self {
                socket,
                inbound,
                outbound,
            },
            client,
            code,
        ))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stale_nonce_replay_wrong_pairing_code_and_altered_frames_are_rejected() {
        let a = Identity::from_seed(&random::<32>().unwrap()).unwrap();
        let b = Identity::from_seed(&random::<32>().unwrap()).unwrap();
        let (client, key) = Hello::new(&a, true).unwrap();
        let (host, other) = Hello::new(&b, true).unwrap();
        let challenge = transcript("device", &client, &host).unwrap();
        let p = proof(&a, &challenge, Some("local-fixture"));
        check_proof(&a.public(), &challenge, &p, Some("local-fixture")).unwrap();
        assert!(check_proof(&a.public(), &challenge, &p, Some("wrong")).is_err());
        let (fresh, _) = Hello::new(&b, true).unwrap();
        assert!(check_proof(
            &a.public(),
            &transcript("device", &client, &fresh).unwrap(),
            &p,
            Some("local-fixture")
        )
        .is_err());
        let mut old = client.clone();
        old.timestamp -= 90;
        assert!(old.check().is_err());
        let (_, mut tx) = ciphers(key, &client, &host, false).unwrap();
        let (mut rx, _) = ciphers(other, &client, &host, true).unwrap();
        let mut msg = b"test".to_vec();
        tx.seal(&mut msg).unwrap();
        let mut replay = msg.clone();
        assert_eq!(rx.open(&mut msg).unwrap(), b"test");
        assert!(rx.open(&mut replay).is_err());
        let mut altered = b"demo".to_vec();
        tx.seal(&mut altered).unwrap();
        tx.seal(&mut altered).unwrap();
        altered[0] ^= 1;
        assert!(rx.open(&mut altered).is_err());
    }
}
