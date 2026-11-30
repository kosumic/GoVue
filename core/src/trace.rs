use std::ffi::CStr;

// Android's NDK atrace API feeds the same Perfetto recording as android.os.Trace.
// Nothing is written unless the recorder has enabled this app's trace category.
#[cfg(target_os = "android")]
#[link(name = "android")]
unsafe extern "C" {
    fn ATrace_isEnabled() -> bool;
    fn ATrace_beginSection(name: *const std::ffi::c_char);
    fn ATrace_endSection();
}

/// A synchronous trace section. Keep it on one thread and never across an await.
/// On other platforms this is a no-op.
pub struct Section {
    #[cfg(target_os = "android")]
    active: bool,
    #[cfg(target_os = "android")]
    thread: std::marker::PhantomData<*mut ()>,
}

impl Section {
    /// Begins a section with a static label, without recording application data.
    pub fn begin(name: &'static CStr) -> Self {
        #[cfg(target_os = "android")]
        {
            // Static NUL-terminated labels have no page content or media URLs.
            // SAFETY: The Android NDK tracing query has no preconditions.
            let active = unsafe { ATrace_isEnabled() };
            if active {
                // SAFETY: The static CStr is a valid NUL-terminated label for this call.
                unsafe { ATrace_beginSection(name.as_ptr()) };
            }
            Self {
                active,
                thread: std::marker::PhantomData,
            }
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = name;
            Self {}
        }
    }
}

impl Drop for Section {
    fn drop(&mut self) {
        #[cfg(target_os = "android")]
        if self.active {
            // SAFETY: This guard began a section and cannot move to another thread.
            unsafe { ATrace_endSection() };
        }
    }
}
