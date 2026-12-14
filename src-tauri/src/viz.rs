

use std::sync::{mpsc, Mutex};
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
pub struct Loopback(Mutex<Option<mpsc::Sender<()>>>);

const N: usize = 2048;

fn fft(re: &mut [f32], im: &mut [f32]) {
  let n = re.len();
  let mut j = 0;
  for i in 1..n {
    let mut bit = n >> 1;
    while j & bit != 0 { j ^= bit; bit >>= 1; }
    j ^= bit;
    if i < j { re.swap(i, j); im.swap(i, j); }
  }
  let mut len = 2;
  while len <= n {
    let ang = -2.0 * std::f32::consts::PI / len as f32;
    let (wr, wi) = (ang.cos(), ang.sin());
    for s in (0..n).step_by(len) {
      let (mut cr, mut ci) = (1.0f32, 0.0f32);
      for k in 0..len / 2 {
        let (a, b) = (s + k, s + k + len / 2);
        let (tr, ti) = (re[b] * cr - im[b] * ci, re[b] * ci + im[b] * cr);
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        let nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
    len <<= 1;
  }
}

struct Analyzer { buf: Vec<f32>, prev: Vec<f32>, win: Vec<f32>, app: AppHandle, sr: u32 }

impl Analyzer {
  fn new(app: AppHandle, sr: u32) -> Self {
    let win = (0..N).map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (N - 1) as f32).cos()).collect();
    Analyzer { buf: Vec::with_capacity(N * 2), prev: vec![0.0; N / 2], win, app, sr }
  }
  fn push(&mut self, mono: impl Iterator<Item = f32>) {
    use base64::Engine;
    self.buf.extend(mono);
    while self.buf.len() >= N {
      let mut re: Vec<f32> = self.buf[..N].iter().zip(&self.win).map(|(s, w)| s * w).collect();
      let mut im = vec![0.0f32; N];
      fft(&mut re, &mut im);
      let bytes: Vec<u8> = (0..N / 2).map(|k| {
        let m = (re[k] * re[k] + im[k] * im[k]).sqrt() / N as f32;
        let sm = 0.35 * self.prev[k] + 0.65 * m;
        self.prev[k] = sm;
        let db = 20.0 * sm.max(1e-9).log10();
        (((db + 100.0) / 70.0).clamp(0.0, 1.0) * 255.0) as u8
      }).collect();
      let _ = self.app.emit("viz-fft", serde_json::json!({ "sr": self.sr, "d": base64::engine::general_purpose::STANDARD.encode(bytes) }));
      self.buf.drain(..N / 2);
    }
    if self.buf.len() > N * 4 { self.buf.clear(); }
  }
}

#[tauri::command]
pub fn viz_start(app: AppHandle, st: State<Loopback>) -> Result<(), String> {
  let mut g = st.0.lock().map_err(|e| e.to_string())?;
  if g.is_some() { return Ok(()); }
  #[cfg(not(windows))]
  { let _ = app; return Err("only on Windows".into()); }
  #[cfg(windows)]
  {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    std::thread::spawn(move || {
      let built = (|| -> Result<cpal::Stream, String> {
        let dev = cpal::default_host().default_output_device().ok_or("no sound output")?;
        let cfg = dev.default_output_config().map_err(|e| e.to_string())?;
        let ch = cfg.channels() as usize;
        let mut an = Analyzer::new(app, cfg.sample_rate().0);
        let err = |e| log::warn!("loopback: {e}");

        match cfg.sample_format() {
          cpal::SampleFormat::F32 => dev.build_input_stream(&cfg.into(), move |d: &[f32], _| an.push(d.chunks(ch).map(|c| c.iter().sum::<f32>() / ch as f32)), err, None),
          cpal::SampleFormat::I16 => dev.build_input_stream(&cfg.into(), move |d: &[i16], _| an.push(d.chunks(ch).map(|c| c.iter().map(|&x| x as f32 / 32768.0).sum::<f32>() / ch as f32)), err, None),
          f => return Err(format!("unsupported sample format {f:?}")),
        }.map_err(|e| e.to_string())
      })();
      match built {
        Ok(stream) => match stream.play() {
          Ok(()) => { let _ = ready_tx.send(Ok(())); let _ = stop_rx.recv(); drop(stream); }
          Err(e) => { let _ = ready_tx.send(Err(e.to_string())); }
        },
        Err(e) => { let _ = ready_tx.send(Err(e)); }
      }
    });
    ready_rx.recv().map_err(|e| e.to_string())??;
    *g = Some(stop_tx);
    Ok(())
  }
}

#[tauri::command]
pub fn viz_stop(st: State<Loopback>) {
  if let Ok(mut g) = st.0.lock() {
    if let Some(tx) = g.take() { let _ = tx.send(()); }
  }
}
