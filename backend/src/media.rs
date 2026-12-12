use serde::{Deserialize, Serialize};

pub const X264_PRESETS: [&str; 9] = [
    "ultrafast",
    "superfast",
    "veryfast",
    "faster",
    "fast",
    "medium",
    "slow",
    "slower",
    "veryslow",
];

pub fn valid_x264_preset(value: &str) -> bool {
    X264_PRESETS.contains(&value)
}

pub fn video_arguments(options: &serde_json::Value) -> anyhow::Result<Vec<String>> {
    anyhow::ensure!(options.is_object(), "video options must be an object");
    for key in ["encoder", "preset"] {
        anyhow::ensure!(
            options[key].is_null() || options[key].is_string(),
            "invalid {key}"
        );
    }
    let encoder = options["encoder"].as_str().unwrap_or("libvpx-vp9");
    let number = |key: &str, default: u64, maximum: u64| -> anyhow::Result<u8> {
        let value = if options[key].is_null() {
            default
        } else {
            options[key]
                .as_u64()
                .ok_or_else(|| anyhow::anyhow!("invalid {key}"))?
        };
        anyhow::ensure!(value <= maximum, "invalid {key}");
        Ok(value as u8)
    };
    let mut arguments = match encoder {
        "libvpx-vp9" => Vp9Options {
            crf: number("crf", 24, 63)?,
            cpu_used: number("cpu_used", 2, 5)?,
        }
        .arguments()?,
        "libx264" => H264Options {
            crf: number("crf", 23, 51)?,
            preset: options["preset"].as_str().unwrap_or("medium").into(),
        }
        .arguments()?,
        "libx265" => H264Options {
            crf: number("crf", 23, 51)?,
            preset: options["preset"].as_str().unwrap_or("medium").into(),
        }
        .hevc_arguments()?,
        "h264_nvenc" | "hevc_nvenc" => {
            let preset = options["preset"].as_str().unwrap_or("p6");
            anyhow::ensure!(
                ["p1", "p2", "p3", "p4", "p5", "p6", "p7"].contains(&preset),
                "invalid preset"
            );
            vec![
                "-c:v".into(),
                encoder.into(),
                "-preset".into(),
                preset.into(),
                "-rc".into(),
                "vbr".into(),
                "-cq".into(),
                number("cq", 20, 51)?.to_string(),
                "-b:v".into(),
                "0".into(),
                "-c:a".into(),
                "aac".into(),
                "-movflags".into(),
                "+faststart".into(),
            ]
        }
        _ => anyhow::bail!("invalid encoder"),
    };
    if encoder == "hevc_nvenc" {
        arguments.extend([
            "-tag:v".into(),
            "hvc1".into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
        ]);
    }
    if !options["sample_seconds"].is_null() {
        let seconds = number("sample_seconds", 10, 60)?;
        anyhow::ensure!(seconds > 0, "invalid sample duration");
        arguments.extend(["-t".into(), seconds.to_string()]);
    }
    Ok(arguments)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Vp9Options {
    pub crf: u8,
    pub cpu_used: u8,
}
impl Default for Vp9Options {
    fn default() -> Self {
        Self {
            crf: 24,
            cpu_used: 2,
        }
    }
}
impl Vp9Options {
    pub fn arguments(&self) -> anyhow::Result<Vec<String>> {
        anyhow::ensure!(self.crf <= 63 && self.cpu_used <= 5, "invalid VP9 settings");
        Ok([
            "-c:v",
            "libvpx-vp9",
            "-b:v",
            "0",
            "-crf",
            &self.crf.to_string(),
            "-cpu-used",
            &self.cpu_used.to_string(),
            "-row-mt",
            "1",
            "-c:a",
            "libopus",
        ]
        .iter()
        .map(|v| v.to_string())
        .collect())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct H264Options {
    pub crf: u8,
    pub preset: String,
}
impl Default for H264Options {
    fn default() -> Self {
        Self {
            crf: 23,
            preset: "medium".into(),
        }
    }
}
impl H264Options {
    pub fn hevc_arguments(&self) -> anyhow::Result<Vec<String>> {
        self.arguments_for("libx265")
    }

    pub fn arguments(&self) -> anyhow::Result<Vec<String>> {
        self.arguments_for("libx264")
    }

    fn arguments_for(&self, encoder: &str) -> anyhow::Result<Vec<String>> {
        anyhow::ensure!(
            self.crf <= 51 && valid_x264_preset(&self.preset),
            "invalid CPU video encoding settings"
        );
        let mut arguments = vec![
            "-c:v".to_string(),
            encoder.to_string(),
            "-preset".to_string(),
            self.preset.clone(),
            "-crf".to_string(),
            self.crf.to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
            "-c:a".to_string(),
            "aac".to_string(),
            "-movflags".to_string(),
            "+faststart".to_string(),
        ];
        if encoder == "libx265" {
            arguments.extend(["-tag:v".to_string(), "hvc1".to_string()]);
        }
        Ok(arguments)
    }
}

#[cfg(test)]
mod tests {
    use super::{H264Options, Vp9Options};

    #[test]
    fn defaults_use_expected_crf_and_effort_without_scale_or_frame_rate_args() {
        let options = Vp9Options::default();
        assert_eq!(options.crf, 24);
        assert_eq!(options.cpu_used, 2);

        let arguments = options.arguments().expect("default VP9 options are valid");
        assert!(
            arguments
                .windows(2)
                .any(|pair| pair[0] == "-crf" && pair[1] == "24")
        );
        assert!(
            arguments
                .windows(2)
                .any(|pair| pair[0] == "-cpu-used" && pair[1] == "2")
        );
        assert!(!arguments.iter().any(|arg| arg == "-r"));
        assert!(!arguments.iter().any(|arg| arg == "-vf"));
        assert!(!arguments.iter().any(|arg| arg.contains("scale")));
    }

    #[test]
    fn hevc_cpu_uses_hvc1_and_aac() {
        let arguments = H264Options::default().hevc_arguments().unwrap();
        assert!(
            arguments
                .windows(2)
                .any(|pair| pair[0] == "-c:v" && pair[1] == "libx265")
        );
        assert!(
            arguments
                .windows(2)
                .any(|pair| pair[0] == "-tag:v" && pair[1] == "hvc1")
        );
        assert!(
            arguments
                .windows(2)
                .any(|pair| pair[0] == "-c:a" && pair[1] == "aac")
        );
        assert!(!arguments.iter().any(|arg| arg == "-r" || arg == "-vf"));
    }

    #[test]
    fn h264_defaults_use_browser_compatible_video_and_audio_settings() {
        let arguments = H264Options::default()
            .arguments()
            .expect("default H.264 options are valid");
        assert!(
            arguments
                .windows(2)
                .any(|pair| pair[0] == "-c:v" && pair[1] == "libx264")
        );
        assert!(
            arguments
                .windows(2)
                .any(|pair| pair[0] == "-pix_fmt" && pair[1] == "yuv420p")
        );
        assert!(
            arguments
                .windows(2)
                .any(|pair| pair[0] == "-c:a" && pair[1] == "aac")
        );
        assert!(
            arguments
                .windows(2)
                .any(|pair| pair[0] == "-movflags" && pair[1] == "+faststart")
        );
    }
}
