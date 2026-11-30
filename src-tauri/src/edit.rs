//! The audio editor: draw a file's waveform and save a chosen part of it as a new WAV (the original file is never touched).
use serde::Serialize;
use std::path::{Path, PathBuf};

const MAX_SAMPLES: usize = 90_000_000; // about 17 minutes of stereo at 44.1 kHz

#[derive(Serialize)]
pub struct Wave {
  peaks: Vec<f32>,
  duration_ms: u64,
}

struct Pcm {
  samples: Vec<i16>,
  channels: u16,
  rate: u32,
}

fn check(path: &str) -> Result<PathBuf, String> {
  let p = PathBuf::from(path);
  let ok_ext = p.extension().and_then(|e| e.to_str()).map(|e| matches!(e.to_ascii_lowercase().as_str(), "mp3" | "m4a" | "aac" | "mp4" | "flac" | "wav" | "ogg")).unwrap_or(false);
  if !p.is_file() || !ok_ext {
    return Err("pick an audio file (mp3, m4a, aac, flac, wav or ogg)".into());
  }
  Ok(p)
}

/// Decodes the whole file. The audio library panics on files it cannot open, so that is caught and reported instead.
fn decode(p: &Path) -> Result<Pcm, String> {
  use rodio::Source;
  let p = p.to_path_buf();
  std::panic::catch_unwind(move || -> Result<Pcm, String> {
    let f = std::fs::File::open(&p).map_err(|e| e.to_string())?;
    let d = rodio::Decoder::new(std::io::BufReader::new(f)).map_err(|e| format!("Vi cannot read this file: {e}"))?;
    let (channels, rate) = (d.channels(), d.sample_rate());
    let mut samples = Vec::new();
    for s in d {
      samples.push(s);
      if samples.len() > MAX_SAMPLES {
        return Err("this file is too long to edit (the limit is about 17 minutes)".into());
      }
    }
    if samples.is_empty() {
      return Err("this file has no sound".into());
    }
    Ok(Pcm { samples, channels, rate })
  })
  .map_err(|_| "Vi cannot read this file".to_string())?
}

fn duration_ms(p: &Pcm) -> u64 {
  (p.samples.len() as u64 / p.channels.max(1) as u64) * 1000 / p.rate.max(1) as u64
}

fn peaks_of(p: &Pcm, buckets: usize) -> Vec<f32> {
  let frames = p.samples.len() / p.channels.max(1) as usize;
  let per = (frames / buckets.max(1)).max(1);
  (0..buckets)
    .map(|b| {
      let (a, z) = (b * per, ((b + 1) * per).min(frames));
      (a..z).map(|f| p.samples[f * p.channels as usize..(f + 1) * p.channels as usize].iter().map(|s| (*s as f32 / 32768.0).abs()).fold(0.0, f32::max)).fold(0.0, f32::max)
    })
    .collect()
}

fn write_wav(path: &Path, samples: &[i16], channels: u16, rate: u32) -> Result<(), String> {
  use std::io::Write;
  let data_len = (samples.len() * 2) as u32;
  let mut f = std::io::BufWriter::new(std::fs::File::create(path).map_err(|e| e.to_string())?);
  let w = |f: &mut std::io::BufWriter<std::fs::File>, b: &[u8]| f.write_all(b).map_err(|e| e.to_string());
  w(&mut f, b"RIFF")?;
  w(&mut f, &(36 + data_len).to_le_bytes())?;
  w(&mut f, b"WAVEfmt ")?;
  w(&mut f, &16u32.to_le_bytes())?;
  w(&mut f, &1u16.to_le_bytes())?; // PCM
  w(&mut f, &channels.to_le_bytes())?;
  w(&mut f, &rate.to_le_bytes())?;
  w(&mut f, &(rate * channels as u32 * 2).to_le_bytes())?;
  w(&mut f, &(channels * 2).to_le_bytes())?;
  w(&mut f, &16u16.to_le_bytes())?;
  w(&mut f, b"data")?;
  w(&mut f, &data_len.to_le_bytes())?;
  for s in samples {
    w(&mut f, &s.to_le_bytes())?;
  }
  f.flush().map_err(|e| e.to_string())
}

fn export(p: &Path, start_ms: u64, end_ms: u64) -> Result<PathBuf, String> {
  let pcm = decode(p)?;
  let total = duration_ms(&pcm);
  let (a, z) = (start_ms.min(total), end_ms.min(total));
  if z <= a + 50 {
    return Err("select a part of the song first".into());
  }
  let ch = pcm.channels as usize;
  let fa = (a * pcm.rate as u64 / 1000) as usize * ch;
  let fz = ((z * pcm.rate as u64 / 1000) as usize * ch).min(pcm.samples.len());
  let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("clip");
  let out = crate::dl::free_path(p.parent().unwrap_or(Path::new(".")), &format!("{stem} (clip)"), "wav");
  write_wav(&out, &pcm.samples[fa..fz], pcm.channels, pcm.rate)?;
  Ok(out)
}

#[tauri::command]
pub async fn wave_peaks(path: String, buckets: Option<usize>) -> Result<Wave, String> {
  let p = check(&path)?;
  tauri::async_runtime::spawn_blocking(move || {
    let pcm = decode(&p)?;
    Ok(Wave { peaks: peaks_of(&pcm, buckets.unwrap_or(600).clamp(50, 2000)), duration_ms: duration_ms(&pcm) })
  })
  .await
  .map_err(|e| e.to_string())?
}

/// Saves `start_ms..end_ms` of the file as `<name> (clip).wav` next to it. Returns the new file's path.
#[tauri::command]
pub async fn export_region(path: String, start_ms: u64, end_ms: u64) -> Result<String, String> {
  let p = check(&path)?;
  tauri::async_runtime::spawn_blocking(move || export(&p, start_ms, end_ms).map(|o| o.to_string_lossy().into_owned())).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
  use super::*;

  fn tone(path: &Path, secs: u32, rate: u32) {
    let samples: Vec<i16> = (0..secs * rate).flat_map(|i| { let v = ((i as f32 * 440.0 * std::f32::consts::TAU / rate as f32).sin() * 12000.0) as i16; [v, v] }).collect();
    write_wav(path, &samples, 2, rate).unwrap();
  }

  #[test]
  fn peaks_and_clip_of_a_wav() {
    let d = std::env::temp_dir().join(format!("vi-edit-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    let f = d.join("tone.wav");
    tone(&f, 3, 22050);
    let pcm = decode(&f).unwrap();
    assert_eq!((pcm.channels, pcm.rate), (2, 22050));
    assert!((duration_ms(&pcm) as i64 - 3000).abs() < 20);
    let pk = peaks_of(&pcm, 100);
    assert_eq!(pk.len(), 100);
    assert!(pk.iter().all(|p| *p > 0.3 && *p < 0.4)); // a steady tone: 12000 / 32768
    let out = export(&f, 500, 1500).unwrap();
    assert!(out.to_string_lossy().ends_with("tone (clip).wav"));
    let clip = decode(&out).unwrap();
    assert!((duration_ms(&clip) as i64 - 1000).abs() < 20, "clip is {} ms", duration_ms(&clip));
    assert!(export(&f, 2000, 2010).is_err());
    assert!(check(d.join("nope.mp3").to_str().unwrap()).is_err());
    assert!(check(d.join("tone.txt").to_str().unwrap()).is_err());
    let _ = std::fs::remove_dir_all(&d);
  }
}
