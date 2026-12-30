//! Launch-on-startup management (explicitly disabled by default).

#[cfg(windows)]
pub fn is_launch_on_startup_enabled() -> Result<bool, String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok(run_key) = hkcu.open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Run") else {
        return Ok(false);
    };
    let val: Result<String, _> = run_key.get_value("DropLink");
    Ok(val.is_ok())
}

#[cfg(not(windows))]
pub fn is_launch_on_startup_enabled() -> Result<bool, String> {
    Ok(false)
}

#[cfg(windows)]
pub fn set_launch_on_startup(enabled: bool) -> Result<bool, String> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_WRITE};
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (run_key, _) = hkcu
        .create_subkey_with_flags(
            r"Software\Microsoft\Windows\CurrentVersion\Run",
            KEY_WRITE,
        )
        .map_err(|e| format!("Failed to open HKCU Run key: {e}"))?;

    if enabled {
        let exe = std::env::current_exe().map_err(|e| format!("Executable path error: {e}"))?;
        run_key
            .set_value("DropLink", &format!("\"{}\"", exe.display()))
            .map_err(|e| format!("Failed to enable startup: {e}"))?;
    } else {
        let _ = run_key.delete_value("DropLink");
    }
    Ok(enabled)
}

#[cfg(not(windows))]
pub fn set_launch_on_startup(enabled: bool) -> Result<bool, String> {
    let _ = enabled;
    Ok(false)
}
