use crate::backups::Result;
use std::net::{Ipv4Addr, TcpListener, UdpSocket};

pub fn reserve(port: u16) -> Result<(TcpListener, UdpSocket)> {
    const BUSY: &str = "本地混合端口已被占用，请更换端口";
    if port < 1024 {
        return Err("混合端口超出范围");
    }
    let tcp = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).map_err(|_| BUSY)?;
    let udp = UdpSocket::bind((Ipv4Addr::LOCALHOST, port)).map_err(|_| BUSY)?;
    Ok((tcp, udp))
}

#[cfg(windows)]
pub fn belongs_to(pid: u32, port: u16) -> bool {
    use windows_sys::Win32::{NetworkManagement::IpHelper::*, Networking::WinSock::AF_INET};
    // SAFETY: the returned table consists of a DWORD count and DWORD-aligned
    // MIB_TCPROW_OWNER_PID rows. Keep aligned storage and bounds-check count.
    unsafe {
        let mut bytes = 0;
        let query = |buf: *mut std::ffi::c_void, len: &mut u32| {
            GetExtendedTcpTable(buf, len, 0, AF_INET as u32, TCP_TABLE_OWNER_PID_LISTENER, 0)
        };
        query(std::ptr::null_mut(), &mut bytes);
        if !(4..=16 * 1024 * 1024).contains(&bytes) {
            return false;
        }
        let mut buf = vec![0u32; (bytes as usize).div_ceil(4)];
        if query(buf.as_mut_ptr().cast(), &mut bytes) != 0 {
            return false;
        }
        let count = buf[0] as usize;
        if count > (buf.len() - 1) * 4 / std::mem::size_of::<MIB_TCPROW_OWNER_PID>() {
            return false;
        }
        let rows =
            std::slice::from_raw_parts(buf.as_ptr().add(1).cast::<MIB_TCPROW_OWNER_PID>(), count);
        rows.iter().any(|row| {
            row.dwOwningPid == pid
                && row.dwLocalAddr.to_ne_bytes() == Ipv4Addr::LOCALHOST.octets()
                && u16::from_be(row.dwLocalPort as u16) == port
        })
    }
}
#[cfg(not(windows))]
pub fn belongs_to(_pid: u32, _port: u16) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn detects_local_conflicts_without_disturbing_other_processes() {
        let tcp = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = tcp.local_addr().unwrap().port();
        assert!(reserve(port).is_err());
        #[cfg(windows)]
        assert!(belongs_to(std::process::id(), port));
        assert!(!belongs_to(0, port));
        drop(tcp);
        let udp = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        assert!(reserve(udp.local_addr().unwrap().port()).is_err());
    }
}
