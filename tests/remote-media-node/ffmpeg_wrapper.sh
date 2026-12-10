#!/bin/sh
set -eu

gpu_index=software
previous=
for argument in "$@"; do
    if [ "$previous" = "-gpu" ]; then
        gpu_index=$argument
    fi
    previous=$argument
done

printf '%s\n' "$gpu_index" >> /encoder-data/ffmpeg-gpu-assignments.log
ffmpeg_binary=$(command -v ffmpeg)
exec "$ffmpeg_binary" "$@"
