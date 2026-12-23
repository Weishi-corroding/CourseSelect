#!/usr/bin/env python3
"""Optional root-owned iSecSP broker. Never run by the web application itself.

The public application uses only its private Unix socket. Each account gets a
separate root, daemon and network namespace. Passwords enter the official CLI
through a terminal with echo disabled, never through argv or a shell command.
"""
import argparse
import base64
import http.client
import http.server
import json
import os
from pathlib import Path
import queue
import re
import select
import signal
import shutil
import socket
import socketserver
import ssl
import stat
import struct
import subprocess
import threading
import time
import urllib.parse
import zlib

BASE = Path('/opt/isecsp')
RUN = Path('/run/courseselect-vpn')
VPN_HOST = 'vvpn.dhu.edu.cn'
ORIGINS = {'https://cas.dhu.edu.cn', 'https://jwgl.dhu.edu.cn'}
MAX_BODY = 2 * 1024 * 1024
MAX_RESPONSE = 16 * 1024 * 1024
SLICE = 'isecsp-lab.slice'
CLI = '/opt/iSecSP/vpn_cmdline'


class Failure(Exception):
    def __init__(self, code):
        self.code = code


def validate_key(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-f0-9]{64}', value):
        raise Failure('INVALID')
    return value


def credential(value, maximum):
    if not isinstance(value, str) or not value or len(value) > maximum or any(c in value for c in '\x00\r\n'):
        raise Failure('INVALID')
    return value


def checked_url(value):
    if not isinstance(value, str) or len(value) > 8192:
        raise Failure('INVALID')
    url = urllib.parse.urlsplit(value)
    if f'{url.scheme}://{url.netloc}' not in ORIGINS or url.username or url.password:
        raise Failure('INVALID')
    return url


def run(args, timeout=20):
    result = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=timeout)
    if result.returncode:
        raise Failure('UNAVAILABLE')
    return result.stdout.decode('utf-8', 'replace').strip()


def tunnel_connector(device):
    """Bind school TCP sockets to the VPN device, including after route changes."""
    def connect(address, timeout=65, source_address=None):
        host, port = address
        failure = OSError('VPN destination is unavailable')
        for family, kind, proto, _, target in socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM):
            channel = socket.socket(family, kind, proto)
            try:
                run(['ip', 'route', 'replace', target[0] + '/32', 'dev', device])
                channel.settimeout(timeout)
                channel.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, device.encode() + b'\0')
                if source_address:
                    channel.bind(source_address)
                channel.connect(target)
                return channel
            except OSError as error:
                failure = error
                channel.close()
            except Failure:
                channel.close()
                failure = OSError('VPN route is unavailable')
            except Exception:
                channel.close()
                raise
        raise failure
    return connect


class NativeLogin:
    """Drive only the official client's password/challenge prompts."""
    prompt = re.compile(r'input password(?: for [^\r\n:]{1,120})?\s*:\s*$', re.I)

    def __init__(self, username, password, status, executable=CLI):
        import pty
        import termios
        master, slave = pty.openpty()
        attrs = termios.tcgetattr(slave)
        attrs[3] &= ~(termios.ECHO | termios.ECHONL)
        termios.tcsetattr(slave, termios.TCSANOW, attrs)
        self.password = bytearray(credential(password, 512).encode('utf-8'))
        self.child = subprocess.Popen([executable, '--host', VPN_HOST, '--user', credential(username, 128),
            '--bandwidth', '3000,3000', '-v', '/etc/ssl/certs/ca-certificates.crt', '--loglevel', 'error'], stdin=slave, stdout=slave,
            stderr=slave, close_fds=True, start_new_session=True,
            env={**os.environ, 'LD_LIBRARY_PATH': '/opt/iSecSP', 'HOME': '/var/lib/isecsp'})
        os.close(slave)
        self.master = master
        self.status = status
        self.buffer = ''
        self.sent_password = False
        self.pending = False
        self.expires_at = 0
        self.closed = False

    def forget_password(self):
        self.password[:] = b'\0' * len(self.password)
        self.password.clear()

    def advance(self, code=None):
        verifying = code is not None
        if verifying:
            if not self.pending or time.time() * 1000 >= self.expires_at:
                raise Failure('EXPIRED')
            if not isinstance(code, str) or not re.fullmatch(r'\d{6}', code):
                raise Failure('VERIFY')
            os.write(self.master, code.encode() + b'\n')
            self.pending = False
        deadline = time.monotonic() + 60
        next_status = 0
        while time.monotonic() < deadline:
            if time.monotonic() >= next_status:
                if self.status():
                    self.forget_password()
                    return {'ok': True, 'state': 'connected'}
                next_status = time.monotonic() + 0.5
            ready, _, _ = select.select([self.master], [], [], 0.1)
            if ready:
                try:
                    data = os.read(self.master, 4096)
                except OSError:
                    data = b''
                if data:
                    self.buffer = (self.buffer + data.decode('utf-8', 'replace'))[-8192:]
                    # No raw client output is returned or written to broker logs.
                    if self.prompt.search(self.buffer):
                        self.buffer = ''
                        if not self.sent_password:
                            os.write(self.master, self.password + b'\n')
                            self.forget_password()
                            self.sent_password = True
                        else:
                            self.pending = True
                            self.expires_at = int(time.time() * 1000) + 5 * 60_000
                            if verifying:
                                raise Failure('VERIFY')
                            return {'ok': True, 'state': 'challenge', 'expiresAt': self.expires_at}
            if self.child.poll() is not None:
                if self.status():
                    self.forget_password()
                    return {'ok': True, 'state': 'connected'}
                raise Failure('AUTH' if self.sent_password else 'NETWORK')
        raise Failure('NETWORK')

    def close(self):
        if self.closed:
            return
        self.closed = True
        self.forget_password()
        if self.child.poll() is None:
            self.child.terminate()
            try:
                self.child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.child.kill()
                self.child.wait(timeout=3)
        os.close(self.master)


class Worker:
    def __init__(self):
        self.login = None
        self.connected = False
        self.tunnel_device = None
        self.lock = threading.Lock()
        self.connections = {}
        self.pool_lock = threading.Lock()
        self.last_used = time.monotonic()

    def status(self):
        try:
            text = run([CLI, '--status'], timeout=3)
            return bool(re.search(r'VPN Status:\s*connected\b', text, re.I))
        except (Failure, subprocess.TimeoutExpired, OSError):
            return False

    def close(self):
        self.connected = False
        self.tunnel_device = None
        if self.login:
            self.login.close()
            self.login = None
        try:
            run([CLI, '--stop'], timeout=5)
        except (Failure, subprocess.TimeoutExpired, OSError):
            pass
        with self.pool_lock:
            for pool in self.connections.values():
                while not pool.empty():
                    pool.get_nowait().close()
            self.connections.clear()

    def call(self, value):
        self.last_used = time.monotonic()
        action = value.get('action')
        if action == 'request':
            return self.fetch(value.get('request'))
        with self.lock:
            if action == 'login':
                username = credential(value.get('username'), 128)
                password = credential(value.get('password'), 512)
                self.close()
                self.login = NativeLogin(username, password, self.status)
                try:
                    result = self.login.advance()
                except Failure:
                    self.close()
                    raise
            elif action == 'verify' and self.login:
                try:
                    result = self.login.advance(value.get('code'))
                except Failure as error:
                    if error.code != 'VERIFY':
                        self.close()
                    raise
            elif action == 'close':
                self.close()
                return {'ok': True, 'state': 'idle'}
            else:
                raise Failure('INVALID')
            self.connected = result.get('state') == 'connected'
            if self.connected:
                links = json.loads(run(['ip', '-d', '-j', 'link', 'show']))
                self.tunnel_device = next((link['ifname'] for link in links
                    if link.get('ifname') not in {'lo', 'tap0'} and
                    link.get('linkinfo', {}).get('info_kind') in {'tun', 'wireguard', 'vti', 'xfrm'}), None)
                if not self.tunnel_device:
                    self.close()
                    raise Failure('UNSUPPORTED')
            return result

    def fetch(self, value):
        if not self.connected or not self.tunnel_device:
            raise Failure('DOWN')
        if not isinstance(value, dict):
            raise Failure('INVALID')
        url = checked_url(value.get('url'))
        method = value.get('method')
        if method not in {'GET', 'HEAD', 'POST'}:
            raise Failure('INVALID')
        try:
            body = base64.b64decode(value.get('body', ''), validate=True)
        except (ValueError, TypeError):
            raise Failure('INVALID')
        if len(body) > MAX_BODY:
            raise Failure('INVALID')
        raw_headers = value.get('headers', [])
        if not isinstance(raw_headers, list) or len(raw_headers) > 64:
            raise Failure('INVALID')
        headers = {}
        for pair in raw_headers:
            if not isinstance(pair, list) or len(pair) != 2 or not all(isinstance(v, str) for v in pair):
                raise Failure('INVALID')
            key, val = pair
            if not re.fullmatch(r'[!#$%&\x27*+.^_`|~0-9a-zA-Z-]+', key) or '\r' in val or '\n' in val or len(val) > 32768:
                raise Failure('INVALID')
            if key.lower() not in {'host', 'connection', 'content-length', 'transfer-encoding', 'proxy-authorization', 'accept-encoding'}:
                headers[key] = val
        headers['Accept-Encoding'] = 'identity'
        host = url.hostname
        with self.pool_lock:
            pool = self.connections.setdefault(host, queue.Queue(maxsize=16))
            try:
                connection = pool.get_nowait()
            except queue.Empty:
                connection = http.client.HTTPSConnection(host, 443, timeout=65, context=ssl.create_default_context())
                connection._create_connection = tunnel_connector(self.tunnel_device)
        reusable = False
        try:
            connection.request(method, urllib.parse.urlunsplit(('', '', url.path or '/', url.query, '')), body=body or None, headers=headers)
            response = connection.getresponse()
            payload = response.read(MAX_RESPONSE + 1)
            if len(payload) > MAX_RESPONSE:
                raise Failure('NETWORK')
            encoding = response.getheader('Content-Encoding', '').lower()
            if encoding in {'gzip', 'deflate'}:
                decoder = zlib.decompressobj(31 if encoding == 'gzip' else zlib.MAX_WBITS)
                payload = decoder.decompress(payload, MAX_RESPONSE + 1)
                if len(payload) > MAX_RESPONSE or not decoder.eof:
                    raise Failure('NETWORK')
            elif encoding and encoding != 'identity':
                raise Failure('NETWORK')
            response_headers = [[k, v] for k, v in response.getheaders()
                if k.lower() not in {'connection', 'transfer-encoding', 'content-encoding', 'content-length'}]
            reusable = not response.will_close
            return {'ok': True, 'response': {'status': response.status, 'headers': response_headers,
                'body': base64.b64encode(payload).decode('ascii')}}
        except (OSError, http.client.HTTPException):
            # A write may already have reached the school: never replay it here.
            self.connected = self.status()
            if not self.connected:
                self.tunnel_device = None
            raise Failure('NETWORK')
        finally:
            if reusable:
                try:
                    pool.put_nowait(connection)
                except queue.Full:
                    connection.close()
            else:
                connection.close()


class UnixConnection(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__('localhost', timeout=68)
        self.path = str(path)

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


class Profile:
    def __init__(self, key):
        self.key = validate_key(key)
        self.name = 'cs-vpn-' + key[:24]
        self.directory = BASE / 'sessions' / key
        self.root = self.directory / 'root'
        self.channel = RUN / 'workers' / key[:32]
        self.units = [self.name + '-worker', self.name + '-core', self.name + '-egress']
        self.last_used = time.monotonic()

    def unit(self, name, command, properties):
        args = ['systemd-run', '--quiet', '--collect', '--unit=' + self.name + '-' + name,
                '--property=Slice=' + SLICE, '--property=Restart=no', '--property=LimitCORE=0',
                '--property=LimitFSIZE=8388608', '--property=StandardOutput=null', '--property=StandardError=null']
        for key, value in properties.items():
            for item in value if isinstance(value, list) else [value]:
                args.append('--property=' + key + '=' + item)
        run(args + command)

    def start(self):
        if self.directory.exists():
            raise Failure('UNAVAILABLE')
        self.directory.mkdir(parents=True, mode=0o700)
        for part in ['upper', 'work', 'root']:
            (self.directory / part).mkdir(mode=0o700)
        run(['mount', '-t', 'overlay', '-o', 'nosuid,nodev,lowerdir=' + str(BASE / 'payload') +
            ',upperdir=' + str(self.directory / 'upper') + ',workdir=' + str(self.directory / 'work'), 'overlay', str(self.root)])
        for part in ['bin', 'sbin', 'etc', 'proc', 'sys', 'dev', 'lib64', 'lib/x86_64-linux-gnu',
                     'usr/lib/x86_64-linux-gnu', 'usr/lib/python3.12', 'usr/local/lib/courseselect-vpn',
                     'usr/bin', 'usr/sbin', 'var/lib/isecsp', 'var/log/iSecSP', 'var/lib/endsec', 'run/csvpn', 'tmp']:
            (self.root / part).mkdir(parents=True, exist_ok=True)
        os.chmod(self.root / 'tmp', 0o1777)
        for tool in ['bash', 'dash', 'env', 'id', 'grep', 'sed', 'awk', 'ip', 'cat', 'uname', 'date', 'mkdir', 'rm', 'chmod', 'ln', 'ps', 'sleep']:
            source = shutil.which(tool)
            if source:
                shutil.copyfile(os.path.realpath(source), self.root / 'usr/bin' / tool)
                os.chmod(self.root / 'usr/bin' / tool, 0o755)
                (self.root / 'bin' / tool).symlink_to('/usr/bin/' + tool)
        (self.root / 'bin/sh').symlink_to('/usr/bin/dash')
        (self.root / 'sbin/ip').symlink_to('/usr/bin/ip')
        (self.root / 'var/run').symlink_to('/run')
        (self.root / 'etc/passwd').write_text('root:x:0:0:VPN:/var/lib/isecsp:/bin/bash\n')
        (self.root / 'etc/group').write_text('root:x:0:\n')
        (self.root / 'etc/resolv.conf').write_text('nameserver 10.0.2.3\noptions timeout:2 attempts:2\n')
        for part in ['hosts', 'nsswitch.conf', 'os-release']:
            shutil.copyfile('/etc/' + part, self.root / 'etc' / part)
        self.channel.mkdir(parents=True, mode=0o700)
        run(['ip', 'netns', 'add', self.name])
        run(['ip', '-n', self.name, 'link', 'set', 'lo', 'up'])
        self.unit('egress', [str(BASE / 'tools/usr/bin/slirp4netns'), '--configure', '--enable-seccomp',
            '--disable-host-loopback', '--mtu=1500', '--netns-type=path', '/run/netns/' + self.name, 'tap0'], {
                'NetworkNamespacePath': '/run/netns/isecsp-lab', 'NoNewPrivileges': 'yes', 'ProtectSystem': 'strict',
                'CapabilityBoundingSet': 'CAP_SYS_ADMIN CAP_NET_ADMIN CAP_NET_RAW CAP_SETPCAP',
                'ProtectHome': 'yes', 'BindReadOnlyPaths': str(BASE / 'resolv.conf') + ':/etc/resolv.conf',
                'Environment': 'LD_LIBRARY_PATH=' + str(BASE / 'tools/usr/lib/x86_64-linux-gnu')})
        for _ in range(50):
            try:
                run(['ip', '-n', self.name, 'link', 'show', 'tap0'], timeout=2)
                break
            except Failure:
                time.sleep(0.1)
        else:
            raise Failure('NETWORK')
        libraries = ' '.join(path + ':' + path for path in ['/lib/x86_64-linux-gnu', '/usr/lib/x86_64-linux-gnu',
            '/lib64', '/etc/ssl/certs', '/usr/share/zoneinfo', '/usr/lib/python3.12', '/usr/bin/python3'])
        common = {'RootDirectory': str(self.root), 'NetworkNamespacePath': '/run/netns/' + self.name,
            'WorkingDirectory': '/opt/iSecSP', 'MountAPIVFS': 'yes', 'NoNewPrivileges': 'yes', 'ProtectSystem': 'strict',
            'ReadWritePaths': '+/opt/iSecSP +/var/lib +/var/log +/run +/tmp +/etc/resolv.conf',
            'ProtectHome': 'yes', 'ProtectKernelTunables': 'yes', 'ProtectKernelModules': 'yes',
            'ProtectKernelLogs': 'yes', 'ProtectControlGroups': 'yes', 'RestrictNamespaces': 'yes',
            'CapabilityBoundingSet': 'CAP_NET_ADMIN CAP_NET_RAW CAP_DAC_OVERRIDE CAP_CHOWN CAP_SETUID CAP_SETGID',
            'BindReadOnlyPaths': libraries, 'Environment': 'LD_LIBRARY_PATH=/opt/iSecSP HOME=/var/lib/isecsp HTTP_PROXY= HTTPS_PROXY= ALL_PROXY= http_proxy= https_proxy= all_proxy=',
            'DevicePolicy': 'closed', 'DeviceAllow': '/dev/net/tun rw', 'UMask': '0077'}
        self.unit('core', ['/usr/bin/env', '/usr/bin/isecspdaemon'], common)
        worker = {**common, 'BindReadOnlyPaths': libraries + ' ' + str(Path(__file__).resolve().parent) + ':/usr/local/lib/courseselect-vpn',
            'BindPaths': str(self.channel) + ':/run/csvpn',
            'DeviceAllow': ['/dev/net/tun rw', '/dev/ptmx rw', 'char-pts rw']}
        self.unit('worker', ['/usr/bin/python3', '/usr/local/lib/courseselect-vpn/bridge.py',
            '--worker', '/run/csvpn/rpc.sock'], worker)
        for _ in range(100):
            if (self.channel / 'rpc.sock').exists():
                return
            time.sleep(0.1)
        raise Failure('UNAVAILABLE')

    def call(self, value):
        self.last_used = time.monotonic()
        connection = UnixConnection(self.channel / 'rpc.sock')
        try:
            connection.request('POST', '/rpc', json.dumps(value).encode(), {'Content-Type': 'application/json'})
            response = connection.getresponse()
            data = response.read(24 * 1024 * 1024 + 1)
            if response.status != 200 or len(data) > 24 * 1024 * 1024:
                raise Failure('UNAVAILABLE')
            return json.loads(data)
        finally:
            connection.close()

    def close(self):
        if self.directory.is_symlink() or self.directory.parent.resolve() != (BASE / 'sessions').resolve() or self.directory.name != self.key:
            raise Failure('INVALID')
        for name in self.units:
            try:
                run(['systemctl', 'stop', name + '.service'], timeout=15)
            except Failure:
                if run(['systemctl', 'show', '-p', 'LoadState', '--value', name + '.service']) != 'not-found':
                    raise
        if Path('/run/netns', self.name).exists():
            run(['ip', 'netns', 'del', self.name])
        if subprocess.run(['mountpoint', '-q', str(self.root)], stdout=subprocess.DEVNULL).returncode == 0:
            run(['umount', str(self.root)])
        if self.directory.exists():
            shutil.rmtree(self.directory)
        if self.channel.parent == RUN / 'workers':
            shutil.rmtree(self.channel, ignore_errors=True)


def budget_available():
    if shutil.disk_usage(BASE).free < 32 * 1024 * 1024:
        return False
    group = run(['systemctl', 'show', '-p', 'ControlGroup', '--value', SLICE])
    used = int((Path('/sys/fs/cgroup') / group.lstrip('/') / 'memory.current').read_text())
    return used < 192 * 1024 * 1024


class Broker:
    def __init__(self, max_sessions=4, profile_factory=Profile, admit=budget_available):
        self.profiles = {}
        self.starting = {}
        self.closing = set()
        self.lock = threading.Lock()
        self.max_sessions = max_sessions
        self.profile_factory = profile_factory
        self.admit = admit
        self.stopping = False

    def call(self, value):
        if value.get('host') != VPN_HOST:
            raise Failure('INVALID')
        key = validate_key(value.get('key'))
        action = value.get('action')
        if action not in {'login', 'verify', 'request', 'close'}:
            raise Failure('INVALID')
        created = False
        with self.lock:
            if self.stopping:
                raise Failure('DOWN')
            if key in self.closing:
                raise Failure('DOWN')
            profile = self.profiles.get(key)
            if action == 'close':
                if profile:
                    self.closing.add(key)
            elif profile is None:
                if action != 'login':
                    raise Failure('DOWN')
                if len(self.profiles) >= self.max_sessions or not self.admit():
                    raise Failure('CAPACITY')
                credential(value.get('username'), 128)
                credential(value.get('password'), 512)
                profile = self.profile_factory(key)
                self.profiles[key] = profile
                self.starting[key] = threading.Event()
                created = True
            ready = self.starting.get(key)
        if created:
            try:
                profile.start()
            except Exception:
                try:
                    profile.close()
                except Exception:
                    pass
                with self.lock:
                    self.profiles.pop(key, None)
                raise Failure('UNAVAILABLE')
            finally:
                ready.set()
                with self.lock:
                    self.starting.pop(key, None)
        elif ready and not ready.wait(timeout=30):
            raise Failure('UNAVAILABLE')
        if action == 'close':
            if profile:
                try:
                    profile.close()
                finally:
                    with self.lock:
                        self.profiles.pop(key, None)
                        self.closing.discard(key)
            return {'ok': True, 'state': 'idle'}
        with self.lock:
            if self.profiles.get(key) is not profile:
                raise Failure('DOWN')
        return profile.call(value)

    def close(self):
        with self.lock:
            self.stopping = True
            pending = list(self.starting.values())
        for ready in pending:
            ready.wait(timeout=30)
        for key, profile in list(self.profiles.items()):
            try:
                profile.close()
                self.profiles.pop(key, None)
            except Exception:
                pass

    def reap(self):
        with self.lock:
            keys = [key for key, profile in self.profiles.items()
                if key not in self.starting and time.monotonic() - profile.last_used > 15 * 60]
        for key in keys:
            try:
                self.call({'host': VPN_HOST, 'key': key, 'action': 'close'})
            except Exception:
                pass


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def do_POST(self):
        try:
            if self.path != '/rpc':
                raise Failure('INVALID')
            if self.server.allowed_uid is not None:
                _, uid, _ = struct.unpack('3i', self.connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
                if uid != self.server.allowed_uid:
                    raise Failure('DENIED')
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 4 * 1024 * 1024:
                raise Failure('INVALID')
            value = json.loads(self.rfile.read(size))
            if not isinstance(value, dict):
                raise Failure('INVALID')
            result = self.server.target.call(value)
        except Failure as error:
            result = {'ok': False, 'error': error.code}
            self.close_connection = True
        except Exception:
            result = {'ok': False, 'error': 'UNAVAILABLE'}
            self.close_connection = True
        data = json.dumps(result).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    request_queue_size = 128

    def handle_error(self, request, client_address):
        pass

    def __init__(self, path, target, allowed_uid=None):
        self.target = target
        self.allowed_uid = allowed_uid
        super().__init__(str(path), Handler)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--worker')
    parser.add_argument('--serve')
    parser.add_argument('--app-user', default='courseselect')
    options = parser.parse_args()
    os.umask(0o077)
    if options.worker:
        target = Worker()
        server = Server(options.worker, target)
    elif options.serve:
        import fcntl
        import pwd
        if os.geteuid() != 0:
            raise SystemExit('The isolated VPN broker requires its dedicated root service.')
        if Path('/var/lib/isecsp-lab/storage.ext4').stat().st_size != 512 * 1024 * 1024:
            raise SystemExit('The bounded VPN filesystem is not configured.')
        if run(['systemctl', 'show', '-p', 'MemoryMax', '--value', SLICE]) != str(256 * 1024 * 1024):
            raise SystemExit('The aggregate VPN memory ceiling is not configured.')
        run(['systemctl', 'is-active', 'isecsp-lab-egress.service'])
        for path in [BASE, BASE / 'payload']:
            run(['mountpoint', '-q', str(path)])
        for command in [['tc', 'qdisc', 'show', 'dev', 'tap0'], ['tc', 'filter', 'show', 'dev', 'tap0', 'ingress']]:
            if 'rate 3Mbit' not in run(['ip', 'netns', 'exec', 'isecsp-lab'] + command):
                raise SystemExit('The shared 3 Mbps VPN bandwidth ceiling is not configured.')
        uid = pwd.getpwnam(options.app_user).pw_uid
        target = Broker()
        path = Path(options.serve)
        if path.parent != RUN or path.name != 'broker.sock':
            raise SystemExit('Unexpected VPN socket.')
        RUN.mkdir(mode=0o750, exist_ok=True)
        os.chown(RUN, 0, pwd.getpwnam(options.app_user).pw_gid)
        lock = os.open(RUN / 'broker.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if path.exists():
            if not stat.S_ISSOCK(path.lstat().st_mode) or path.lstat().st_uid != 0:
                raise SystemExit('Unexpected VPN socket file.')
            path.unlink()
        sessions = BASE / 'sessions'
        if sessions.exists():
            for folder in sessions.iterdir():
                if folder.is_dir() and not folder.is_symlink() and re.fullmatch(r'[a-f0-9]{64}', folder.name):
                    Profile(folder.name).close()
        server = Server(path, target, uid)
        os.chown(path, 0, pwd.getpwnam(options.app_user).pw_gid)
        os.chmod(path, 0o660)
    else:
        parser.error('Choose --worker or --serve.')
    def stop(_signum, _frame):
        threading.Thread(target=server.shutdown, daemon=True).start()
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    maintenance_stop = threading.Event()
    if isinstance(target, Broker):
        def maintain():
            while not maintenance_stop.wait(30):
                target.reap()
        threading.Thread(target=maintain, daemon=True).start()
    try:
        server.serve_forever()
    finally:
        maintenance_stop.set()
        target.close()
        server.server_close()


if __name__ == '__main__':
    main()
