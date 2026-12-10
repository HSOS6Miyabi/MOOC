import argparse
import json
import os
from pathlib import Path
import stat


def device_configuration(service, create_links=False):
    devices = sorted(Path('/dev').glob('nvidia[0-9]*'))
    devices.extend(Path('/dev') / name for name in ('nvidiactl', 'nvidia-uvm', 'nvidia-uvm-tools') if (Path('/dev') / name).exists())
    devices = [path for path in devices if stat.S_ISCHR(path.stat().st_mode)]
    if not devices or not Path('/dev/nvidiactl').exists():
        raise RuntimeError('NVIDIA device nodes are unavailable')
    majors = set()
    for device in devices:
        value = device.stat().st_rdev
        major, minor = os.major(value), os.minor(value)
        majors.add(major)
        if create_links:
            directory = Path('/dev/char')
            directory.mkdir(exist_ok=True)
            link = directory / f'{major}:{minor}'
            if not link.exists() and not link.is_symlink():
                link.symlink_to(device)
            elif not link.exists() or link.stat().st_rdev != value:
                raise RuntimeError('Existing device link refers to another device: ' + str(link))
    return {'services': {service: {
        'devices': [f'{device}:{device}:rwm' for device in devices],
        'device_cgroup_rules': [f'c {major}:* rwm' for major in sorted(majors)],
    }}}


def main():
    parser = argparse.ArgumentParser(description='Generate explicit NVIDIA device mappings for Docker Compose.')
    parser.add_argument('--service', choices=('encoder', 'media-worker'), default='encoder')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--create-device-links', action='store_true')
    args = parser.parse_args()
    if args.create_device_links and os.geteuid() != 0:
        raise SystemExit('Creating device links requires root')
    value = json.dumps(device_configuration(args.service, args.create_device_links), indent=2) + '\n'
    if args.output:
        if not args.output.is_absolute() or not args.output.parent.is_dir():
            raise SystemExit('Use an absolute output path in an existing configuration directory')
        args.output.write_text(value, encoding='utf-8')
    else:
        print(value, end='')


if __name__ == '__main__':
    main()
