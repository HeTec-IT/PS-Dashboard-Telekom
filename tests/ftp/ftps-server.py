# Lokaler FTPS-Testserver (nur Tests): explizites TLS erzwungen, wie DomainFactory. Aufruf: python3 ftps-server.py <root> <port> <cert> <key>
import sys
from pyftpdlib.authorizers import DummyAuthorizer
from pyftpdlib.handlers import TLS_FTPHandler
from pyftpdlib.servers import FTPServer
root, port, cert, key = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
a = DummyAuthorizer()
a.add_user('test@ps.local', 'Geheim-123', root, perm='elradfmwMT')
h = TLS_FTPHandler
h.certfile, h.keyfile = cert, key
h.authorizer = a
h.tls_control_required = True
h.tls_data_required = True
h.passive_ports = range(30000, 30100)
s = FTPServer(('127.0.0.1', port), h)
print('bereit', flush=True)
s.serve_forever()
