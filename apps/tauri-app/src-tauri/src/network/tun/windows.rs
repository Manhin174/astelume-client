//! All privileged IP Helper writes live here. No registry or shell fallback.
use super::*;
use std::{
    mem::size_of,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, ERROR_BUFFER_OVERFLOW},
    NetworkManagement::{IpHelper::*, Ndis::NET_LUID_LH},
    Networking::WinSock::*,
    Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY},
    System::{
        Services::*,
        Threading::{GetCurrentProcess, OpenProcessToken},
    },
};

fn elevated() -> Result<bool> {
    // SAFETY: query-only token. TOKEN_ELEVATION is fixed size. Close once.
    unsafe {
        let mut token = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(BUSY);
        }
        let mut data = TOKEN_ELEVATION::default();
        let mut length = 0;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            (&mut data as *mut TOKEN_ELEVATION).cast(),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut length,
        );
        CloseHandle(token);
        if ok == 0 || length as usize != size_of::<TOKEN_ELEVATION>() {
            return Err(BUSY);
        }
        Ok(data.TokenIsElevated != 0)
    }
}
fn driver_installed() -> bool {
    // SAFETY: fixed service name, local SCM and query-only handles. Never
    // create, start or stop services, load a DLL, or request elevation.
    unsafe {
        let manager = OpenSCManagerW(null(), null(), SC_MANAGER_CONNECT);
        if manager.is_null() {
            return false;
        }
        let service = OpenServiceW(manager, windows_sys::w!("Wintun"), SERVICE_QUERY_STATUS);
        CloseServiceHandle(manager);
        if service.is_null() {
            return false;
        }
        let mut status = SERVICE_STATUS::default();
        let ok = QueryServiceStatus(service, &mut status);
        CloseServiceHandle(service);
        ok != 0 && status.dwServiceType == SERVICE_KERNEL_DRIVER
    }
}
unsafe fn name(s: *const u16) -> String {
    if s.is_null() {
        return String::new();
    }
    // SAFETY: only called for NUL-terminated strings in the live API buffer.
    unsafe {
        let mut len = 0;
        while len < 1024 && *s.add(len) != 0 {
            len += 1
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(s, len))
    }
}
unsafe fn ip(sa: SOCKET_ADDRESS) -> Option<Ipv4Addr> {
    // SAFETY: the OS owns the linked list in the aligned buffer, and the
    // length and family are checked before reading the IPv4 union.
    unsafe {
        if sa.lpSockaddr.is_null()
            || sa.iSockaddrLength < size_of::<SOCKADDR_IN>() as i32
            || (*sa.lpSockaddr).sa_family != AF_INET
        {
            return None;
        }
        Some(Ipv4Addr::from(
            (*sa.lpSockaddr.cast::<SOCKADDR_IN>())
                .sin_addr
                .S_un
                .S_addr
                .to_ne_bytes(),
        ))
    }
}
fn adapters() -> Result<(Vec<Device>, Vec<Ipv4Addr>)> {
    let mut bytes = 16u32 * 1024;
    for _ in 0..3 {
        if bytes == 0 || bytes > 16 * 1024 * 1024 {
            return Err(BUSY);
        }
        let mut buf = vec![0u64; (bytes as usize).div_ceil(8)];
        let mut first = buf.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        // SAFETY: LUID aligns to 8 bytes. The GetAdaptersAddresses linked
        // lists and strings stay valid until buf is dropped. Read only.
        unsafe {
            let rc = GetAdaptersAddresses(
                AF_UNSPEC as u32,
                GAA_FLAG_INCLUDE_ALL_INTERFACES,
                null(),
                first,
                &mut bytes,
            );
            if rc == ERROR_BUFFER_OVERFLOW {
                continue;
            }
            if rc != 0 {
                return Err(BUSY);
            }
            let mut devices = Vec::new();
            let mut dns = Vec::new();
            while let Some(entry) = first.as_ref() {
                let mut addresses = Vec::new();
                let mut a = entry.FirstUnicastAddress;
                while let Some(sa) = a.as_ref() {
                    if let Some(v) = ip(sa.Address) {
                        addresses.push(v)
                    }
                    a = sa.Next;
                }
                let mut d = entry.FirstDnsServerAddress;
                while let Some(sa) = d.as_ref() {
                    if let Some(v) = ip(sa.Address) {
                        dns.push(v)
                    }
                    d = sa.Next;
                }
                devices.push(Device {
                    name: name(entry.FriendlyName),
                    description: name(entry.Description),
                    luid: entry.Luid.Value,
                    addresses,
                    tunnel: matches!(entry.IfType, IF_TYPE_TUNNEL | IF_TYPE_PPP)
                        && entry.OperStatus
                            == windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp,
                });
                first = entry.Next;
            }
            return Ok((devices, dns));
        }
    }
    Err(BUSY)
}
fn sock(ip: Ipv4Addr) -> SOCKADDR_INET {
    SOCKADDR_INET {
        Ipv4: SOCKADDR_IN {
            sin_family: AF_INET,
            sin_addr: IN_ADDR {
                S_un: IN_ADDR_0 {
                    S_addr: u32::from_ne_bytes(ip.octets()),
                },
            },
            ..Default::default()
        },
    }
}
fn read_route(row: &MIB_IPFORWARD_ROW2) -> Route {
    // SAFETY: input is from the AF_INET table or an initialized IPv4 row.
    unsafe {
        Route {
            destination: Ipv4Addr::from(
                row.DestinationPrefix
                    .Prefix
                    .Ipv4
                    .sin_addr
                    .S_un
                    .S_addr
                    .to_ne_bytes(),
            ),
            prefix: row.DestinationPrefix.PrefixLength,
            luid: row.InterfaceLuid.Value,
            metric: row.Metric,
            managed: row.Protocol == MIB_IPPROTO_NETMGMT
                && row.NextHop.si_family == AF_INET
                && row.NextHop.Ipv4.sin_addr.S_un.S_addr == 0
                && !row.Publish
                && !row.Immortal,
        }
    }
}
fn routes() -> Result<Vec<Route>> {
    // SAFETY: the OS allocates the flexible array. Table has repr(C)
    // alignment, NumEntries is the row count, and the pointer is freed once.
    unsafe {
        let mut table = null_mut();
        if GetIpForwardTable2(AF_INET, &mut table) != 0 || table.is_null() {
            return Err(BUSY);
        }
        let len = (*table).NumEntries as usize;
        let rows = std::slice::from_raw_parts(
            std::ptr::addr_of!((*table).Table).cast::<MIB_IPFORWARD_ROW2>(),
            len,
        );
        let result = rows.iter().map(read_route).collect();
        FreeMibTable(table.cast());
        Ok(result)
    }
}
fn row(r: Route) -> Result<MIB_IPFORWARD_ROW2> {
    if !r.managed
        || r.luid == 0
        || !public_ip(r.destination.into())
        || r.prefix != 32
        || !(12000..=15999).contains(&r.metric)
    {
        return Err(FOREIGN);
    }
    let mut row = MIB_IPFORWARD_ROW2::default();
    // SAFETY: pointer is to a properly aligned, initialized local row.
    unsafe { InitializeIpForwardEntry(&mut row) }
    row.InterfaceLuid = NET_LUID_LH { Value: r.luid };
    row.DestinationPrefix = IP_ADDRESS_PREFIX {
        Prefix: sock(r.destination),
        PrefixLength: 32,
    };
    row.NextHop = sock(Ipv4Addr::UNSPECIFIED);
    row.Protocol = MIB_IPPROTO_NETMGMT;
    row.Metric = r.metric;
    row.Immortal = false;
    row.Publish = false;
    Ok(row)
}
impl Probe for Windows {
    fn inventory(&self) -> Result<Inventory> {
        let (devices, dns) = adapters()?;
        Ok(Inventory {
            devices,
            dns,
            elevated: elevated()?,
            driver: driver_installed(),
            routes: routes()?,
        })
    }
    fn wait_for(&self, alias: &str) -> Result<u64> {
        for _ in 0..40 {
            if let Some(d) = adapters()?
                .0
                .into_iter()
                .find(|d| d.name == alias && d.addresses.contains(&ADDRESS))
            {
                return Ok(d.luid);
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        Err(BUSY)
    }
    fn add(&self, r: Route) -> Result<()> {
        let mut entry = row(r)?;
        // SAFETY: Create refuses an existing row. Never upsert. Read back
        // the precise LUID, destination, next hop, protocol and random metric.
        unsafe {
            if CreateIpForwardEntry2(&entry) != 0
                || GetIpForwardEntry2(&mut entry) != 0
                || read_route(&entry) != r
            {
                return Err(BUSY);
            }
        }
        Ok(())
    }
    fn remove(&self, r: Route) -> Result<()> {
        let mut entry = row(r)?;
        // SAFETY: only the authenticated lease's re-checked on-link /32.
        unsafe {
            if GetIpForwardEntry2(&mut entry) != 0 || read_route(&entry) != r {
                return Err(FOREIGN);
            }
            if DeleteIpForwardEntry2(&entry) != 0 {
                return Err(BUSY);
            }
        }
        Ok(())
    }
    fn clear_address(&self, luid: u64) -> Result<()> {
        let mut entry = MIB_UNICASTIPADDRESS_ROW::default();
        // SAFETY: the lease has been authenticated and matched by alias,
        // LUID and IP. Only our fixed /30 address can be removed.
        unsafe {
            InitializeUnicastIpAddressEntry(&mut entry);
            entry.InterfaceLuid = NET_LUID_LH { Value: luid };
            entry.Address = sock(ADDRESS);
            if GetUnicastIpAddressEntry(&mut entry) != 0 || entry.OnLinkPrefixLength != 30 {
                return Err(FOREIGN);
            }
            if DeleteUnicastIpAddressEntry(&entry) != 0 {
                return Err(BUSY);
            }
        }
        Ok(())
    }
}
