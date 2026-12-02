use serde::{Deserialize, Serialize};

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

#[cfg(test)]
mod tests {
    use super::Vp9Options;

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
}
