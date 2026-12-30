//! Mix do áudio da exportação.
//!
//! Lê cada clip aos poucos (um ffmpeg por clip, só enquanto ele toca) e grava o WAV
//! bloco a bloco. A memória usada não depende da duração do projeto. Antes o mix era
//! feito no WebView, que guardava tudo descomprimido e caía em projetos longos.

use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdout, Stdio};

use serde::Deserialize;
use tauri::ipc::Channel;

use crate::process;

/// Distância entre os pontos de `gain` e `speed_map`.
const CURVE_STEP_S: f64 = 0.01;
const CHANNELS: usize = 2;
/// Largura das faixas do equalizador. O mesmo EQ_Q do equalizer.ts.
const EQ_Q: f64 = std::f64::consts::SQRT_2;

#[derive(Deserialize, Clone)]
pub struct EqBand {
    frequency: f64,
    /// Em dB.
    gain: f64,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MixClip {
    path: String,
    /// Posição na timeline.
    start: f64,
    duration: f64,
    /// Ponto do arquivo em que o clip começa.
    asset_start: f64,
    /// Volume linear a cada 10 ms. Um valor só = volume constante.
    gain: Vec<f32>,
    /// Tempo no arquivo (a partir de `asset_start`) a cada 10 ms, se a velocidade não for 1.
    speed_map: Option<Vec<f64>>,
    pitch_semitones: f64,
    microphone: bool,
    /// Faixas do equalizador com ganho diferente de zero.
    #[serde(default)]
    eq: Vec<EqBand>,
}

/// Valor da curva no instante `t`, ligando os pontos por retas.
fn curve_at<T: Copy + Into<f64>>(curve: &[T], t: f64) -> f64 {
    let position = (t / CURVE_STEP_S).max(0.0);
    let index = position as usize;
    match (curve.get(index), curve.get(index + 1)) {
        (Some(&a), Some(&b)) => {
            let (a, b) = (a.into(), b.into());
            a + (b - a) * (position - index as f64)
        }
        _ => curve.last().map_or(1.0, |&last| last.into()),
    }
}

/// Filtro com as mesmas fórmulas do BiquadFilterNode do navegador, usado na preview.
struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    /// Por canal: x1, x2, y1, y2.
    state: [[f64; 4]; CHANNELS],
}

impl Biquad {
    /// Uma faixa do equalizador ("peaking").
    fn eq_band(band: &EqBand, sample_rate: u32) -> Self {
        let w = 2.0 * std::f64::consts::PI * band.frequency / sample_rate as f64;
        let alpha = w.sin() / (2.0 * EQ_Q);
        let a = 10f64.powf(band.gain / 40.0);
        let a0 = 1.0 + alpha / a;
        Self {
            b0: (1.0 + alpha * a) / a0,
            b1: -2.0 * w.cos() / a0,
            b2: (1.0 - alpha * a) / a0,
            a1: -2.0 * w.cos() / a0,
            a2: (1.0 - alpha / a) / a0,
            state: [[0.0; 4]; CHANNELS],
        }
    }

    /// Passa-banda de 1500 Hz, Q 0,8.
    fn microphone(sample_rate: u32) -> Self {
        let w = 2.0 * std::f64::consts::PI * 1500.0 / sample_rate as f64;
        let alpha = w.sin() / (2.0 * 0.8);
        let a0 = 1.0 + alpha;
        Self {
            b0: alpha / a0,
            b1: 0.0,
            b2: -alpha / a0,
            a1: -2.0 * w.cos() / a0,
            a2: (1.0 - alpha) / a0,
            state: [[0.0; 4]; CHANNELS],
        }
    }

    fn run(&mut self, channel: usize, x: f64) -> f64 {
        let [x1, x2, y1, y2] = self.state[channel];
        let y = self.b0 * x + self.b1 * x1 + self.b2 * x2 - self.a1 * y1 - self.a2 * y2;
        // No silêncio o valor encolhe sem chegar a zero, e números minúsculos são lentos.
        let y = if y.abs() < 1e-30 { 0.0 } else { y };
        self.state[channel] = [x, x1, y, y1];
        y
    }
}

/// Um clip tocando: o ffmpeg que o decodifica e o ponto em que está.
struct Voice {
    child: Child,
    pipe: BufReader<ChildStdout>,
    mono: bool,
    clip: MixClip,
    filters: Vec<Biquad>,
    /// Primeira amostra na timeline, e quantas já foram usadas.
    first: u64,
    length: u64,
    played: u64,
    /// Amostras vizinhas do ponto de leitura, para interpolar quando a velocidade muda.
    previous: [f32; CHANNELS],
    next: [f32; CHANNELS],
    /// Quantas amostras do arquivo já foram lidas.
    read: u64,
}

impl Drop for Voice {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Voice {
    fn open(clip: MixClip, sample_rate: u32) -> Result<Self, String> {
        let media_duration = match &clip.speed_map {
            Some(map) => map.last().copied().unwrap_or(clip.duration),
            None => clip.duration,
        };
        // Mono continua mono até aqui dentro: o ffmpeg tira 3 dB ao passar para estéreo.
        let format = format!(
            "aresample={sample_rate},aformat=sample_fmts=flt:channel_layouts=mono|stereo"
        );
        let filters = if clip.pitch_semitones == 0.0 {
            format
        } else {
            // Muda o tom tocando mais rápido e depois devolve a duração original.
            let ratio = 2f64.powf(clip.pitch_semitones / 12.0);
            let shifted = (sample_rate as f64 * ratio).round();
            let mut tempo = sample_rate as f64 / shifted;
            let mut chain = format!("{format},asetrate={shifted},aresample={sample_rate}");
            while tempo < 0.5 {
                chain += ",atempo=0.5";
                tempo /= 0.5;
            }
            chain + &format!(",atempo={tempo:.9}")
        };

        let mut ffmpeg = process::app_ffmpeg();
        ffmpeg
            .args(["-v", "error", "-nostdin", "-threads", "1"])
            .args(["-ss", &format!("{:.6}", clip.asset_start.max(0.0))])
            .args(["-t", &format!("{:.6}", media_duration + 0.1)])
            .args(["-i", &clip.path, "-map", "0:a:0", "-vn", "-af", &filters])
            .args(["-c:a", "pcm_f32le", "-f", "wav", "-"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = ffmpeg.spawn().map_err(|e| e.to_string())?;
        process::stop_with_app(&child);
        let pipe = child.stdout.take().ok_or("ffmpeg sem saída")?;
        let mut pipe = BufReader::with_capacity(64 * 1024, pipe);
        // Sem cabeçalho = arquivo sem faixa de som: o clip fica em silêncio.
        let mono = wav_channels(&mut pipe).unwrap_or(2) == 1;

        let rate = sample_rate as f64;
        let microphone = clip.microphone.then(|| Biquad::microphone(sample_rate));
        // Faixas acima do que a taxa de amostragem alcança não têm o que filtrar.
        let eq = clip.eq.iter().filter(|band| band.frequency < rate / 2.0);
        let filters = microphone.into_iter().chain(eq.map(|band| Biquad::eq_band(band, sample_rate))).collect();
        Ok(Self {
            child,
            pipe,
            mono,
            filters,
            first: (clip.start.max(0.0) * rate).round() as u64,
            length: (clip.duration * rate).round() as u64,
            played: 0,
            previous: [0.0; CHANNELS],
            next: [0.0; CHANNELS],
            read: 0,
            clip,
        })
    }

    /// Próxima amostra do arquivo; silêncio depois do fim.
    fn read_frame(&mut self) -> [f32; CHANNELS] {
        let mut bytes = [0u8; 4 * CHANNELS];
        self.read += 1;
        let size = if self.mono { 4 } else { 8 };
        if self.pipe.read_exact(&mut bytes[..size]).is_err() {
            return [0.0; CHANNELS];
        }
        if self.mono {
            bytes.copy_within(..4, 4);
        }
        std::array::from_fn(|c| f32::from_le_bytes(bytes[c * 4..c * 4 + 4].try_into().unwrap()))
    }

    /// Soma este clip ao bloco que começa em `block_start`. Devolve false quando ele acaba.
    fn mix_into(&mut self, block: &mut [f32], block_start: u64, sample_rate: u32) -> bool {
        let rate = sample_rate as f64;
        let frames = (block.len() / CHANNELS) as u64;
        while self.played < self.length {
            let at = self.first + self.played;
            if at >= block_start + frames {
                return true;
            }
            let t = self.played as f64 / rate;

            let frame: [f64; CHANNELS] = if let Some(map) = &self.clip.speed_map {
                let position = curve_at(map, t).max(0.0) * rate;
                let needed = position as u64 + 2;
                while self.read < needed {
                    self.previous = self.next;
                    self.next = self.read_frame();
                }
                let fraction = position.fract();
                std::array::from_fn(|c| {
                    let (a, b) = (self.previous[c] as f64, self.next[c] as f64);
                    a + (b - a) * fraction
                })
            } else {
                self.read_frame().map(f64::from)
            };

            let gain = curve_at(&self.clip.gain, t);
            let offset = (at - block_start) as usize * CHANNELS;
            for (channel, &sample) in frame.iter().enumerate() {
                let sample = self.filters.iter_mut().fold(sample, |x, filter| filter.run(channel, x));
                block[offset + channel] += (sample * gain) as f32;
            }
            self.played += 1;
        }
        false
    }
}

/// Lê o cabeçalho WAV até o começo do som e devolve o número de canais.
fn wav_channels(pipe: &mut impl Read) -> Option<u16> {
    let mut riff = [0u8; 12];
    pipe.read_exact(&mut riff).ok()?;
    let mut channels = None;
    loop {
        let mut chunk = [0u8; 8];
        pipe.read_exact(&mut chunk).ok()?;
        if &chunk[..4] == b"data" {
            return channels;
        }
        let size = u32::from_le_bytes(chunk[4..].try_into().unwrap()) as u64;
        let mut body = Vec::new();
        pipe.take(size + size % 2).read_to_end(&mut body).ok()?;
        if &chunk[..4] == b"fmt " {
            channels = Some(u16::from_le_bytes(body.get(2..4)?.try_into().unwrap()));
        }
    }
}

fn wav_header(sample_rate: u32, frames: u64) -> Result<Vec<u8>, String> {
    let block_align = (CHANNELS * 2) as u32;
    let data = u32::try_from(frames * block_align as u64)
        .ok()
        .filter(|size| *size <= u32::MAX - 36)
        .ok_or("O projeto é longo demais para um arquivo WAV (limite de 4 GB)")?;
    let mut header = Vec::with_capacity(44);
    header.extend(b"RIFF");
    header.extend((36 + data).to_le_bytes());
    header.extend(b"WAVEfmt ");
    header.extend(16u32.to_le_bytes());
    header.extend(1u16.to_le_bytes());
    header.extend((CHANNELS as u16).to_le_bytes());
    header.extend(sample_rate.to_le_bytes());
    header.extend((sample_rate * block_align).to_le_bytes());
    header.extend((block_align as u16).to_le_bytes());
    header.extend(16u16.to_le_bytes());
    header.extend(b"data");
    header.extend(data.to_le_bytes());
    Ok(header)
}

fn mix_to_wav(
    clips: Vec<MixClip>,
    duration: f64,
    sample_rate: u32,
    output: &Path,
    export_id: &str,
    on_progress: impl Fn(f64),
) -> Result<(), String> {
    let total = (duration * sample_rate as f64).ceil() as u64;
    let write_error = |e: std::io::Error| format!("Erro ao gravar o áudio: {e}");
    let mut wav = BufWriter::new(File::create(output).map_err(write_error)?);
    wav.write_all(&wav_header(sample_rate, total)?).map_err(write_error)?;

    let mut waiting = clips;
    waiting.sort_by(|a, b| b.start.total_cmp(&a.start)); // o próximo fica no fim
    let mut playing: Vec<Voice> = Vec::new();
    let mut block = vec![0f32; sample_rate as usize * CHANNELS];

    let mut position = 0u64;
    while position < total {
        if process::is_export_cancelled(export_id) {
            return Err("exportação cancelada".into());
        }
        let frames = (sample_rate as u64).min(total - position);
        let block = &mut block[..frames as usize * CHANNELS];
        block.fill(0.0);

        let block_end = (position + frames) as f64 / sample_rate as f64;
        while waiting.last().is_some_and(|clip| clip.start < block_end) {
            let clip = waiting.pop().unwrap();
            if Path::new(&clip.path).is_file() {
                playing.push(Voice::open(clip, sample_rate)?);
            } else {
                // Normal em vídeos sem faixa de som.
                println!("[mix_export_audio] sem áudio: {}", clip.path);
            }
        }
        playing.retain_mut(|voice| voice.mix_into(block, position, sample_rate));

        for sample in block.iter() {
            let value = (sample.clamp(-1.0, 1.0) * 32767.0).round() as i16;
            wav.write_all(&value.to_le_bytes()).map_err(write_error)?;
        }
        position += frames;
        on_progress(position as f64 / total as f64);
    }
    wav.flush().map_err(write_error)
}

/// Mixa o áudio da timeline em `export_audio_mix.wav`, na pasta do projeto.
#[tauri::command]
pub async fn mix_export_audio(
    project_path: String,
    clips: Vec<MixClip>,
    duration: f64,
    sample_rate: u32,
    export_id: String,
    on_progress: Channel<f64>,
) -> Result<(), String> {
    let output = Path::new(&project_path).join("export_audio_mix.wav");
    tauri::async_runtime::spawn_blocking(move || {
        let started_at = std::time::Instant::now();
        let last_sent = std::cell::Cell::new(0.0);
        mix_to_wav(clips, duration, sample_rate, &output, &export_id, |ratio| {
            if ratio - last_sent.get() >= 0.02 || ratio >= 1.0 {
                last_sent.set(ratio);
                let _ = on_progress.send(ratio);
            }
        })?;
        println!("[mix_export_audio] {duration:.2}s de áudio em {:?}", started_at.elapsed());
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48000;

    fn folder(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("wannacut-mix-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn tone(dir: &Path, layout: &str) -> String {
        let path = dir.join("tom.wav").to_string_lossy().to_string();
        // pan: a conversão automática para estéreo mudaria o nível.
        let channels = if layout == "mono" { "mono|c0=c0" } else { "stereo|c0=c0|c1=c0" };
        let source = format!("sine=f=1000:r=44100:d=4,volume=4,pan={channels}");
        let done = process::command("ffmpeg")
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", &source, &path])
            .status()
            .unwrap();
        assert!(done.success());
        path
    }

    fn clip(path: String) -> MixClip {
        MixClip {
            path,
            start: 1.0,
            duration: 2.0,
            asset_start: 0.5,
            gain: vec![1.0],
            speed_map: None,
            pitch_semitones: 0.0,
            microphone: false,
            eq: vec![],
        }
    }

    fn mix(dir: &Path, clips: Vec<MixClip>) -> Vec<f64> {
        let output = dir.join("mix.wav");
        mix_to_wav(clips, 4.0, RATE, &output, "teste-mix", |_| {}).unwrap();
        let bytes = std::fs::read(output).unwrap();
        assert_eq!(bytes.len(), 44 + 4 * RATE as usize * 4);
        // Só o canal esquerdo.
        bytes[44..].chunks_exact(4).map(|b| i16::from_le_bytes([b[0], b[1]]) as f64 / 32767.0).collect()
    }

    fn level(samples: &[f64], from: f64, to: f64) -> f64 {
        let part = &samples[(from * RATE as f64) as usize..(to * RATE as f64) as usize];
        (part.iter().map(|s| s * s).sum::<f64>() / part.len() as f64).sqrt()
    }

    fn frequency(samples: &[f64], from: f64, to: f64) -> f64 {
        let part = &samples[(from * RATE as f64) as usize..(to * RATE as f64) as usize];
        part.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count() as f64 / (to - from)
    }

    #[test]
    fn places_the_clip_and_keeps_the_level_of_mono_and_stereo() {
        for layout in ["mono", "stereo"] {
            let dir = folder(layout);
            let out = mix(&dir, vec![clip(tone(&dir, layout))]);
            assert_eq!(level(&out, 0.0, 0.99), 0.0);
            assert_eq!(level(&out, 3.01, 4.0), 0.0);
            // seno do lavfi tem pico 1/8; com volume=4, 0,5 de pico.
            assert!((level(&out, 1.1, 2.9) - 0.5 / 2f64.sqrt()).abs() < 0.01, "{layout}");
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn applies_volume_speed_pitch_and_microphone() {
        let dir = folder("efeitos");
        let path = tone(&dir, "stereo");

        let mut fade = clip(path.clone());
        fade.gain = (0..=200).map(|i| i as f32 / 200.0).collect();
        let out = mix(&dir, vec![fade]);
        let ratio = level(&out, 2.45, 2.55) / level(&out, 1.45, 1.55);
        assert!((ratio - 3.0).abs() < 0.05, "volume {ratio}");

        let mut fast = clip(path.clone());
        fast.speed_map = Some((0..=200).map(|i| i as f64 * 0.01 * 1.5).collect());
        let out = mix(&dir, vec![fast]);
        assert!((frequency(&out, 1.2, 2.8) - 1500.0).abs() < 5.0);

        let mut high = clip(path.clone());
        high.pitch_semitones = 12.0;
        let out = mix(&dir, vec![high]);
        assert!((frequency(&out, 1.2, 2.8) - 2000.0).abs() < 20.0);
        assert!(level(&out, 2.7, 2.9) > 0.2, "o som tem de durar o clip inteiro");

        let mut mic = clip(path);
        mic.microphone = true;
        let out = mix(&dir, vec![mic]);
        // Resposta teórica do passa-banda em 1000 Hz: 0,83.
        let ratio = level(&out, 1.2, 2.8) / (0.5 / 2f64.sqrt());
        assert!((ratio - 0.83).abs() < 0.02, "microfone {ratio}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn equalizer_changes_only_the_chosen_band() {
        let dir = folder("equalizador");
        let path = tone(&dir, "stereo"); // 1000 Hz
        let plain = level(&mix(&dir, vec![clip(path.clone())]), 1.2, 2.8);
        for (frequency, gain, expected) in [(1000.0, 6.0, 6.0), (1000.0, -12.0, -12.0), (62.5, 12.0, 0.0), (16000.0, -12.0, 0.0)] {
            let mut equalized = clip(path.clone());
            equalized.eq = vec![EqBand { frequency, gain }];
            let change = 20.0 * (level(&mix(&dir, vec![equalized]), 1.2, 2.8) / plain).log10();
            assert!((change - expected).abs() < 0.15, "{frequency} Hz {gain} dB: mudou {change} dB");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cancel_stops_the_mix() {
        let dir = folder("cancelar");
        process::cancel_export("teste-mix-cancelado".into());
        let result = mix_to_wav(vec![], 4.0, RATE, &dir.join("mix.wav"), "teste-mix-cancelado", |_| {});
        assert!(result.is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Mixa um projeto de verdade: MIX_CLIPS (json), MIX_DURATION e MIX_OUT.
    #[test]
    #[ignore]
    fn mix_real_project() {
        let clips = std::fs::read_to_string(std::env::var("MIX_CLIPS").unwrap()).unwrap();
        let duration = std::env::var("MIX_DURATION").unwrap().parse().unwrap();
        let out = std::env::var("MIX_OUT").unwrap();
        let clips = serde_json::from_str(&clips).unwrap();
        mix_to_wav(clips, duration, RATE, Path::new(&out), "real", |_| {}).unwrap();
    }
}
