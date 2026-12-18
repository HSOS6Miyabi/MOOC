# Windows Java judge captures

SmartCourse 0.1.4 accepts an optional PNG in the trusted Java execution response at `run.window_png`. Runtime discovery and non-image response data remain capped at 2 MiB; the extra allowance (up to 16 MiB Base64, 18 MiB total envelope) applies only to that field. The server decodes the image, checks its PNG format and bounds raster dimensions and decoded bytes before storing it. A missing capture is normal for a console program. An invalid reply is an execution-service failure, not a zero grade.

Teacher trial and permitted attempt-run results can display one capture. A staff judge-job result can show it; score records do not store a second image, and student grading views do not render the staff-only capture. Browser code uses a PNG data URL, never a runtime-supplied URL.

Deployment: run the release binary from the pinned image. A legacy bind mount over `/usr/local/bin/smartcourse` silently replaces the binary and its compiled migrations, regardless of the container image tag. Keep mounts for application data and other important configuration unchanged. Check digest, active binary, worker role, then use a synthetic Java run to check execution. Runtime-list health alone does not validate Windows startup or screenshot capture.
