//! Dedicated, short-lived thread per physical shortcut. UI Automation reads
//! only selected text, never the Clipboard. Pixels are copied once, after drag.
use super::{Action, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::{Dwm::DwmFlush, Gdi::*},
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        Input::KeyboardAndMouse::{ReleaseCapture, SetCapture, VK_ESCAPE},
        WindowsAndMessaging::*,
    },
};

const FAILED: &str = "无法截取此区域，请重新选择较小区域";
const UNAVAILABLE: &str = "当前应用未提供可读取的选中文字，请手动复制到工作台";

fn selected_text() -> Result<String> {
    use ::windows::Win32::{System::Com::*, UI::Accessibility::*};
    // SAFETY: this fresh thread owns a COM apartment. All interfaces are
    // dropped before CoUninitialize. No patterns are requested on passwords.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .map_err(|_| UNAVAILABLE)?;
        let read = || -> ::windows::core::Result<String> {
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
            let element = automation.GetFocusedElement()?;
            if element.CurrentIsPassword()?.as_bool() {
                return Ok(String::new());
            }
            let text: IUIAutomationTextPattern = element.GetCurrentPatternAs(UIA_TextPatternId)?;
            let ranges = text.GetSelection()?;
            if ranges.Length()? != 1 {
                return Ok(String::new());
            }
            Ok(ranges.GetElement(0)?.GetText(32001)?.to_string())
        };
        let result = read();
        CoUninitialize();
        result
            .ok()
            .filter(|s| !s.trim().is_empty() && s.chars().count() <= 32000)
            .ok_or(UNAVAILABLE)
    }
}
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

// Class and owner live only for this thread's popup/message loop.
struct Popup {
    hwnd: HWND,
    class: Vec<u16>,
}
impl Drop for Popup {
    fn drop(&mut self) {
        // SAFETY: both handles were created on this thread.
        unsafe {
            DestroyWindow(self.hwnd);
            UnregisterClassW(self.class.as_ptr(), GetModuleHandleW(null()));
        }
    }
}
impl Popup {
    fn new(rect: RECT) -> Result<Self> {
        let class = wide(&format!("Astelume-{}", uuid::Uuid::new_v4()));
        // SAFETY: pointers refer to null-terminated strings and a Win32 default
        // callback. No application pointers are retained by the window.
        unsafe {
            let instance = GetModuleHandleW(null());
            let wc = WNDCLASSW {
                lpfnWndProc: Some(DefWindowProcW),
                hInstance: instance,
                hCursor: LoadCursorW(null_mut(), IDC_CROSS),
                lpszClassName: class.as_ptr(),
                ..Default::default()
            };
            if RegisterClassW(&wc) == 0 {
                return Err(FAILED);
            }
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_LAYERED,
                class.as_ptr(),
                wide("Astelume").as_ptr(),
                WS_POPUP,
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                null_mut(),
                null_mut(),
                instance,
                null(),
            );
            if hwnd.is_null() {
                UnregisterClassW(class.as_ptr(), instance);
                return Err(FAILED);
            }
            Ok(Self { hwnd, class })
        }
    }
}

pub(super) fn selection() -> Result<Option<Action>> {
    let text = selected_text()?;
    let owner = Popup::new(RECT::default())?;
    // SAFETY: menu, cursor position and hidden owner are local to this thread.
    let choice = unsafe {
        let mut point = POINT::default();
        if GetCursorPos(&mut point) == 0 {
            return Err(UNAVAILABLE);
        }
        let menu = CreatePopupMenu();
        if menu.is_null() {
            return Err(UNAVAILABLE);
        }
        for (i, label) in ["翻译", "解释", "润色", "转入工作台追问"]
            .iter()
            .enumerate()
        {
            AppendMenuW(menu, MF_STRING, i + 1, wide(label).as_ptr());
        }
        ShowWindow(owner.hwnd, SW_SHOW);
        SetForegroundWindow(owner.hwnd);
        let choice = TrackPopupMenu(
            menu,
            TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
            point.x,
            point.y,
            0,
            owner.hwnd,
            null(),
        );
        DestroyMenu(menu);
        choice
    };
    let action = match choice {
        1 => "translate",
        2 => "explain",
        3 => "polish",
        4 => "continue",
        _ => return Ok(None),
    };
    Ok(Some(Action::Selection { action, text }))
}
fn bounds(a: POINT, b: POINT) -> RECT {
    RECT {
        left: a.x.min(b.x),
        right: a.x.max(b.x),
        top: a.y.min(b.y),
        bottom: a.y.max(b.y),
    }
}
fn choose() -> Result<Option<RECT>> {
    // SAFETY: the overlay owns the message queue. Nothing is captured until
    // left-button release. Esc, right click, timeout or focus loss cancels.
    unsafe {
        let left = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let top = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let height = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        let overlay = Popup::new(RECT {
            left,
            top,
            right: left + width,
            bottom: top + height,
        })?;
        let hwnd = overlay.hwnd;
        let key = 0x00010203;
        if SetLayeredWindowAttributes(hwnd, key, 108, LWA_ALPHA | LWA_COLORKEY) == 0
            || SetTimer(hwnd, 1, 60000, None) == 0
        {
            return Err(FAILED);
        }
        ShowWindow(hwnd, SW_SHOW);
        SetForegroundWindow(hwnd);
        let mut msg = MSG::default();
        let mut start = None;
        let mut end = POINT::default();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            if GetForegroundWindow() != hwnd {
                break;
            }
            match msg.message {
                WM_TIMER | WM_RBUTTONDOWN | WM_CLOSE | WM_CANCELMODE => break,
                WM_KEYDOWN if msg.wParam == VK_ESCAPE as usize => break,
                WM_LBUTTONDOWN | WM_MOUSEMOVE | WM_LBUTTONUP => {
                    if GetCursorPos(&mut end) == 0 {
                        break;
                    }
                    end.x = (end.x - left).clamp(0, width);
                    end.y = (end.y - top).clamp(0, height);
                    if msg.message == WM_LBUTTONDOWN {
                        SetCapture(hwnd);
                        start = Some(end)
                    }
                    if let Some(first) = start {
                        if msg.message == WM_LBUTTONUP {
                            ReleaseCapture();
                            let mut rect = bounds(first, end);
                            if rect.left == rect.right || rect.top == rect.bottom {
                                break;
                            }
                            OffsetRect(&mut rect, left, top);
                            return Ok(Some(rect));
                        }
                        InvalidateRect(hwnd, null(), 0);
                    }
                }
                WM_PAINT => {
                    let mut ps = PAINTSTRUCT::default();
                    let dc = BeginPaint(hwnd, &mut ps);
                    let shade = CreateSolidBrush(0x00291C16);
                    FillRect(
                        dc,
                        &RECT {
                            left: 0,
                            top: 0,
                            right: width,
                            bottom: height,
                        },
                        shade,
                    );
                    DeleteObject(shade);
                    if let Some(first) = start {
                        let clear = CreateSolidBrush(key);
                        let rect = bounds(first, end);
                        FillRect(dc, &rect, clear);
                        DeleteObject(clear);
                        FrameRect(dc, &rect, GetStockObject(WHITE_BRUSH));
                    } else {
                        SetBkMode(dc, TRANSPARENT as i32);
                        SetTextColor(dc, 0x00ffffff);
                        DrawTextW(
                            dc,
                            wide("拖动框选截图  ·  Esc 取消").as_ptr(),
                            -1,
                            &mut RECT {
                                left: 0,
                                top: 0,
                                right: width,
                                bottom: height,
                            },
                            DT_CENTER | DT_VCENTER | DT_SINGLELINE,
                        );
                    }
                    EndPaint(hwnd, &ps);
                }
                _ => {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        }
    }
    Ok(None)
}
fn pixels(rect: RECT) -> Result<(u32, u32, Vec<u8>)> {
    let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
    if width <= 0 || height <= 0 || i64::from(width) * i64::from(height) > 16_000_000 {
        return Err(FAILED);
    }
    // SAFETY: the new top-down, tightly packed 32-bit DIB is selected only into
    // our memory DC, flushed and copied before either object is destroyed.
    unsafe {
        DwmFlush();
        let screen = GetDC(null_mut());
        if screen.is_null() {
            return Err(FAILED);
        }
        let dc = CreateCompatibleDC(screen);
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = null_mut();
        let bitmap = CreateDIBSection(screen, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        let mut data = None;
        if !bitmap.is_null() && !dc.is_null() && !bits.is_null() {
            let old = SelectObject(dc, bitmap);
            if !old.is_null()
                && BitBlt(
                    dc, 0, 0, width, height, screen, rect.left, rect.top, SRCCOPY,
                ) != 0
                && GdiFlush() != 0
            {
                let slice =
                    std::slice::from_raw_parts(bits as *const u8, (width * height * 4) as usize);
                data = Some(
                    slice
                        .as_chunks::<4>()
                        .0
                        .iter()
                        .flat_map(|b| [b[2], b[1], b[0]])
                        .collect(),
                );
            }
            SelectObject(dc, old);
        }
        DeleteDC(dc);
        DeleteObject(bitmap);
        ReleaseDC(null_mut(), screen);
        Ok((width as u32, height as u32, data.ok_or(FAILED)?))
    }
}
fn png_image(width: u32, height: u32, data: &[u8]) -> Result<String> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|_| FAILED)?;
        writer.write_image_data(data).map_err(|_| FAILED)?;
        writer.finish().map_err(|_| FAILED)?;
    }
    if out.len() > 5 * 1024 * 1024 {
        return Err("截图超过 5 MiB，请缩小框选范围");
    }
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(out)))
}
pub(super) fn region() -> Result<Option<Action>> {
    let Some(rect) = choose()? else {
        return Ok(None);
    };
    let (w, h, data) = pixels(rect)?;
    Ok(Some(Action::Screenshot {
        image: png_image(w, h, &data)?,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn region_can_cross_zero_and_synthetic_pixels_encode_only_in_memory() {
        let rect = bounds(POINT { x: 203, y: 44 }, POINT { x: -35, y: 30 });
        assert_eq!(
            (rect.left, rect.top, rect.right, rect.bottom),
            (-35, 30, 203, 44)
        );
        assert!(pixels(RECT::default()).is_err());
        assert!(png_image(1, 1, &[30, 99, 213])
            .unwrap()
            .starts_with("data:image/png;base64,iVBOR"));
    }
}
