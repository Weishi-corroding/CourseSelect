import base64
import concurrent.futures
import importlib.util
import ssl
import socketserver
import socket
import sys
import threading
import types
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('vpn_bridge', Path(__file__).with_name('bridge.py'))
bridge = importlib.util.module_from_spec(spec)
# Exercise the platform-independent control logic on Windows too. No listener is
# instantiated here; the real companion service is Linux-only.
with patch.object(socketserver, 'UnixStreamServer', getattr(socketserver, 'UnixStreamServer', socketserver.TCPServer), create=True):
    spec.loader.exec_module(bridge)


class Profile:
    def __init__(self, key):
        self.key = key
        self.started = False
        self.closed = False
        self.last_used = 0

    def start(self):
        self.started = True

    def call(self, value):
        return {'ok': True, 'key': self.key, 'action': value['action']}

    def close(self):
        self.closed = True


def message(action='login', key='a' * 64, **fields):
    return {'key': key, 'action': action, 'host': bridge.VPN_HOST,
            'username': 'fixture-user', 'password': 'fixture-password', **fields}


class Isolation(unittest.TestCase):
    def broker(self, count=4):
        return bridge.Broker(count, Profile, admit=lambda: True)

    def test_accounts_have_independent_profiles_and_close_does_not_affect_another(self):
        broker = self.broker()
        broker.call(message())
        broker.call(message(key='b' * 64))
        a, b = broker.profiles.values()
        broker.call(message('close'))
        self.assertTrue(a.closed)
        self.assertFalse(b.closed)
        self.assertEqual(broker.call(message('request', key='b' * 64))['key'], 'b' * 64)

    def test_resource_budget_and_session_count_are_enforced_before_starting(self):
        broker = self.broker(1)
        broker.call(message())
        with self.assertRaisesRegex(bridge.Failure, 'CAPACITY'):
            broker.call(message(key='b' * 64))
        broker = bridge.Broker(4, Profile, admit=lambda: False)
        with self.assertRaisesRegex(bridge.Failure, 'CAPACITY'):
            broker.call(message())
        self.assertEqual(broker.profiles, {})

    def test_unconnected_fetch_cannot_create_a_tunnel_or_fall_back_to_host_network(self):
        broker = self.broker()
        with self.assertRaisesRegex(bridge.Failure, 'DOWN'):
            broker.call(message('request'))
        self.assertEqual(broker.profiles, {})

    def test_input_cannot_control_paths_host_or_actions(self):
        for fields in [{'key': '../../etc'}, {'host': 'attacker.test'}, {'action': 'exec'},
                       {'username': 'fixture\ncommand'}, {'password': 'fixture\x00value'}]:
            broker = self.broker()
            with self.assertRaises(bridge.Failure):
                broker.call({**message(), **fields})
            self.assertEqual(broker.profiles, {})

    def test_starting_one_account_does_not_block_requests_for_another(self):
        started, release = threading.Event(), threading.Event()

        class SlowProfile(Profile):
            def start(self):
                if self.key == 'b' * 64:
                    started.set()
                    release.wait(3)
                super().start()

        broker = bridge.Broker(4, SlowProfile, admit=lambda: True)
        broker.call(message())
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            slow = executor.submit(broker.call, message(key='b' * 64))
            self.assertTrue(started.wait(1))
            try:
                quick = executor.submit(broker.call, message('request'))
                self.assertTrue(quick.result(timeout=1)['ok'])
            finally:
                release.set()
            self.assertTrue(slow.result(timeout=1)['ok'])

    def test_shutdown_disposes_all_accounts_and_rejects_new_work(self):
        broker = self.broker()
        broker.call(message())
        profile = broker.profiles['a' * 64]
        broker.close()
        self.assertTrue(profile.closed)
        with self.assertRaisesRegex(bridge.Failure, 'DOWN'):
            broker.call(message())


class Requests(unittest.TestCase):
    def worker(self):
        worker = bridge.Worker()
        worker.connected = True
        worker.tunnel_device = 'fixture-tun'
        worker.status = Mock(return_value=True)
        return worker
    def request(self, **fields):
        return {'url': 'https://jwgl.dhu.edu.cn/dhu/selectcourse/scSubmit', 'method': 'POST',
                'headers': [['Cookie', 'fixture-cookie']], 'body': base64.b64encode(b'cttId=123').decode(), **fields}

    def test_allowed_targets_require_tls_and_exact_school_hosts(self):
        for target in ['http://jwgl.dhu.edu.cn/', 'https://jwgl.dhu.edu.cn.evil.test/',
                       'https://cas.dhu.edu.cn:444/', 'https://user:secret@jwgl.dhu.edu.cn/',
                       'https://127.0.0.1/', 'file:///etc/passwd']:
            with self.assertRaises(bridge.Failure):
                bridge.checked_url(target)

    def test_fetch_before_login_never_opens_a_connection(self):
        worker = bridge.Worker()
        with patch.object(bridge.http.client, 'HTTPSConnection') as connect:
            with self.assertRaisesRegex(bridge.Failure, 'DOWN'):
                worker.fetch(self.request())
            connect.assert_not_called()

    def test_post_is_sent_once_without_automatic_replay_after_a_lost_response(self):
        worker = self.worker()
        worker.status.return_value = False
        conn = Mock()
        conn.getresponse.side_effect = ConnectionResetError('lost after write')
        with patch.object(bridge.http.client, 'HTTPSConnection', return_value=conn):
            with self.assertRaisesRegex(bridge.Failure, 'NETWORK'):
                worker.fetch(self.request())
        conn.request.assert_called_once()
        conn.close.assert_called_once()
        with self.assertRaisesRegex(bridge.Failure, 'DOWN'):
            worker.fetch(self.request())

    def test_https_connections_are_reused_and_server_set_cookie_headers_preserved(self):
        worker = self.worker()
        response = Mock(status=200, will_close=False)
        response.read.return_value = b'{"success":true}'
        response.getheader.return_value = ''
        response.getheaders.return_value = [('Set-Cookie', 'one=1'), ('Set-Cookie', 'two=2')]
        conn = Mock()
        conn.getresponse.return_value = response
        with patch.object(bridge.http.client, 'HTTPSConnection', return_value=conn) as connect:
            first = worker.fetch(self.request())
            second = worker.fetch(self.request())
        self.assertEqual(connect.call_count, 1)
        self.assertEqual(conn.request.call_count, 2)
        self.assertEqual(first['response']['headers'], [['Set-Cookie', 'one=1'], ['Set-Cookie', 'two=2']])
        self.assertEqual(first, second)
        context = connect.call_args.kwargs['context']
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)

    def test_ten_overlapping_requests_do_not_share_an_inflight_connection(self):
        worker = self.worker()
        barrier = threading.Barrier(10)
        connections = []

        def create(*args, **kwargs):
            conn = Mock()
            conn.request.side_effect = lambda *a, **k: barrier.wait(timeout=3)
            response = Mock(status=200, will_close=False)
            response.read.return_value = b'ok'
            response.getheader.return_value = ''
            response.getheaders.return_value = []
            conn.getresponse.return_value = response
            connections.append(conn)
            return conn

        with patch.object(bridge.http.client, 'HTTPSConnection', side_effect=create):
            with concurrent.futures.ThreadPoolExecutor(max_workers=10) as executor:
                results = list(executor.map(lambda _: worker.fetch(self.request()), range(10)))
        self.assertEqual(len(connections), 10)
        self.assertTrue(all(result['ok'] for result in results))

    def test_rejects_header_injection_and_oversized_requests(self):
        worker = self.worker()
        for request in [self.request(headers=[['Cookie', 'x\r\nHost: evil']]),
                        self.request(body=base64.b64encode(b'x' * (bridge.MAX_BODY + 1)).decode()),
                        self.request(method='CONNECT')]:
            with patch.object(bridge.http.client, 'HTTPSConnection') as connect:
                with self.assertRaises(bridge.Failure):
                    worker.fetch(request)
                connect.assert_not_called()

    def test_school_sockets_are_bound_to_the_vpn_and_never_use_an_unbound_fallback(self):
        channel = Mock()
        address = (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('192.0.2.1', 443))
        with patch.object(bridge.socket, 'getaddrinfo', return_value=[address]), \
             patch.object(bridge.socket, 'socket', return_value=channel), patch.object(bridge, 'run') as run:
            with patch.object(bridge.socket, 'SO_BINDTODEVICE', getattr(socket, 'SO_BINDTODEVICE', 25), create=True):
                result = bridge.tunnel_connector('fixture-tun')(('jwgl.dhu.edu.cn', 443))
                self.assertIs(result, channel)
                channel.setsockopt.assert_called_once_with(socket.SOL_SOCKET, bridge.socket.SO_BINDTODEVICE, b'fixture-tun\0')
                run.assert_called_once_with(['ip', 'route', 'replace', '192.0.2.1/32', 'dev', 'fixture-tun'])
                channel.connect.side_effect = OSError('device disappeared')
                with self.assertRaises(OSError):
                    bridge.tunnel_connector('fixture-tun')(('jwgl.dhu.edu.cn', 443))
                channel.close.assert_called_once()

    def test_connected_status_without_a_tunnel_device_cannot_forward_requests(self):
        worker = bridge.Worker()
        worker.connected = True
        with patch.object(bridge.http.client, 'HTTPSConnection') as connect:
            with self.assertRaisesRegex(bridge.Failure, 'DOWN'):
                worker.fetch(self.request())
            connect.assert_not_called()


class PasswordInput(unittest.TestCase):
    def test_password_uses_a_non_echoing_terminal_and_mfa_requires_explicit_user_input(self):
        tty = types.SimpleNamespace(ECHO=8, ECHONL=64, TCSANOW=0,
            tcgetattr=Mock(return_value=[0, 0, 0, 255, 0, 0, []]), tcsetattr=Mock())
        fake_pty = types.SimpleNamespace(openpty=Mock(return_value=(11, 12)))
        process = Mock()
        process.poll.return_value = None
        with patch.dict(sys.modules, {'termios': tty, 'pty': fake_pty}), \
             patch.object(bridge.subprocess, 'Popen', return_value=process) as popen, \
             patch.object(bridge.os, 'close'), patch.object(bridge.os, 'write') as write, \
             patch.object(bridge.select, 'select', return_value=([11], [], [])), \
             patch.object(bridge.os, 'read', side_effect=[b'Input password: ', b'Input password for OTP: ']):
            status = Mock(return_value=False)
            login = bridge.NativeLogin('fixture-user', 'never-in-argv', status)
            result = login.advance()
            self.assertEqual(result['state'], 'challenge')
            argv = popen.call_args.args[0]
            self.assertNotIn('never-in-argv', argv)
            self.assertNotIn('--passwd', argv)
            self.assertEqual(write.call_args_list[0].args, (11, b'never-in-argv\n'))
            self.assertEqual(login.password, bytearray())
            self.assertEqual(tty.tcsetattr.call_args.args[2][3] & (tty.ECHO | tty.ECHONL), 0)
            status.return_value = True
            self.assertEqual(login.advance('123456')['state'], 'connected')
            self.assertEqual(write.call_args_list[-1].args, (11, b'123456\n'))
            login.close()
            login.close()
            process.terminate.assert_called_once()

    def test_an_expired_or_invalid_challenge_cannot_write_to_the_client(self):
        login = object.__new__(bridge.NativeLogin)
        login.pending = True
        login.expires_at = 0
        login.master = 11
        with patch.object(bridge.os, 'write') as write:
            with self.assertRaisesRegex(bridge.Failure, 'EXPIRED'):
                login.advance('123456')
            write.assert_not_called()


if __name__ == '__main__':
    unittest.main()
