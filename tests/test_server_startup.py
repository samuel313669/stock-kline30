import _bootstrap  # noqa: F401
import os
import socket
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from server import LocalHTTPServer


class ServerStartupTests(unittest.TestCase):
    def test_stock_service_rejects_an_already_occupied_local_port(self):
        with ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler) as existing:
            with self.assertRaises(OSError):
                LocalHTTPServer(existing.server_address, BaseHTTPRequestHandler)

    def test_stock_service_prevents_another_server_sharing_its_port(self):
        with LocalHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler) as existing:
            if os.name == "nt":
                self.assertEqual(existing.socket.getsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE), 1)
            with self.assertRaises(OSError):
                ThreadingHTTPServer(existing.server_address, BaseHTTPRequestHandler)
