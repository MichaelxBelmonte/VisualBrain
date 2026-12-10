"""One read-only snapshot. The SSH client sends this program and its request on stdin."""
import contextlib
import json
import os
import stat


DIR = os.O_DIRECTORY | os.O_NOFOLLOW
LIMIT = 128 * 1024


@contextlib.contextmanager
def directory(root, parts):
    fd = os.dup(root)
    try:
        for part in parts:
            child = os.open(part, DIR, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def list_directory(fd, excluded):
    entries = []
    truncated = False
    with os.scandir(fd) as children:
        for number, child in enumerate(children):
            if number >= 10000:
                truncated = True
                break
            if child.name in excluded or not child.name.isprintable():
                continue
            try:
                info = child.stat(follow_symlinks=False)
            except FileNotFoundError:
                continue
            is_dir = stat.S_ISDIR(info.st_mode)
            if is_dir or stat.S_ISREG(info.st_mode):
                entries.append(dict(name=child.name, directory=is_dir, modified=int(info.st_mtime * 1000)))
    entries.sort(key=lambda e: (not e['directory'], 0 if e['directory'] else -e['modified'], e['name'].casefold()))
    return dict(entries=entries[:1000], truncated=truncated or len(entries) > 1000)


def read_file(root, parts, revision, tail):
    with directory(root, parts[:-1]) as parent:
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=parent)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            return dict(missing=True)
        version = '%d:%d:%d:%d' % (info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
        result = dict(revision=version, size=info.st_size)
        if version == revision:
            return result
        data = os.pread(fd, LIMIT, max(0, info.st_size - LIMIT) if tail else 0)
        if b'\x00' in data:
            result['binary'] = True
        else:
            if info.st_size > LIMIT:
                result['part'] = 'tail' if tail else 'head'
            result['text'] = data.decode('utf-8', errors='replace')
        return result
    finally:
        os.close(fd)


def snapshot(request):
    root = os.open(request['root'], DIR)
    try:
        with directory(root, request['dir']) as folder:
            result = list_directory(folder, request['excluded'])
        if request['file']:
            try:
                result['file'] = read_file(root, request['file'], request['revision'], request['tail'])
            except OSError:
                result['file'] = dict(missing=True)
        return result
    finally:
        os.close(root)


try:
    print(json.dumps(snapshot(request)))
except OSError:
    print(json.dumps(dict(error='directory')))
