//! Audio conversion via FFmpeg to 16 kHz mono 16-bit PCM WAV for Whisper ASR,
//! fast metadata duration probing, sparse window extraction (WS5), streaming
//! bounded-RAM waveform peak extraction (WS6), and deterministic duration math.

use crate::models::TimelineAudioClip;
use anyhow::{anyhow, Context, Result};
use regex::Regex;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, OnceLock,
};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const WAV_HEADER_BYTES: u64 = 44;
const SAMPLE_RATE_16KHZ: u64 = 16_000;
const BYTES_PER_SECOND_16KHZ_MONO_S16LE: u64 = SAMPLE_RATE_16KHZ * 2;
const FFMPEG_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_WAVEFORM_BUCKETS: usize = 16_384;

/// Maximum raw uncompressed/lossless audio file size (`48 MiB`) served directly without transcoding.
pub const MAX_DIRECT_PLAYBACK_AUDIO_BYTES: u64 = 48 * 1024 * 1024;
/// Maximum raw compressed browser-native audio file size (`192 MiB` ≈ 3+ hours @ 128 kbps)
/// served directly without FFmpeg transcoding.
pub const MAX_DIRECT_COMPRESSED_AUDIO_BYTES: u64 = 192 * 1024 * 1024;
/// Maximum transcoded 16 kHz mono PCM16 payload (`64 MiB` ≈ 34 min) buffered for Web Audio playback.
pub const MAX_TRANSCODED_PLAYBACK_PCM_BYTES: usize = 64 * 1024 * 1024;
/// Maximum transcoded 64 kbps mono MP3 payload (`96 MiB` ≈ 3.4 hours) buffered for playback.
pub const MAX_TRANSCODED_PLAYBACK_MP3_BYTES: usize = 96 * 1024 * 1024;

/// Approved audio/video file extensions accepted by `prepare_audio_waveform` and `probe_media_file`.
pub const APPROVED_MEDIA_EXTENSIONS: &[&str] = &[
    "mp3", "wav", "m4a", "mp4", "mkv", "mov", "webm", "ogg", "flac", "aac", "wma", "opus", "avi",
];

/// Verifies `raw_path` resolves to an existing regular file whose canonical target has an
/// approved audio/video extension (blocking `.json`, `.ssh/id_rsa`, directories, and symlinks
/// targeting non-media files).
pub fn validate_approved_media_file(raw_path: &str) -> Result<PathBuf> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(anyhow!("Invalid media file path"));
    }

    let path = Path::new(trimmed);
    let canonical = fs::canonicalize(path)
        .with_context(|| format!("Media file not found or inaccessible: {trimmed}"))?;
    let meta = fs::metadata(&canonical).with_context(|| {
        format!(
            "Failed to inspect media file metadata: {}",
            canonical.display()
        )
    })?;
    if !meta.is_file() {
        return Err(anyhow!(
            "Media path is not a regular file: {}",
            canonical.display()
        ));
    }

    let ext = canonical
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !APPROVED_MEDIA_EXTENSIONS.contains(&ext.as_str()) {
        return Err(anyhow!(
            "Disallowed media file extension '.{ext}' for {}",
            canonical.display()
        ));
    }

    Ok(strip_windows_verbatim_prefix(canonical))
}

#[derive(Debug, Clone)]
pub struct ConvertedAudio {
    pub wav_path: PathBuf,
    pub duration_ms: u64,
}

/// Computes exact duration in milliseconds from a 16 kHz mono 16-bit PCM WAV file byte length.
pub fn compute_pcm16_mono_16khz_duration_ms(file_size: u64) -> u64 {
    (file_size.saturating_sub(WAV_HEADER_BYTES) * 1000) / BYTES_PER_SECOND_16KHZ_MONO_S16LE
}

fn strip_windows_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(s) = path.to_str() {
            if let Some(stripped) = s.strip_prefix(r"\\?\") {
                if !stripped.starts_with("UNC\\") {
                    return PathBuf::from(stripped);
                }
            }
        }
    }
    path
}

/// Verifies `input_path` is a regular file and returns its canonicalized absolute path so FFmpeg
/// can never interpret a crafted filename as a CLI flag (`-...`) or protocol prefix (`concat:`, `http:`).
fn validate_and_canonicalize_media_input(input_path: &Path) -> Result<PathBuf> {
    if !input_path.is_file() {
        return Err(anyhow!(
            "Input media file does not exist or is not a regular file: {}",
            input_path.to_string_lossy()
        ));
    }
    let canonical = fs::canonicalize(input_path).with_context(|| {
        format!(
            "Failed to canonicalize input media path: {}",
            input_path.to_string_lossy()
        )
    })?;
    Ok(strip_windows_verbatim_prefix(canonical))
}

/// Builds the effective `(current_dir, PATH, LD_LIBRARY_PATH)` strings for a binary,
/// prioritizing its parent directory, grandparent directory, and bundled MSVC runtime DLLs on Windows.
pub fn build_binary_env_strings(
    binary_path: &Path,
) -> (Option<PathBuf>, Option<String>, Option<String>) {
    let Some(parent) = binary_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
    else {
        return (None, None, None);
    };

    let sep = if cfg!(windows) { ";" } else { ":" };
    let mut dirs: Vec<String> = vec![parent.to_string_lossy().into_owned()];

    if let Some(grandparent) = parent
        .parent()
        .filter(|p| !p.as_os_str().is_empty() && *p != parent)
    {
        dirs.push(grandparent.to_string_lossy().into_owned());
    }

    #[cfg(windows)]
    if let Some(vcruntime_dir) = crate::setup_manager::find_bundled_vcruntime_dir(None) {
        let vc_str = vcruntime_dir.to_string_lossy().into_owned();
        if !dirs.iter().any(|d| d == &vc_str) {
            dirs.push(vc_str);
        }
    }

    let prefix = dirs.join(sep);
    let path_val = match std::env::var("PATH") {
        Ok(existing) if !existing.is_empty() => format!("{prefix}{sep}{existing}"),
        _ => prefix.clone(),
    };

    #[cfg(target_os = "linux")]
    let ld_val = Some(match std::env::var("LD_LIBRARY_PATH") {
        Ok(existing) if !existing.is_empty() => format!("{prefix}:{existing}"),
        _ => prefix,
    });
    #[cfg(not(target_os = "linux"))]
    let ld_val = None;

    (Some(parent.to_path_buf()), Some(path_val), ld_val)
}

/// Configures environment variables (`PATH` and `LD_LIBRARY_PATH`) and Windows `CREATE_NO_WINDOW`
/// on a `tokio::process::Command` so bundled DLLs/shared libraries next to the binary load cleanly.
pub fn configure_command_env(cmd: &mut Command, binary_path: &Path) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let (dir, path_val, ld_val) = build_binary_env_strings(binary_path);
    if let Some(parent) = dir {
        cmd.current_dir(parent);
    }
    if let Some(path) = path_val {
        cmd.env("PATH", path);
    }
    if let Some(ld) = ld_val {
        cmd.env("LD_LIBRARY_PATH", ld);
    }
}

fn configure_std_command_env(cmd: &mut std::process::Command, binary_path: &Path) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let (dir, path_val, ld_val) = build_binary_env_strings(binary_path);
    if let Some(parent) = dir {
        cmd.current_dir(parent);
    }
    if let Some(path) = path_val {
        cmd.env("PATH", path);
    }
    if let Some(ld) = ld_val {
        cmd.env("LD_LIBRARY_PATH", ld);
    }
}

/// Probes `ffmpeg -nostdin -version` with a strict `5s` timeout, returning the first version line.
pub async fn probe_ffmpeg_version(ffmpeg_bin: &Path) -> Result<String> {
    let mut cmd = Command::new(ffmpeg_bin);
    configure_command_env(&mut cmd, ffmpeg_bin);
    cmd.kill_on_drop(true)
        .arg("-nostdin")
        .arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let output = tokio::time::timeout(FFMPEG_PROBE_TIMEOUT, cmd.output())
        .await
        .map_err(|_| {
            anyhow!(
                "Timed out probing ffmpeg -version at {} after {}s",
                ffmpeg_bin.display(),
                FFMPEG_PROBE_TIMEOUT.as_secs()
            )
        })?
        .with_context(|| {
            format!(
                "Failed to execute ffmpeg -version at {}",
                ffmpeg_bin.display()
            )
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow!(
            "ffmpeg -version exited with status {}: {}",
            output.status,
            stderr.trim()
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(stdout
        .lines()
        .next()
        .unwrap_or("ffmpeg")
        .trim()
        .to_string())
}

/// Pure parser for FFmpeg `Duration: HH:MM:SS.cc` metadata lines from stderr.
pub fn parse_ffmpeg_duration_ms(stderr: &str) -> Option<u64> {
    static DURATION_RE: OnceLock<Regex> = OnceLock::new();
    let re = DURATION_RE.get_or_init(|| {
        Regex::new(r"Duration:\s*(\d+):(\d{2}):(\d{2})(?:\.(\d+))?")
            .expect("valid ffmpeg duration regex")
    });

    let caps = re.captures(stderr)?;
    let hours: u64 = caps.get(1)?.as_str().parse().ok()?;
    let mins: u64 = caps.get(2)?.as_str().parse().ok()?;
    let secs: u64 = caps.get(3)?.as_str().parse().ok()?;
    let frac_ms: u64 = match caps.get(4) {
        Some(m) => {
            let frac_str = format!("0.{}", m.as_str());
            let frac = frac_str.parse::<f64>().unwrap_or(0.0);
            (frac * 1000.0).round() as u64
        }
        None => 0,
    };

    Some(
        hours
            .saturating_mul(3_600_000)
            .saturating_add(mins.saturating_mul(60_000))
            .saturating_add(secs.saturating_mul(1_000))
            .saturating_add(frac_ms),
    )
}

/// Fast header/metadata duration probe via `ffmpeg -nostdin -hide_banner -i <canon>` stderr
/// `Duration:` parsing with a strict `5s` timeout (zero full decode).
pub async fn probe_media_duration_ms(ffmpeg_bin: &Path, input_path: &Path) -> Result<u64> {
    let canonical_input = validate_and_canonicalize_media_input(input_path)?;

    let mut cmd = Command::new(ffmpeg_bin);
    configure_command_env(&mut cmd, ffmpeg_bin);
    cmd.kill_on_drop(true)
        .arg("-nostdin")
        .arg("-hide_banner")
        .arg("-i")
        .arg(&canonical_input)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let output = tokio::time::timeout(FFMPEG_PROBE_TIMEOUT, cmd.output())
        .await
        .map_err(|_| {
            anyhow!(
                "Timed out probing media duration for {} after {}s",
                canonical_input.display(),
                FFMPEG_PROBE_TIMEOUT.as_secs()
            )
        })?
        .with_context(|| {
            format!(
                "Failed to spawn ffmpeg binary at {}",
                ffmpeg_bin.to_string_lossy()
            )
        })?;

    let stderr = String::from_utf8_lossy(&output.stderr);
    parse_ffmpeg_duration_ms(&stderr).ok_or_else(|| {
        anyhow!(
            "Could not determine media duration from FFmpeg metadata for {}",
            canonical_input.display()
        )
    })
}

/// Converts any supported input audio/video file (`MP3`, `WAV`, `M4A`, `FLAC`, `OGG`, etc.)
/// into a temporary 16 kHz mono 16-bit PCM WAV file (`pcm_s16le`) and computes `duration_ms`.
pub async fn convert_to_16khz_mono_wav(
    ffmpeg_bin: &Path,
    input_audio: &Path,
    output_wav: &Path,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<ConvertedAudio> {
    if cancel_flag.load(Ordering::SeqCst) {
        return Err(anyhow!("Job cancelled"));
    }

    let canonical_input = validate_and_canonicalize_media_input(input_audio)?;

    if let Some(parent) = output_wav.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).with_context(|| {
                format!(
                    "Failed to create temporary WAV directory: {}",
                    parent.to_string_lossy()
                )
            })?;
        }
    }

    let mut cmd = Command::new(ffmpeg_bin);
    configure_command_env(&mut cmd, ffmpeg_bin);
    cmd.kill_on_drop(true)
        .arg("-nostdin")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-i")
        .arg(&canonical_input)
        .arg("-vn")
        .arg("-ar")
        .arg("16000")
        .arg("-ac")
        .arg("1")
        .arg("-c:a")
        .arg("pcm_s16le")
        .arg("-y")
        .arg(output_wav)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().with_context(|| {
        format!(
            "Failed to spawn ffmpeg binary at {}",
            ffmpeg_bin.to_string_lossy()
        )
    })?;

    let stderr_pipe = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let status = loop {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = child.kill().await;
            let _ = child.wait().await;
            stderr_task.abort();
            let _ = fs::remove_file(output_wav);
            return Err(anyhow!("Job cancelled"));
        }

        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => tokio::time::sleep(Duration::from_millis(40)).await,
            Err(err) => {
                stderr_task.abort();
                return Err(err).context("Failed polling ffmpeg process");
            }
        }
    };

    let stderr_buf = stderr_task.await.unwrap_or_default();

    if !status.success() {
        let _ = fs::remove_file(output_wav);
        return Err(anyhow!(
            "FFmpeg audio conversion failed (status {}): {}",
            status,
            stderr_buf.trim()
        ));
    }

    let meta = fs::metadata(output_wav).with_context(|| {
        format!(
            "FFmpeg finished but output WAV is missing: {}",
            output_wav.to_string_lossy()
        )
    })?;

    let duration_ms = compute_pcm16_mono_16khz_duration_ms(meta.len());

    Ok(ConvertedAudio {
        wav_path: output_wav.to_path_buf(),
        duration_ms,
    })
}

/// Maximum number of timeline clips permitted in a single multi-clip sequence concatenation.
pub const MAX_TIMELINE_CLIPS: usize = 64;
/// Maximum cumulative inter-clip silence gap (`1 hour`) permitted in a multi-clip sequence.
pub const MAX_TOTAL_SEQUENCE_GAP_MS: u64 = 3_600_000;
/// Maximum concatenated 16 kHz mono WAV output size (`1 GiB`).
pub const MAX_SEQUENCE_WAV_BYTES: u64 = 1_073_741_824;

const MAX_CLIP_GAP_MS: u64 = MAX_TOTAL_SEQUENCE_GAP_MS;

/// Validates that `path` is a non-empty RIFF/WAVE file containing a 16 kHz mono 16-bit PCM `fmt `
/// chunk and a non-empty `data` chunk.
pub fn validate_pcm16_mono_16khz_wav_file(path: &Path) -> Result<()> {
    use std::io::{Read, Seek, SeekFrom};

    let mut file = fs::File::open(path).with_context(|| {
        format!(
            "Failed to open output WAV for header validation: {}",
            path.display()
        )
    })?;
    let file_len = file
        .metadata()
        .with_context(|| format!("Failed to stat output WAV: {}", path.display()))?
        .len();
    if file_len < WAV_HEADER_BYTES {
        return Err(anyhow!(
            "Concatenated WAV file {} is too small ({} bytes)",
            path.display(),
            file_len
        ));
    }

    let mut riff_hdr = [0u8; 12];
    file.read_exact(&mut riff_hdr).with_context(|| {
        format!(
            "Failed to read RIFF/WAVE header from {}",
            path.display()
        )
    })?;
    if &riff_hdr[0..4] != b"RIFF" || &riff_hdr[8..12] != b"WAVE" {
        return Err(anyhow!(
            "Output file {} does not have a valid RIFF/WAVE header",
            path.display()
        ));
    }

    let mut offset = 12u64;
    let mut saw_fmt = false;
    let mut saw_data = false;

    while offset + 8 <= file_len {
        file.seek(SeekFrom::Start(offset))?;
        let mut chunk_hdr = [0u8; 8];
        if file.read_exact(&mut chunk_hdr).is_err() {
            break;
        }
        let chunk_id = &chunk_hdr[0..4];
        let chunk_size = u64::from(u32::from_le_bytes(chunk_hdr[4..8].try_into().unwrap()));
        let payload_start = offset + 8;
        if payload_start.saturating_add(chunk_size) > file_len {
            break;
        }

        if chunk_id == b"fmt " {
            if chunk_size < 16 {
                return Err(anyhow!(
                    "Invalid WAV fmt chunk size ({chunk_size}) in {}",
                    path.display()
                ));
            }
            let mut fmt_buf = [0u8; 16];
            file.read_exact(&mut fmt_buf)?;
            let audio_format = u16::from_le_bytes([fmt_buf[0], fmt_buf[1]]);
            let channels = u16::from_le_bytes([fmt_buf[2], fmt_buf[3]]);
            let sample_rate = u32::from_le_bytes([fmt_buf[4], fmt_buf[5], fmt_buf[6], fmt_buf[7]]);
            let bits_per_sample = u16::from_le_bytes([fmt_buf[14], fmt_buf[15]]);
            if audio_format != 1
                || channels != 1
                || sample_rate != SAMPLE_RATE_16KHZ as u32
                || bits_per_sample != 16
            {
                return Err(anyhow!(
                    "Unexpected WAV format in {} (fmt={audio_format}, ch={channels}, sr={sample_rate}, bps={bits_per_sample})",
                    path.display()
                ));
            }
            saw_fmt = true;
        } else if chunk_id == b"data" {
            if chunk_size == 0 {
                return Err(anyhow!(
                    "Concatenated WAV file {} contains an empty data chunk",
                    path.display()
                ));
            }
            saw_data = true;
        }

        if saw_fmt && saw_data {
            return Ok(());
        }
        let padded = chunk_size.saturating_add(chunk_size & 1);
        offset = payload_start.saturating_add(padded);
    }

    Err(anyhow!(
        "Output WAV {} is missing required fmt/data chunks (saw_fmt={saw_fmt}, saw_data={saw_data})",
        path.display()
    ))
}

/// Concatenates one or more validated `TimelineAudioClip` inputs into a single continuous
/// 16 kHz mono 16-bit PCM WAV (`pcm_s16le`), inserting bounded `anullsrc` silence gaps whenever
/// `clip.gap_before_ms > 0` and cleaning up partial output on failure or cancellation.
pub fn concat_clips_to_16khz_mono_wav(
    ffmpeg_path: &Path,
    clips: &[TimelineAudioClip],
    output_wav: &Path,
    cancel_flag: &AtomicBool,
) -> Result<()> {
    use std::io::Read;

    if clips.is_empty() {
        return Err(anyhow!("Cannot concatenate an empty clip sequence"));
    }
    if clips.len() > MAX_TIMELINE_CLIPS {
        return Err(anyhow!(
            "Timeline clip count ({}) exceeds maximum allowed ({})",
            clips.len(),
            MAX_TIMELINE_CLIPS
        ));
    }
    if cancel_flag.load(Ordering::SeqCst) {
        return Err(anyhow!("Job cancelled"));
    }

    let mut total_gap_ms: u64 = 0;
    for clip in clips {
        if clip.gap_before_ms > MAX_CLIP_GAP_MS {
            return Err(anyhow!(
                "Clip gap_before_ms ({} ms) exceeds maximum allowed {} ms",
                clip.gap_before_ms,
                MAX_CLIP_GAP_MS
            ));
        }
        total_gap_ms = total_gap_ms.saturating_add(clip.gap_before_ms);
        if total_gap_ms > MAX_TOTAL_SEQUENCE_GAP_MS {
            return Err(anyhow!(
                "Total sequence gap ({} ms) exceeds maximum allowed {} ms",
                total_gap_ms,
                MAX_TOTAL_SEQUENCE_GAP_MS
            ));
        }
    }

    let mut canonical_inputs = Vec::with_capacity(clips.len());
    for clip in clips {
        let canon = validate_approved_media_file(&clip.audio_path)?;
        canonical_inputs.push(canon);
    }

    if let Some(parent) = output_wav.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).with_context(|| {
                format!(
                    "Failed to create temporary sequence WAV directory: {}",
                    parent.to_string_lossy()
                )
            })?;
        }
    }

    let mut guard = TempFileGuard::new(output_wav.to_path_buf());

    // Build strictly index-only `-filter_complex` (never embed filenames in filter expressions).
    let mut filter_parts = Vec::with_capacity(clips.len() * 2 + 1);
    let mut concat_inputs = String::new();
    let mut concat_segments = 0usize;

    for (idx, clip) in clips.iter().enumerate() {
        if clip.gap_before_ms > 0 {
            let gap_secs = (clip.gap_before_ms as f64) / 1000.0;
            filter_parts.push(format!(
                "anullsrc=channel_layout=mono:sample_rate=16000:d={gap_secs:.3},aformat=sample_fmts=s16:channel_layouts=mono[g{idx}]"
            ));
            concat_inputs.push_str(&format!("[g{idx}]"));
            concat_segments += 1;
        }
        filter_parts.push(format!(
            "[{idx}:a]aresample=16000,aformat=sample_fmts=s16:channel_layouts=mono[a{idx}]"
        ));
        concat_inputs.push_str(&format!("[a{idx}]"));
        concat_segments += 1;
    }
    filter_parts.push(format!(
        "{concat_inputs}concat=n={concat_segments}:v=0:a=1[outa]"
    ));
    let filter_complex = filter_parts.join(";");

    let mut cmd = std::process::Command::new(ffmpeg_path);
    configure_std_command_env(&mut cmd, ffmpeg_path);
    cmd.arg("-nostdin")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error");

    for canon in &canonical_inputs {
        cmd.arg("-i").arg(canon);
    }

    cmd.arg("-filter_complex")
        .arg(&filter_complex)
        .arg("-map")
        .arg("[outa]")
        .arg("-vn")
        .arg("-map_metadata")
        .arg("-1")
        .arg("-ar")
        .arg("16000")
        .arg("-ac")
        .arg("1")
        .arg("-c:a")
        .arg("pcm_s16le")
        .arg("-y")
        .arg(output_wav)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().with_context(|| {
        format!(
            "Failed to spawn ffmpeg binary at {}",
            ffmpeg_path.to_string_lossy()
        )
    })?;

    let stderr_pipe = child.stderr.take();
    let stderr_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let status = loop {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stderr_thread.join();
            return Err(anyhow!("Job cancelled"));
        }
        if let Ok(meta) = fs::metadata(output_wav) {
            if meta.len() > MAX_SEQUENCE_WAV_BYTES {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stderr_thread.join();
                return Err(anyhow!(
                    "Concatenated sequence WAV exceeds maximum allowed {} bytes",
                    MAX_SEQUENCE_WAV_BYTES
                ));
            }
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stderr_thread.join();
                return Err(err).context("Failed polling ffmpeg multi-clip concat process");
            }
        }
    };

    let stderr_buf = stderr_thread.join().unwrap_or_default();
    if !status.success() {
        return Err(anyhow!(
            "FFmpeg multi-clip audio concatenation failed (status {}): {}",
            status,
            stderr_buf.trim()
        ));
    }

    let out_meta = fs::metadata(output_wav).with_context(|| {
        format!(
            "FFmpeg finished multi-clip concat but output WAV is missing: {}",
            output_wav.display()
        )
    })?;
    if out_meta.len() > MAX_SEQUENCE_WAV_BYTES {
        return Err(anyhow!(
            "Concatenated sequence WAV exceeds maximum allowed {} bytes",
            MAX_SEQUENCE_WAV_BYTES
        ));
    }

    validate_pcm16_mono_16khz_wav_file(output_wav)?;
    let _ = guard.disarm();
    Ok(())
}

/// Fast `-ss` sparse 16 kHz mono PCM16 WAV window extraction (for Workstream 5 intake probe).
/// Returns the extracted window duration in milliseconds.
pub async fn extract_pcm16_window_wav(
    ffmpeg_bin: &Path,
    input_path: &Path,
    output_wav: &Path,
    start_secs: f64,
    duration_secs: f64,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<u64> {
    if cancel_flag.load(Ordering::SeqCst) {
        return Err(anyhow!("Job cancelled"));
    }
    if !start_secs.is_finite() || start_secs < 0.0 {
        return Err(anyhow!("Invalid window start_secs: {start_secs}"));
    }
    if !duration_secs.is_finite() || duration_secs <= 0.0 {
        return Err(anyhow!("Invalid window duration_secs: {duration_secs}"));
    }

    let canonical_input = validate_and_canonicalize_media_input(input_path)?;

    if let Some(parent) = output_wav.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).with_context(|| {
                format!(
                    "Failed to create temporary WAV window directory: {}",
                    parent.to_string_lossy()
                )
            })?;
        }
    }

    let mut cmd = Command::new(ffmpeg_bin);
    configure_command_env(&mut cmd, ffmpeg_bin);
    cmd.kill_on_drop(true)
        .arg("-nostdin")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-ss")
        .arg(format!("{start_secs:.3}"))
        .arg("-t")
        .arg(format!("{duration_secs:.3}"))
        .arg("-i")
        .arg(&canonical_input)
        .arg("-vn")
        .arg("-ar")
        .arg("16000")
        .arg("-ac")
        .arg("1")
        .arg("-c:a")
        .arg("pcm_s16le")
        .arg("-y")
        .arg(output_wav)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().with_context(|| {
        format!(
            "Failed to spawn ffmpeg binary at {}",
            ffmpeg_bin.to_string_lossy()
        )
    })?;

    let stderr_pipe = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let status = loop {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = child.kill().await;
            let _ = child.wait().await;
            stderr_task.abort();
            let _ = fs::remove_file(output_wav);
            return Err(anyhow!("Job cancelled"));
        }

        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => tokio::time::sleep(Duration::from_millis(25)).await,
            Err(err) => {
                stderr_task.abort();
                let _ = fs::remove_file(output_wav);
                return Err(err).context("Failed polling ffmpeg window extraction process");
            }
        }
    };

    let stderr_buf = stderr_task.await.unwrap_or_default();

    if !status.success() {
        let _ = fs::remove_file(output_wav);
        return Err(anyhow!(
            "FFmpeg window extraction failed (status {}): {}",
            status,
            stderr_buf.trim()
        ));
    }

    let meta = fs::metadata(output_wav).with_context(|| {
        format!(
            "FFmpeg finished window extraction but output WAV is missing: {}",
            output_wav.to_string_lossy()
        )
    })?;
    Ok(compute_pcm16_mono_16khz_duration_ms(meta.len()))
}

#[derive(Clone, Copy, Default)]
struct PeakBin {
    peak: f32,
    sum_sq: f64,
    count: u64,
}

impl PeakBin {
    fn push_sample(&mut self, abs_norm: f32) {
        if abs_norm > self.peak {
            self.peak = abs_norm;
        }
        let v = f64::from(abs_norm);
        self.sum_sq += v * v;
        self.count += 1;
    }

    fn merge(self, other: Self) -> Self {
        Self {
            peak: self.peak.max(other.peak),
            sum_sq: self.sum_sq + other.sum_sq,
            count: self.count + other.count,
        }
    }

    fn blended_amplitude(&self) -> f32 {
        if self.count == 0 {
            return 0.0;
        }
        let rms = (self.sum_sq / (self.count as f64)).max(0.0).sqrt() as f32;
        0.55 * self.peak + 0.45 * rms
    }
}

/// Bounded-memory adaptive peak accumulator: keeps at most `4 * target_buckets` fine bins in RAM
/// regardless of audio length while preserving exact `peak` and `RMS` statistics across folds.
struct StreamingPeakAccumulator {
    target_buckets: usize,
    max_fine_bins: usize,
    samples_per_bin: u64,
    bins: Vec<PeakBin>,
    current: PeakBin,
    total_samples: u64,
}

impl StreamingPeakAccumulator {
    fn new(target_buckets: usize) -> Self {
        let clamped = target_buckets.clamp(1, MAX_WAVEFORM_BUCKETS);
        let max_fine_bins = clamped.saturating_mul(4).max(64);
        Self {
            target_buckets: clamped,
            max_fine_bins,
            samples_per_bin: 16, // start at 1 ms resolution (16 samples @ 16 kHz)
            bins: Vec::with_capacity(max_fine_bins),
            current: PeakBin::default(),
            total_samples: 0,
        }
    }

    fn push_i16(&mut self, sample: i16) {
        let abs_norm = (f32::from(sample).abs() / 32_768.0).clamp(0.0, 1.0);
        self.current.push_sample(abs_norm);
        self.total_samples = self.total_samples.saturating_add(1);

        if self.current.count >= self.samples_per_bin {
            self.bins.push(self.current);
            self.current = PeakBin::default();
            if self.bins.len() >= self.max_fine_bins {
                self.fold_pairs();
            }
        }
    }

    fn fold_pairs(&mut self) {
        let mut write_idx = 0usize;
        let len = self.bins.len();
        let mut read_idx = 0usize;
        while read_idx + 1 < len {
            self.bins[write_idx] = self.bins[read_idx].merge(self.bins[read_idx + 1]);
            write_idx += 1;
            read_idx += 2;
        }
        if read_idx < len {
            // Carry leftover odd bin into `current` so future samples merge seamlessly
            self.current = self.bins[read_idx].merge(self.current);
        }
        self.bins.truncate(write_idx);
        self.samples_per_bin = self.samples_per_bin.saturating_mul(2);
    }

    fn finish(mut self) -> (Vec<f32>, u64) {
        if self.current.count > 0 {
            self.bins.push(self.current);
        }
        let duration_ms = (self.total_samples.saturating_mul(1_000)) / SAMPLE_RATE_16KHZ;
        if self.bins.is_empty() {
            return (Vec::new(), duration_ms);
        }

        let out_count = self.target_buckets.min(self.bins.len());
        let mut raw = Vec::with_capacity(out_count);
        let fine_len = self.bins.len();

        for b in 0..out_count {
            let start = (b * fine_len) / out_count;
            let end = (((b + 1) * fine_len) / out_count).max(start + 1).min(fine_len);
            let mut merged = PeakBin::default();
            for bin in &self.bins[start..end] {
                merged = merged.merge(*bin);
            }
            raw.push(merged.blended_amplitude());
        }

        // 99th-percentile normalization matching WaveformTimeline visual contrast
        let mut sorted = raw.clone();
        sorted.sort_unstable_by(f32::total_cmp);
        let p99_idx = ((sorted.len() as f64) * 0.99).floor() as usize;
        let p99 = sorted[p99_idx.min(sorted.len() - 1)];
        let scale = if p99 > 0.005 { p99 } else { 1.0 };

        let peaks: Vec<f32> = raw
            .into_iter()
            .map(|val| {
                if val <= 0.0005 {
                    0.0
                } else {
                    (val / scale).clamp(0.0, 1.0)
                }
            })
            .collect();

        (peaks, duration_ms)
    }
}

/// Streams 16 kHz mono `s16le` PCM directly from `ffmpeg -nostdin -i <canon> -ac 1 -ar 16000 -f s16le pipe:1`
/// to compute normalized `0.0..=1.0` waveform peak buckets and exact `duration_ms` in bounded O(target_buckets) RAM.
pub async fn extract_waveform_peaks(
    ffmpeg_bin: &Path,
    input_path: &Path,
    target_buckets: usize,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<(Vec<f32>, u64)> {
    if cancel_flag.load(Ordering::SeqCst) {
        return Err(anyhow!("Job cancelled"));
    }

    let canonical_input = validate_and_canonicalize_media_input(input_path)?;

    let mut cmd = Command::new(ffmpeg_bin);
    configure_command_env(&mut cmd, ffmpeg_bin);
    cmd.kill_on_drop(true)
        .arg("-nostdin")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-i")
        .arg(&canonical_input)
        .arg("-vn")
        .arg("-ac")
        .arg("1")
        .arg("-ar")
        .arg("16000")
        .arg("-f")
        .arg("s16le")
        .arg("pipe:1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().with_context(|| {
        format!(
            "Failed to spawn ffmpeg binary at {}",
            ffmpeg_bin.to_string_lossy()
        )
    })?;

    let mut stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| anyhow!("Failed to capture ffmpeg stdout pipe for waveform peaks"))?;
    let stderr_pipe = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let mut acc = StreamingPeakAccumulator::new(target_buckets);
    let mut read_buf = vec![0u8; 32 * 1024];
    let mut carry_byte: Option<u8> = None;

    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = child.kill().await;
            let _ = child.wait().await;
            stderr_task.abort();
            return Err(anyhow!("Job cancelled"));
        }

        let n = match tokio::time::timeout(Duration::from_millis(100), stdout_pipe.read(&mut read_buf)).await {
            Ok(Ok(0)) => break,
            Ok(Ok(n)) => n,
            Ok(Err(err)) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stderr_task.abort();
                return Err(err).context("Failed reading PCM stream from ffmpeg");
            }
            Err(_) => continue, // Re-check cancel_flag while waiting on ffmpeg output
        };

        let chunk = &read_buf[..n];
        let mut idx = 0usize;
        if let Some(lo) = carry_byte.take() {
            let sample = i16::from_le_bytes([lo, chunk[0]]);
            acc.push_i16(sample);
            idx = 1;
        }
        while idx + 1 < chunk.len() {
            let sample = i16::from_le_bytes([chunk[idx], chunk[idx + 1]]);
            acc.push_i16(sample);
            idx += 2;
        }
        if idx < chunk.len() {
            carry_byte = Some(chunk[idx]);
        }
    }

    drop(stdout_pipe);
    let status = child
        .wait()
        .await
        .context("Failed waiting for ffmpeg waveform process")?;
    let stderr_buf = stderr_task.await.unwrap_or_default();

    if !status.success() {
        return Err(anyhow!(
            "FFmpeg waveform peak extraction failed (status {}): {}",
            status,
            stderr_buf.trim()
        ));
    }

    Ok(acc.finish())
}

/// Wraps raw 16 kHz mono 16-bit signed little-endian PCM bytes in a valid 44-byte RIFF/WAVE
/// container with exact chunk sizes (safe for WebKitGTK / WebView2 `decodeAudioData`).
pub fn wrap_pcm16_mono_16khz_as_wav(pcm_bytes: &[u8]) -> Result<Vec<u8>> {
    let pcm_len = pcm_bytes.len() & !1;
    let max_payload = (u32::MAX as usize).saturating_sub(36);
    if pcm_len > max_payload {
        return Err(anyhow!("PCM audio exceeds maximum 4 GiB RIFF/WAVE size"));
    }

    let data_size = pcm_len as u32;
    let riff_size = data_size + 36;
    let mut wav = Vec::with_capacity(44 + pcm_len);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&riff_size.to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&(SAMPLE_RATE_16KHZ as u32).to_le_bytes());
    wav.extend_from_slice(&(BYTES_PER_SECOND_16KHZ_MONO_S16LE as u32).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_size.to_le_bytes());
    wav.extend_from_slice(&pcm_bytes[..pcm_len]);
    Ok(wav)
}

/// Decodes any supported media container to compact 16 kHz mono PCM16 WAV bytes in memory
/// (capped at `MAX_TRANSCODED_PLAYBACK_PCM_BYTES`) with concurrent stderr draining.
pub async fn extract_playback_wav_bytes(
    ffmpeg_bin: &Path,
    input_path: &Path,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<Vec<u8>> {
    if cancel_flag.load(Ordering::SeqCst) {
        return Err(anyhow!("Job cancelled"));
    }

    let canonical_input = validate_and_canonicalize_media_input(input_path)?;

    let mut cmd = Command::new(ffmpeg_bin);
    configure_command_env(&mut cmd, ffmpeg_bin);
    cmd.kill_on_drop(true)
        .arg("-nostdin")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-i")
        .arg(&canonical_input)
        .arg("-vn")
        .arg("-ac")
        .arg("1")
        .arg("-ar")
        .arg("16000")
        .arg("-f")
        .arg("s16le")
        .arg("pipe:1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().with_context(|| {
        format!(
            "Failed to spawn ffmpeg binary at {}",
            ffmpeg_bin.to_string_lossy()
        )
    })?;

    let mut stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| anyhow!("Failed to capture ffmpeg stdout pipe for playback audio"))?;
    let stderr_pipe = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let mut pcm_buf = Vec::new();
    let mut read_buf = vec![0u8; 64 * 1024];

    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = child.kill().await;
            let _ = child.wait().await;
            stderr_task.abort();
            return Err(anyhow!("Job cancelled"));
        }

        let n = match tokio::time::timeout(
            Duration::from_millis(100),
            stdout_pipe.read(&mut read_buf),
        )
        .await
        {
            Ok(Ok(0)) => break,
            Ok(Ok(n)) => n,
            Ok(Err(err)) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stderr_task.abort();
                return Err(err).context("Failed reading playback PCM stream from ffmpeg");
            }
            Err(_) => continue,
        };

        if pcm_buf.len().saturating_add(n) > MAX_TRANSCODED_PLAYBACK_PCM_BYTES {
            let _ = child.kill().await;
            let _ = child.wait().await;
            stderr_task.abort();
            return Err(anyhow!(
                "Transcoded playback audio exceeds {} MiB limit; streaming fallback required",
                MAX_TRANSCODED_PLAYBACK_PCM_BYTES / (1024 * 1024)
            ));
        }

        pcm_buf.extend_from_slice(&read_buf[..n]);
    }

    drop(stdout_pipe);
    let status = child
        .wait()
        .await
        .context("Failed waiting for ffmpeg playback transcode process")?;
    let stderr_buf = stderr_task.await.unwrap_or_default();

    if !status.success() {
        return Err(anyhow!(
            "FFmpeg playback audio extraction failed (status {}): {}",
            status,
            stderr_buf.trim()
        ));
    }

    wrap_pcm16_mono_16khz_as_wav(&pcm_buf)
}

struct TempFileGuard(Option<PathBuf>);

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self(Some(path))
    }

    fn disarm(&mut self) -> PathBuf {
        self.0
            .take()
            .expect("TempFileGuard already disarmed")
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = fs::remove_file(path);
        }
    }
}

/// Infers the browser/WebView audio MIME type from a media file's extension.
pub fn infer_media_mime_type(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        "m4a" | "mp4" => "audio/mp4",
        "aac" => "audio/aac",
        "webm" => "audio/webm",
        _ => "audio/mpeg",
    }
}

/// Inspects the first MPEG audio frames (after any leading ID3v2 tag) for a
/// `Xing`, `Info`, or `VBRI` VBR/CBR seek header. WebKitGTK's GStreamer
/// pipeline needs one of these headers to report finite duration and enable
/// accurate seeking.
pub fn mp3_has_seek_header(path: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};

    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut id3_hdr = [0u8; 10];
    if file.read_exact(&mut id3_hdr).is_err() {
        return false;
    }

    let offset = if &id3_hdr[0..3] == b"ID3" {
        let sz = (u64::from(id3_hdr[6] & 0x7F) << 21)
            | (u64::from(id3_hdr[7] & 0x7F) << 14)
            | (u64::from(id3_hdr[8] & 0x7F) << 7)
            | u64::from(id3_hdr[9] & 0x7F);
        10u64.saturating_add(sz)
    } else {
        0
    };

    if file.seek(SeekFrom::Start(offset)).is_err() {
        return false;
    }

    let mut buf = [0u8; 4096];
    let n = match file.read(&mut buf) {
        Ok(n) => n,
        Err(_) => return false,
    };

    buf[..n]
        .windows(4)
        .any(|w| w == b"Xing" || w == b"Info" || w == b"VBRI")
}

fn set_private_file_permissions(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).with_context(|| {
            format!(
                "Failed to set 0600 permissions on temporary playback file {}",
                path.display()
            )
        })?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// Losslessly remuxes an MP3 file with `-c:a copy -write_xing 1` into a temp file
/// inside `temp_dir` so encoders that omit Xing/Info frames (e.g. Adobe Media Encoder) gain exact
/// duration and sample-accurate browser seeking in <0.5 s. Caller owns cleanup of the returned path.
pub async fn remux_mp3_with_xing_to_file(
    ffmpeg_bin: &Path,
    input_path: &Path,
    temp_dir: &Path,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<PathBuf> {
    if cancel_flag.load(Ordering::SeqCst) {
        return Err(anyhow!("Job cancelled"));
    }

    let canonical_input = validate_and_canonicalize_media_input(input_path)?;
    fs::create_dir_all(temp_dir).with_context(|| {
        format!(
            "Failed to create playback temp directory {}",
            temp_dir.display()
        )
    })?;
    let tmp_path = temp_dir.join(format!("easysrt_stream_xing_{}.mp3", uuid::Uuid::new_v4()));
    let mut guard = TempFileGuard::new(tmp_path.clone());

    let mut cmd = Command::new(ffmpeg_bin);
    configure_command_env(&mut cmd, ffmpeg_bin);
    cmd.kill_on_drop(true)
        .arg("-nostdin")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-i")
        .arg(&canonical_input)
        .arg("-vn")
        .arg("-map_metadata")
        .arg("-1")
        .arg("-c:a")
        .arg("copy")
        .arg("-write_xing")
        .arg("1")
        .arg("-y")
        .arg(&tmp_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().with_context(|| {
        format!(
            "Failed to spawn ffmpeg binary at {}",
            ffmpeg_bin.to_string_lossy()
        )
    })?;

    let stderr_pipe = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let status = loop {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = child.kill().await;
            let _ = child.wait().await;
            stderr_task.abort();
            return Err(anyhow!("Job cancelled"));
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => tokio::time::sleep(Duration::from_millis(25)).await,
            Err(err) => {
                stderr_task.abort();
                return Err(err).context("Failed polling ffmpeg MP3 remux process");
            }
        }
    };

    let stderr_buf = stderr_task.await.unwrap_or_default();
    if !status.success() {
        return Err(anyhow!(
            "FFmpeg MP3 Xing remux failed (status {}): {}",
            status,
            stderr_buf.trim()
        ));
    }

    let meta = fs::metadata(&tmp_path).with_context(|| {
        format!(
            "FFmpeg finished MP3 Xing remux but temp file is missing: {}",
            tmp_path.display()
        )
    })?;
    if meta.len() == 0 {
        return Err(anyhow!("FFmpeg produced an empty remuxed MP3 file"));
    }
    if meta.len() > MAX_DIRECT_COMPRESSED_AUDIO_BYTES {
        return Err(anyhow!(
            "Remuxed MP3 exceeds {} MiB limit",
            MAX_DIRECT_COMPRESSED_AUDIO_BYTES / (1024 * 1024)
        ));
    }

    set_private_file_permissions(&tmp_path)?;
    Ok(guard.disarm())
}

/// Losslessly remuxes an MP3 file with `-c:a copy -write_xing 1` and returns its bytes.
pub async fn remux_mp3_with_xing_header(
    ffmpeg_bin: &Path,
    input_path: &Path,
    temp_dir: &Path,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<Vec<u8>> {
    let tmp_path =
        remux_mp3_with_xing_to_file(ffmpeg_bin, input_path, temp_dir, cancel_flag).await?;
    let _guard = TempFileGuard::new(tmp_path.clone());

    fs::read(&tmp_path).with_context(|| {
        format!(
            "Failed reading remuxed MP3 temp file {}",
            tmp_path.display()
        )
    })
}

/// Transcodes any supported audio/video container to a compact CBR 64 kbps 24 kHz mono MP3 file
/// inside `temp_dir` with a seekable Xing/Info header (`<= MAX_TRANSCODED_PLAYBACK_MP3_BYTES`, ~3.4 hours).
/// Caller owns cleanup of the returned path.
pub async fn extract_playback_mp3_to_file(
    ffmpeg_bin: &Path,
    input_path: &Path,
    temp_dir: &Path,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<PathBuf> {
    if cancel_flag.load(Ordering::SeqCst) {
        return Err(anyhow!("Job cancelled"));
    }

    let canonical_input = validate_and_canonicalize_media_input(input_path)?;
    fs::create_dir_all(temp_dir).with_context(|| {
        format!(
            "Failed to create playback temp directory {}",
            temp_dir.display()
        )
    })?;
    let tmp_path = temp_dir.join(format!("easysrt_playback_{}.mp3", uuid::Uuid::new_v4()));
    let mut guard = TempFileGuard::new(tmp_path.clone());

    let mut cmd = Command::new(ffmpeg_bin);
    configure_command_env(&mut cmd, ffmpeg_bin);
    cmd.kill_on_drop(true)
        .arg("-nostdin")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-i")
        .arg(&canonical_input)
        .arg("-vn")
        .arg("-ac")
        .arg("1")
        .arg("-ar")
        .arg("24000")
        .arg("-c:a")
        .arg("libmp3lame")
        .arg("-b:a")
        .arg("64k")
        .arg("-compression_level")
        .arg("9")
        .arg("-write_xing")
        .arg("1")
        .arg("-f")
        .arg("mp3")
        .arg("-y")
        .arg(&tmp_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().with_context(|| {
        format!(
            "Failed to spawn ffmpeg binary at {}",
            ffmpeg_bin.to_string_lossy()
        )
    })?;

    let stderr_pipe = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let status = loop {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = child.kill().await;
            let _ = child.wait().await;
            stderr_task.abort();
            return Err(anyhow!("Job cancelled"));
        }

        if let Ok(meta) = fs::metadata(&tmp_path) {
            if meta.len() > MAX_TRANSCODED_PLAYBACK_MP3_BYTES as u64 {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stderr_task.abort();
                return Err(anyhow!(
                    "Transcoded playback MP3 exceeds {} MiB limit",
                    MAX_TRANSCODED_PLAYBACK_MP3_BYTES / (1024 * 1024)
                ));
            }
        }

        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => tokio::time::sleep(Duration::from_millis(50)).await,
            Err(err) => {
                stderr_task.abort();
                return Err(err).context("Failed polling ffmpeg MP3 playback process");
            }
        }
    };

    let stderr_buf = stderr_task.await.unwrap_or_default();

    if !status.success() {
        return Err(anyhow!(
            "FFmpeg MP3 playback extraction failed (status {}): {}",
            status,
            stderr_buf.trim()
        ));
    }

    let meta = fs::metadata(&tmp_path).with_context(|| {
        format!(
            "FFmpeg finished playback MP3 transcode but temp file is missing: {}",
            tmp_path.display()
        )
    })?;
    if meta.len() == 0 {
        return Err(anyhow!("FFmpeg produced an empty MP3 playback stream"));
    }
    if meta.len() > MAX_TRANSCODED_PLAYBACK_MP3_BYTES as u64 {
        return Err(anyhow!(
            "Transcoded playback MP3 exceeds {} MiB limit",
            MAX_TRANSCODED_PLAYBACK_MP3_BYTES / (1024 * 1024)
        ));
    }

    set_private_file_permissions(&tmp_path)?;
    Ok(guard.disarm())
}

/// Transcodes any supported audio/video container to compact CBR 64 kbps 24 kHz mono MP3 bytes.
pub async fn extract_playback_mp3_bytes(
    ffmpeg_bin: &Path,
    input_path: &Path,
    temp_dir: &Path,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<Vec<u8>> {
    let tmp_path =
        extract_playback_mp3_to_file(ffmpeg_bin, input_path, temp_dir, cancel_flag).await?;
    let _guard = TempFileGuard::new(tmp_path.clone());

    fs::read(&tmp_path).with_context(|| {
        format!(
            "Failed reading transcoded MP3 playback temp file {}",
            tmp_path.display()
        )
    })
}

/// Extracts compact playback audio to a temporary file inside `temp_dir` (prefers 64 kbps mono MP3
/// with Xing header, falling back to 16 kHz mono WAV if `libmp3lame` is unavailable). Caller owns cleanup.
pub async fn extract_playback_audio_to_file(
    ffmpeg_bin: &Path,
    input_path: &Path,
    temp_dir: &Path,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<(PathBuf, &'static str)> {
    match extract_playback_mp3_to_file(ffmpeg_bin, input_path, temp_dir, cancel_flag).await {
        Ok(path) => Ok((path, "audio/mpeg")),
        Err(mp3_err) => {
            if cancel_flag.load(Ordering::SeqCst) {
                return Err(mp3_err);
            }
            tracing::warn!(
                "Compact MP3 playback transcode unavailable ({mp3_err:#}); falling back to 16 kHz WAV file"
            );
            let wav_bytes = extract_playback_wav_bytes(ffmpeg_bin, input_path, cancel_flag).await?;
            fs::create_dir_all(temp_dir).with_context(|| {
                format!(
                    "Failed to create playback temp directory {}",
                    temp_dir.display()
                )
            })?;
            let wav_path = temp_dir.join(format!("easysrt_playback_{}.wav", uuid::Uuid::new_v4()));
            let mut guard = TempFileGuard::new(wav_path.clone());
            {
                use std::io::Write;
                let mut open_opts = fs::OpenOptions::new();
                open_opts.write(true).create_new(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    open_opts.mode(0o600);
                }
                let mut file = open_opts.open(&wav_path).with_context(|| {
                    format!(
                        "Failed creating fallback playback WAV temp file {}",
                        wav_path.display()
                    )
                })?;
                file.write_all(&wav_bytes).with_context(|| {
                    format!(
                        "Failed writing fallback playback WAV temp file {}",
                        wav_path.display()
                    )
                })?;
            }
            set_private_file_permissions(&wav_path)?;
            Ok((guard.disarm(), "audio/wav"))
        }
    }
}

/// Extracts compact playback audio bytes for video containers or oversized audio files:
/// prefers CBR 64 kbps mono MP3 (covering 3+ hours well under RAM limits) and falls back
/// to 16 kHz mono WAV if the FFmpeg build lacks `libmp3lame`.
pub async fn extract_playback_audio_bytes(
    ffmpeg_bin: &Path,
    input_path: &Path,
    temp_dir: &Path,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<Vec<u8>> {
    match extract_playback_mp3_bytes(ffmpeg_bin, input_path, temp_dir, cancel_flag).await {
        Ok(bytes) => Ok(bytes),
        Err(mp3_err) => {
            if cancel_flag.load(Ordering::SeqCst) {
                return Err(mp3_err);
            }
            tracing::warn!(
                "Compact MP3 playback transcode unavailable ({mp3_err:#}); falling back to 16 kHz WAV"
            );
            extract_playback_wav_bytes(ffmpeg_bin, input_path, cancel_flag).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_exact_pcm16_duration_from_size() {
        // 1 second of 16 kHz mono 16-bit PCM = 32,000 bytes + 44-byte WAV header
        assert_eq!(compute_pcm16_mono_16khz_duration_ms(32_044), 1000);
        // 2.5 seconds = 80,000 bytes + 44-byte header
        assert_eq!(compute_pcm16_mono_16khz_duration_ms(80_044), 2500);
        assert_eq!(compute_pcm16_mono_16khz_duration_ms(44), 0);
    }

    #[test]
    fn parses_ffmpeg_duration_lines_accurately() {
        let sample = "Input #0, mp3, from 'clip.mp3':\n  Duration: 00:01:20.64, start: 0.023021, bitrate: 193 kb/s\n";
        assert_eq!(parse_ffmpeg_duration_ms(sample), Some(80_640));
        assert_eq!(
            parse_ffmpeg_duration_ms("  Duration: 01:02:03.5, bitrate: 128 kb/s"),
            Some(3_723_500)
        );
        assert_eq!(
            parse_ffmpeg_duration_ms("  Duration: 00:00:02.125, start: 0.0"),
            Some(2_125)
        );
        assert_eq!(parse_ffmpeg_duration_ms("  Duration: N/A, start: 0.0"), None);
    }

    #[test]
    fn rejects_directory_or_missing_input_before_spawning() {
        let dir = std::env::temp_dir();
        assert!(validate_and_canonicalize_media_input(&dir).is_err());
        assert!(validate_and_canonicalize_media_input(Path::new("-flag-looking-file")).is_err());
    }

    #[test]
    fn wrap_pcm16_mono_16khz_as_wav_builds_valid_header_and_trims_odd_byte() {
        let wav = wrap_pcm16_mono_16khz_as_wav(&[1, 2, 3, 4, 5]).unwrap();
        assert_eq!(wav.len(), 48);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(wav[4..8].try_into().unwrap()), 40);
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(u32::from_le_bytes(wav[16..20].try_into().unwrap()), 16);
        assert_eq!(u16::from_le_bytes(wav[20..22].try_into().unwrap()), 1);
        assert_eq!(u16::from_le_bytes(wav[22..24].try_into().unwrap()), 1);
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 16_000);
        assert_eq!(u32::from_le_bytes(wav[28..32].try_into().unwrap()), 32_000);
        assert_eq!(u16::from_le_bytes(wav[32..34].try_into().unwrap()), 2);
        assert_eq!(u16::from_le_bytes(wav[34..36].try_into().unwrap()), 16);
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(u32::from_le_bytes(wav[40..44].try_into().unwrap()), 4);
        assert_eq!(&wav[44..48], &[1, 2, 3, 4]);
    }

    fn write_synthetic_wav(path: &Path, samples: &[i16]) {
        let data_len = (samples.len() * 2) as u32;
        let riff_len = data_len + 36;
        let mut bytes = Vec::with_capacity(44 + data_len as usize);
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&riff_len.to_le_bytes());
        bytes.extend_from_slice(b"WAVE");
        bytes.extend_from_slice(b"fmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&16_000u32.to_le_bytes());
        bytes.extend_from_slice(&32_000u32.to_le_bytes());
        bytes.extend_from_slice(&2u16.to_le_bytes());
        bytes.extend_from_slice(&16u16.to_le_bytes());
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&data_len.to_le_bytes());
        for &s in samples {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        fs::write(path, bytes).unwrap();
    }

    #[tokio::test]
    async fn converts_probes_windows_and_extracts_waveform_peaks_with_system_ffmpeg() {
        let ffmpeg_path = Path::new("/usr/bin/ffmpeg");
        if !ffmpeg_path.exists() {
            return;
        }

        let version = probe_ffmpeg_version(ffmpeg_path).await.unwrap();
        assert!(
            version.to_ascii_lowercase().contains("ffmpeg"),
            "unexpected version: {version}"
        );

        let temp_dir =
            std::env::temp_dir().join(format!("easysrt_ffmpeg_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&temp_dir).unwrap();

        let src_audio = temp_dir.join("synth_input.wav");
        let out_wav = temp_dir.join("converted_16k.wav");

        // Build a 2.0s synthetic 16 kHz mono WAV: first 1.0s silent, second 1.0s 440 Hz tone
        let mut pcm = vec![0i16; 32_000];
        for (i, slot) in pcm[16_000..].iter_mut().enumerate() {
            let t = (i as f64) / 16_000.0;
            *slot = ((std::f64::consts::TAU * 440.0 * t).sin() * 22_000.0) as i16;
        }
        write_synthetic_wav(&src_audio, &pcm);

        // 1. Metadata duration probe (zero decode)
        let probed_ms = probe_media_duration_ms(ffmpeg_path, &src_audio)
            .await
            .unwrap();
        assert!(
            (1960..=2040).contains(&probed_ms),
            "expected ~2000ms probed duration, got {probed_ms}ms"
        );

        // 2. Full WAV conversion
        let cancel = Arc::new(AtomicBool::new(false));
        let converted = convert_to_16khz_mono_wav(ffmpeg_path, &src_audio, &out_wav, &cancel)
            .await
            .unwrap();
        assert!(converted.wav_path.exists());
        assert!(
            (1980..=2020).contains(&converted.duration_ms),
            "expected ~2000ms, got {}ms",
            converted.duration_ms
        );

        // 3. Sparse window extraction (0.5s window starting at 1.0s)
        let window_wav = temp_dir.join("window.wav");
        let win_ms = extract_pcm16_window_wav(
            ffmpeg_path,
            &src_audio,
            &window_wav,
            1.0,
            0.5,
            &cancel,
        )
        .await
        .unwrap();
        assert!(window_wav.is_file());
        assert!(
            (460..=540).contains(&win_ms),
            "expected ~500ms window, got {win_ms}ms"
        );

        // 4. Streaming waveform peaks
        let (peaks, peaks_dur_ms) = extract_waveform_peaks(ffmpeg_path, &src_audio, 200, &cancel)
            .await
            .unwrap();
        assert_eq!(peaks.len(), 200);
        assert!(
            (1980..=2020).contains(&peaks_dur_ms),
            "expected ~2000ms peaks duration, got {peaks_dur_ms}ms"
        );
        assert!(peaks.iter().all(|&p| p.is_finite() && (0.0..=1.0).contains(&p)));

        let first_half_max = peaks[..90]
            .iter()
            .copied()
            .fold(0.0_f32, f32::max);
        let second_half_avg =
            peaks[110..].iter().copied().sum::<f32>() / (peaks[110..].len() as f32);
        assert!(
            first_half_max < 0.05,
            "Expected quiet first half < 0.05, got {first_half_max}"
        );
        assert!(
            second_half_avg > 0.75,
            "Expected loud second half > 0.75, got {second_half_avg}"
        );

        // 5. Playback WAV extraction (valid RIFF/WAVE header + exact 2.0s PCM16 payload)
        let playback_wav = extract_playback_wav_bytes(ffmpeg_path, &src_audio, &cancel)
            .await
            .unwrap();
        assert!(playback_wav.len() > 44);
        assert_eq!(&playback_wav[0..4], b"RIFF");
        assert_eq!(&playback_wav[8..12], b"WAVE");
        let riff_len = u32::from_le_bytes(playback_wav[4..8].try_into().unwrap()) as usize;
        let data_len = u32::from_le_bytes(playback_wav[40..44].try_into().unwrap()) as usize;
        assert_eq!(riff_len + 8, playback_wav.len());
        assert_eq!(data_len + 44, playback_wav.len());
        assert!(
            (1960..=2040).contains(&compute_pcm16_mono_16khz_duration_ms(playback_wav.len() as u64)),
            "expected ~2000ms playback wav duration"
        );

        // 6. Compact playback audio extraction (prefers 64 kbps mono MP3 with Xing header, falls back to WAV)
        let playback_temp_dir = temp_dir.join("playback");
        let playback_compact =
            extract_playback_audio_bytes(ffmpeg_path, &src_audio, &playback_temp_dir, &cancel)
                .await
                .unwrap();
        assert!(playback_compact.len() > 64);
        let looks_like_mp3 = playback_compact.starts_with(b"ID3")
            || (playback_compact[0] == 0xFF && (playback_compact[1] & 0xE0) == 0xE0);
        let looks_like_wav =
            playback_compact.len() > 44 && &playback_compact[0..4] == b"RIFF" && &playback_compact[8..12] == b"WAVE";
        assert!(
            looks_like_mp3 || looks_like_wav,
            "expected valid MP3 or WAV header from extract_playback_audio_bytes"
        );
        if looks_like_mp3 {
            let hdr_scan_len = playback_compact.len().min(4096);
            let has_xing_or_info = playback_compact[..hdr_scan_len]
                .windows(4)
                .any(|w| w == b"Xing" || w == b"Info");
            assert!(
                has_xing_or_info,
                "expected seekable Xing/Info header in transcoded playback MP3"
            );
        }

        // 7. Playback temp file creation lands inside caller-supplied temp_dir with 0600 permissions
        let (playback_file, _) =
            extract_playback_audio_to_file(ffmpeg_path, &src_audio, &playback_temp_dir, &cancel)
                .await
                .unwrap();
        assert_eq!(playback_file.parent(), Some(playback_temp_dir.as_path()));
        assert!(playback_file.is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&playback_file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "expected 0600 on playback file, got {mode:o}");
        }
        let _ = fs::remove_file(&playback_file);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn mp3_has_seek_header_detects_xing_after_id3_and_rejects_raw_mp3() {
        let temp_dir =
            std::env::temp_dir().join(format!("easysrt_mp3_xing_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&temp_dir).unwrap();

        let raw_mp3 = temp_dir.join("raw_no_xing.mp3");
        let mut raw_bytes = vec![0u8; 256];
        raw_bytes[0] = 0xFF;
        raw_bytes[1] = 0xFB;
        raw_bytes[2] = 0x94;
        raw_bytes[3] = 0x44;
        fs::write(&raw_mp3, &raw_bytes).unwrap();
        assert!(!mp3_has_seek_header(&raw_mp3));

        // 16-byte ID3v2.3 header with synchsafe size = 20 bytes, followed by MP3 frame + "Info" tag
        let id3_info_mp3 = temp_dir.join("with_id3_info.mp3");
        let mut with_id3 = Vec::new();
        with_id3.extend_from_slice(b"ID3\x03\x00\x00\x00\x00\x00\x14");
        with_id3.extend_from_slice(&[0x55u8; 20]); // 20-byte ID3 payload
        with_id3.extend_from_slice(&[0xFF, 0xFB, 0x94, 0x44]);
        with_id3.extend_from_slice(&[0u8; 32]);
        with_id3.extend_from_slice(b"Info");
        with_id3.extend_from_slice(&[0u8; 64]);
        fs::write(&id3_info_mp3, &with_id3).unwrap();
        assert!(mp3_has_seek_header(&id3_info_mp3));

        let ffmpeg_path = Path::new("/usr/bin/ffmpeg");
        if ffmpeg_path.exists() {
            // Encode a real 1.5s MP3 without Xing (`-write_xing 0`), verify detection = false,
            // then remux losslessly via `remux_mp3_with_xing_header` and verify `Info`/`Xing` added.
            let wav_src = temp_dir.join("tone.wav");
            let mut pcm = vec![0i16; 24_000];
            for (i, slot) in pcm.iter_mut().enumerate() {
                *slot = ((std::f64::consts::TAU * 440.0 * (i as f64 / 16_000.0)).sin() * 12_000.0) as i16;
            }
            write_synthetic_wav(&wav_src, &pcm);

            let no_xing_mp3 = temp_dir.join("real_no_xing.mp3");
            let status = std::process::Command::new(ffmpeg_path)
                .args([
                    "-nostdin",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                ])
                .arg(&wav_src)
                .args([
                    "-ac",
                    "1",
                    "-ar",
                    "48000",
                    "-c:a",
                    "libmp3lame",
                    "-b:a",
                    "128k",
                    "-write_xing",
                    "0",
                    "-y",
                ])
                .arg(&no_xing_mp3)
                .status();

            if let Ok(st) = status {
                if st.success() {
                    assert!(!mp3_has_seek_header(&no_xing_mp3));
                    let cancel = Arc::new(AtomicBool::new(false));
                    let playback_temp_dir = temp_dir.join("playback");
                    let remuxed_path = remux_mp3_with_xing_to_file(
                        ffmpeg_path,
                        &no_xing_mp3,
                        &playback_temp_dir,
                        &cancel,
                    )
                    .await
                    .unwrap();
                    assert_eq!(remuxed_path.parent(), Some(playback_temp_dir.as_path()));
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        let mode = fs::metadata(&remuxed_path).unwrap().permissions().mode() & 0o777;
                        assert_eq!(mode, 0o600, "expected 0600 on remuxed file, got {mode:o}");
                    }
                    let _ = fs::remove_file(&remuxed_path);

                    let remuxed = remux_mp3_with_xing_header(
                        ffmpeg_path,
                        &no_xing_mp3,
                        &playback_temp_dir,
                        &cancel,
                    )
                    .await
                    .unwrap();
                    assert!(
                        remuxed[..remuxed.len().min(4096)]
                            .windows(4)
                            .any(|w| w == b"Xing" || w == b"Info"),
                        "expected Xing/Info frame after remux_mp3_with_xing_header"
                    );
                }
            }
        }

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn concat_clips_to_16khz_mono_wav_joins_heterogeneous_wavs_with_gap_and_validates_inputs() {
        let ffmpeg_path = Path::new("/usr/bin/ffmpeg");
        if !ffmpeg_path.exists() {
            return;
        }

        let temp_dir = std::env::temp_dir().join(format!(
            "easysrt_concat_test_{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&temp_dir).unwrap();

        // Clip 1: 1.0s 16 kHz mono WAV with 440 Hz tone (filename has special chars to prove index-only filter_complex)
        let clip1_wav = temp_dir.join("01_part;with[special].wav");
        let mut pcm1 = vec![0i16; 16_000];
        for (i, slot) in pcm1.iter_mut().enumerate() {
            *slot = ((std::f64::consts::TAU * 440.0 * (i as f64 / 16_000.0)).sin() * 18_000.0) as i16;
        }
        write_synthetic_wav(&clip1_wav, &pcm1);

        // Clip 2: 1.0s 44.1 kHz stereo WAV generated via ffmpeg
        let clip2_wav = temp_dir.join("02_stereo.wav");
        let gen_status = std::process::Command::new(ffmpeg_path)
            .args([
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=660:sample_rate=44100:duration=1",
                "-ac",
                "2",
                "-y",
            ])
            .arg(&clip2_wav)
            .status()
            .unwrap();
        assert!(gen_status.success());

        let out_wav = temp_dir.join("sequence.16k.wav");
        let clips = vec![
            TimelineAudioClip {
                clip_id: "c1".to_string(),
                audio_path: clip1_wav.to_string_lossy().into_owned(),
                audio_file_name: "01_part;with[special].wav".to_string(),
                timeline_start_ms: 0,
                duration_ms: 1_000,
                gap_before_ms: 0,
            },
            TimelineAudioClip {
                clip_id: "c2".to_string(),
                audio_path: clip2_wav.to_string_lossy().into_owned(),
                audio_file_name: "02_stereo.wav".to_string(),
                timeline_start_ms: 1_500,
                duration_ms: 1_000,
                gap_before_ms: 500,
            },
        ];

        let cancel = AtomicBool::new(false);
        concat_clips_to_16khz_mono_wav(ffmpeg_path, &clips, &out_wav, &cancel).unwrap();
        assert!(out_wav.is_file());
        validate_pcm16_mono_16khz_wav_file(&out_wav).unwrap();

        let meta = fs::metadata(&out_wav).unwrap();
        let dur_ms = compute_pcm16_mono_16khz_duration_ms(meta.len());
        assert!(
            (2440..=2560).contains(&dur_ms),
            "expected ~2500ms concatenated WAV (1000 + 500 gap + 1000), got {dur_ms}ms"
        );

        // Verify middle gap (1100ms..1400ms) is silent and clip 2 (1600ms..2400ms) has tone energy
        let bytes = fs::read(&out_wav).unwrap();
        let pcm_bytes = &bytes[44..];
        let sample_at = |ms: usize| -> i16 {
            let idx = (ms * 16) * 2;
            i16::from_le_bytes([pcm_bytes[idx], pcm_bytes[idx + 1]])
        };
        let clip1_peak = (100..900).map(|ms| sample_at(ms).abs()).max().unwrap_or(0);
        assert!(clip1_peak > 5_000, "expected audio in clip 1, got peak {clip1_peak}");
        let gap_peak = (1100..1400).map(|ms| sample_at(ms).abs()).max().unwrap_or(0);
        assert!(gap_peak < 100, "expected silent gap, got peak {gap_peak}");
        let clip2_peak = (1600..2400).map(|ms| sample_at(ms).abs()).max().unwrap_or(0);
        assert!(clip2_peak > 1_000, "expected audio in clip 2, got peak {clip2_peak}");

        // Reject disallowed extensions (.json) and pre-cancelled runs with RAII cleanup
        let bad_file = temp_dir.join("not_media.json");
        fs::write(&bad_file, b"{}").unwrap();
        let bad_clips = vec![TimelineAudioClip {
            clip_id: "bad".to_string(),
            audio_path: bad_file.to_string_lossy().into_owned(),
            audio_file_name: "not_media.json".to_string(),
            timeline_start_ms: 0,
            duration_ms: 100,
            gap_before_ms: 0,
        }];
        let bad_out = temp_dir.join("bad_out.wav");
        assert!(concat_clips_to_16khz_mono_wav(ffmpeg_path, &bad_clips, &bad_out, &cancel).is_err());
        assert!(!bad_out.exists());

        let pre_cancelled = AtomicBool::new(true);
        let cancel_out = temp_dir.join("cancelled.wav");
        assert!(
            concat_clips_to_16khz_mono_wav(ffmpeg_path, &clips, &cancel_out, &pre_cancelled).is_err()
        );
        assert!(!cancel_out.exists());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn concat_clips_rejects_excessive_clip_count_and_cumulative_gap() {
        let dummy_ffmpeg = Path::new("/nonexistent/ffmpeg");
        let cancel = AtomicBool::new(false);
        let out_wav = std::env::temp_dir().join(format!(
            "easysrt_concat_limit_{}.wav",
            uuid::Uuid::new_v4()
        ));

        let too_many_clips: Vec<TimelineAudioClip> = (0..=MAX_TIMELINE_CLIPS)
            .map(|i| TimelineAudioClip {
                clip_id: format!("c-{i}"),
                audio_path: format!("/tmp/clip_{i}.wav"),
                audio_file_name: format!("clip_{i}.wav"),
                timeline_start_ms: 0,
                duration_ms: 1_000,
                gap_before_ms: 0,
            })
            .collect();
        assert_eq!(too_many_clips.len(), 65);
        let err_count =
            concat_clips_to_16khz_mono_wav(dummy_ffmpeg, &too_many_clips, &out_wav, &cancel)
                .unwrap_err();
        assert!(
            err_count.to_string().contains("exceeds maximum allowed"),
            "unexpected error for 65 clips: {err_count:#}"
        );

        let excessive_gap_clips = vec![
            TimelineAudioClip {
                clip_id: "g1".to_string(),
                audio_path: "/tmp/g1.wav".to_string(),
                audio_file_name: "g1.wav".to_string(),
                timeline_start_ms: 0,
                duration_ms: 1_000,
                gap_before_ms: 2_000_000,
            },
            TimelineAudioClip {
                clip_id: "g2".to_string(),
                audio_path: "/tmp/g2.wav".to_string(),
                audio_file_name: "g2.wav".to_string(),
                timeline_start_ms: 2_001_000,
                duration_ms: 1_000,
                gap_before_ms: 1_600_001,
            },
        ];
        let err_gap =
            concat_clips_to_16khz_mono_wav(dummy_ffmpeg, &excessive_gap_clips, &out_wav, &cancel)
                .unwrap_err();
        assert!(
            err_gap.to_string().contains("Total sequence gap"),
            "unexpected error for cumulative gap: {err_gap:#}"
        );
        assert!(!out_wav.exists());
    }
}
