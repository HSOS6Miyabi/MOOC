use std::{
    env, fs,
    process::{Command, ExitCode, Stdio},
};

fn run_real_libreoffice(arguments: &[String]) -> ExitCode {
    match Command::new("/usr/bin/libreoffice").args(arguments).status() {
        Ok(status) if status.success() => ExitCode::SUCCESS,
        Ok(status) => ExitCode::from(status.code().unwrap_or(1).clamp(1, 255) as u8),
        Err(error) => {
            eprintln!("could not launch the real LibreOffice binary: {error}");
            ExitCode::FAILURE
        }
    }
}

fn main() -> ExitCode {
    let arguments: Vec<String> = env::args().skip(1).collect();
    if arguments.iter().any(|argument| argument == "--version") {
        return run_real_libreoffice(&arguments);
    }

    let mode = fs::read_to_string("/test-tools/lo-mode").unwrap_or_else(|_| "normal".into());
    match mode.trim() {
        "timeout" => match Command::new("/bin/sleep")
            .arg("60")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
        {
            Ok(status) if status.success() => ExitCode::SUCCESS,
            Ok(status) => ExitCode::from(status.code().unwrap_or(1).clamp(1, 255) as u8),
            Err(error) => {
                eprintln!("could not launch the synthetic timeout process: {error}");
                ExitCode::FAILURE
            }
        },
        "normal" => run_real_libreoffice(&arguments),
        other => {
            eprintln!("unsupported synthetic LibreOffice mode: {other}");
            ExitCode::FAILURE
        }
    }
}
