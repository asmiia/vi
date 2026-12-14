
#[tauri::command]
pub fn list_fonts() -> Vec<String> {
  #[cfg(windows)]
  {
    use std::{collections::BTreeSet, os::windows::process::CommandExt, process::Command};
    let mut set = BTreeSet::new();
    for key in [r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts", r"HKCU\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts"] {
      let Ok(o) = Command::new("reg").args(["query", key]).creation_flags(0x0800_0000).output() else { continue };
      for line in String::from_utf8_lossy(&o.stdout).lines() {
        let Some((name, _)) = line.trim().split_once("    REG_") else { continue };

        let name = name.split(" & ").next().unwrap_or(name).split(" (").next().unwrap_or(name).trim();
        let fam = name.trim_end_matches(" Bold Italic").trim_end_matches(" Bold").trim_end_matches(" Italic").trim_end_matches(" Regular").trim_end_matches(" Light").trim_end_matches(" Semibold").trim();
        if !fam.is_empty() { set.insert(fam.to_string()); }
      }
    }
    set.into_iter().collect()
  }
  #[cfg(not(windows))]
  { vec![] }
}
