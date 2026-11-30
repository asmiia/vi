//! 10-band graphic equalizer for local playback: one peaking biquad per band (RBJ cookbook),
//! applied sample by sample inside the rodio pipeline. The web side (YouTube/SoundCloud) uses the same
//! centre frequencies and Q through Web Audio, see src/eq.ts.

use rodio::{Source, source::SeekError};
use std::{
  f32::consts::PI,
  sync::{
    Arc, Mutex,
    atomic::{AtomicU64, Ordering},
  },
  time::Duration,
};
use tauri::State;

pub const FREQS: [f32; 10] = [31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0];
const Q: f32 = 1.41;

#[derive(Clone, Default)]
pub struct EqParams {
  pub on: bool,
  pub preamp_db: f32,
  pub gains_db: [f32; 10],
}

#[derive(Default)]
pub struct EqShared {
  params: Mutex<EqParams>,
  version: AtomicU64,
}

impl EqShared {
  fn set(&self, p: EqParams) {
    *self.params.lock().unwrap() = p;
    self.version.fetch_add(1, Ordering::Release);
  }
}

/// Normalised (b0, b1, b2, a1, a2) of a peaking filter.
fn peaking(freq: f32, gain_db: f32, rate: f32) -> [f32; 5] {
  let a = 10f32.powf(gain_db / 40.0);
  let w = 2.0 * PI * freq.min(rate * 0.45) / rate;
  let alpha = w.sin() / (2.0 * Q);
  let a0 = 1.0 + alpha / a;
  [(1.0 + alpha * a) / a0, -2.0 * w.cos() / a0, (1.0 - alpha * a) / a0, -2.0 * w.cos() / a0, (1.0 - alpha / a) / a0]
}

pub struct EqSource<S: Source<Item = f32>> {
  inner: S,
  shared: Arc<EqShared>,
  seen: u64,
  on: bool,
  pre: f32,
  coefs: Vec<[f32; 5]>,     // only the bands that are actually moved
  state: Vec<Vec<[f32; 2]>>, // [channel][band] -> z1, z2
  channels: usize,
  ch: usize,
}

impl<S: Source<Item = f32>> EqSource<S> {
  pub fn new(inner: S, shared: Arc<EqShared>) -> Self {
    let channels = inner.channels().max(1) as usize;
    let mut s = Self { inner, shared, seen: u64::MAX, on: false, pre: 1.0, coefs: vec![], state: vec![], channels, ch: 0 };
    s.refresh();
    s
  }

  fn refresh(&mut self) {
    self.seen = self.shared.version.load(Ordering::Acquire);
    let p = self.shared.params.lock().unwrap().clone();
    let rate = self.inner.sample_rate() as f32;
    self.coefs = FREQS.iter().zip(p.gains_db).filter(|(_, g)| g.abs() > 0.05).map(|(f, g)| peaking(*f, g, rate)).collect();
    self.pre = 10f32.powf(p.preamp_db / 20.0);
    self.on = p.on && (!self.coefs.is_empty() || p.preamp_db.abs() > 0.05);
    self.state = vec![vec![[0.0; 2]; self.coefs.len()]; self.channels];
  }
}

impl<S: Source<Item = f32>> Iterator for EqSource<S> {
  type Item = f32;
  fn next(&mut self) -> Option<f32> {
    let mut x = self.inner.next()?;
    if self.shared.version.load(Ordering::Relaxed) != self.seen {
      self.refresh();
    }
    let ch = self.ch;
    self.ch = (self.ch + 1) % self.channels;
    if !self.on {
      return Some(x);
    }
    x *= self.pre;
    for (c, z) in self.coefs.iter().zip(self.state[ch].iter_mut()) {
      let y = c[0] * x + z[0]; // transposed direct form II
      z[0] = c[1] * x - c[3] * y + z[1];
      z[1] = c[2] * x - c[4] * y;
      x = y;
    }
    Some(x.clamp(-1.0, 1.0))
  }
}

impl<S: Source<Item = f32>> Source for EqSource<S> {
  fn current_frame_len(&self) -> Option<usize> {
    self.inner.current_frame_len()
  }
  fn channels(&self) -> u16 {
    self.inner.channels()
  }
  fn sample_rate(&self) -> u32 {
    self.inner.sample_rate()
  }
  fn total_duration(&self) -> Option<Duration> {
    self.inner.total_duration()
  }
  fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
    self.state.iter_mut().flatten().for_each(|z| *z = [0.0; 2]);
    self.inner.try_seek(pos)
  }
}

/// Called by the frontend whenever the equalizer changes.
#[tauri::command]
pub fn eq_set(audio: State<crate::local::Audio>, on: bool, preamp: f32, gains: Vec<f32>) -> Result<(), String> {
  let gains_db: [f32; 10] = gains.try_into().map_err(|_| "need 10 bands".to_string())?;
  audio.eq.set(EqParams { on, preamp_db: preamp.clamp(-12.0, 12.0), gains_db: gains_db.map(|g| g.clamp(-12.0, 12.0)) });
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use rodio::buffer::SamplesBuffer;

  fn tone(freq: f32, rate: u32, secs: f32) -> Vec<f32> {
    (0..(rate as f32 * secs) as usize).map(|i| 0.1 * (2.0 * PI * freq * i as f32 / rate as f32).sin()).collect()
  }
  fn rms(v: &[f32]) -> f32 {
    (v.iter().map(|x| x * x).sum::<f32>() / v.len() as f32).sqrt()
  }
  fn run(gains: [f32; 10], on: bool, samples: Vec<f32>) -> Vec<f32> {
    let shared = Arc::new(EqShared::default());
    shared.set(EqParams { on, preamp_db: 0.0, gains_db: gains });
    EqSource::new(SamplesBuffer::new(1, 44100, samples), shared).collect()
  }

  #[test]
  fn flat_and_off_are_transparent() {
    let input = tone(440.0, 44100, 0.2);
    assert_eq!(run([0.0; 10], true, input.clone()), input);
    let mut g = [0.0; 10];
    g[5] = 12.0;
    assert_eq!(run(g, false, input.clone()), input);
  }

  #[test]
  fn boosting_a_band_boosts_that_frequency_by_the_set_gain() {
    let input = tone(1000.0, 44100, 1.0);
    let mut g = [0.0; 10];
    g[5] = 12.0; // the 1 kHz band
    let out = run(g, true, input.clone());
    let db = 20.0 * (rms(&out[22050..]) / rms(&input[22050..])).log10();
    assert!((db - 12.0).abs() < 0.5, "got {db} dB");
    // and a tone far away from the band is barely touched
    let far = tone(100.0, 44100, 1.0);
    let db_far = 20.0 * (rms(&run(g, true, far.clone())[22050..]) / rms(&far[22050..])).log10();
    assert!(db_far.abs() < 1.0, "got {db_far} dB");
  }
}
