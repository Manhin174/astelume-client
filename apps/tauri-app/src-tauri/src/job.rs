//! A process is attached before sending it input. Closing our last handle
//! (including TerminateProcess of this application) closes its descendants too.
#[cfg(windows)]
pub struct Job(std::os::windows::io::OwnedHandle);
#[cfg(not(windows))]
pub struct Job;

impl Job {
    #[cfg(windows)]
    pub fn attach(child: &std::process::Child) -> std::io::Result<Self> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::JobObjects::*;
        // SAFETY: a new, unnamed job is solely owned by OwnedHandle. Windows copies
        // the repr(C) limits structure synchronously. Child remains open for this call.
        unsafe {
            let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if raw.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            let job = Self(OwnedHandle::from_raw_handle(raw));
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job.0.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(job.0.as_raw_handle(), child.as_raw_handle()) == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            Ok(job)
        }
    }
    #[cfg(not(windows))]
    pub fn attach(_child: &std::process::Child) -> std::io::Result<Self> {
        Ok(Self)
    }
}
