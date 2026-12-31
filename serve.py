"""Start the binder scanner. Run:  python serve.py   (add --no-refresh to skip the price update)

Phone (same Wi-Fi): https://<this PC>:8443     This PC: http://localhost:8080
Only the web/ folder is served.
"""
import functools, http.server, json, os, shutil, socket, ssl, subprocess, sys, threading, time, urllib.error, urllib.parse, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WEB, CERT = ROOT / "web", ROOT / "cert"
PRICES = "https://www.pokemonpricetracker.com/api/v2/cards"


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 9))      # sends nothing; just picks the network adapter
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def certificate(ip):
    pem, key, tag = CERT / "cert.pem", CERT / "key.pem", CERT / "ip.txt"
    if pem.exists() and key.exists() and tag.exists() and tag.read_text() == ip and time.time() - pem.stat().st_mtime < 300 * 86400:
        return pem, key
    CERT.mkdir(exist_ok=True)
    exe = shutil.which("openssl") or str(Path(sys.executable).parent / "Library" / "bin" / "openssl.exe")
    cnf = CERT / "openssl.cnf"
    cnf.write_text(f"[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=Binder scanner\n"
                   f"[v3]\nsubjectAltName=IP:{ip},DNS:localhost\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n")
    subprocess.run([exe, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365", "-config", str(cnf),
                    "-keyout", str(key), "-out", str(pem)], check=True, capture_output=True)
    tag.write_text(ip)
    return pem, key


def refresh_prices():
    stamp = WEB / "cards.json"
    if "--no-refresh" in sys.argv or time.time() - stamp.stat().st_mtime < 20 * 3600:
        return
    print("Updating prices in the background...", flush=True)
    if subprocess.run([sys.executable, str(ROOT / "update_prices.py")], capture_output=True).returncode:
        print("Price update failed; using the prices from last time.", flush=True)
        return
    print("Prices updated. Reload the page on your phone to use them.", flush=True)


class Handler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path != "/lookup":
            return super().do_GET()
        # The price service refuses requests made directly by a web page, so pass this one on.
        # Only this address, only a card number, and only with the key the phone sent. The key is not stored here.
        q, auth = urllib.parse.parse_qs(url.query), self.headers.get("Authorization", "")
        card = q.get("id", [""])[0]
        if not (card.isascii() and card.isdigit() and len(card) < 12 and auth.startswith("Bearer ") and len(auth) < 400):
            return self.answer(400, b"{}")
        args = {"tcgPlayerId": card, "limit": 1, "includeHistory": "true", "days": 3}
        if q.get("jp") == ["1"]:
            args["language"] = "japanese"
        req = urllib.request.Request(PRICES + "?" + urllib.parse.urlencode(args), headers={"Authorization": auth, "User-Agent": "binder-scanner/1.0"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                body = r.read(4_000_000)
            self.answer(r.status, body)
        except urllib.error.HTTPError as e:
            self.answer(e.code, b"{}")
        except (OSError, ValueError):
            self.answer(502, b"{}")

    def answer(self, status, body):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Lookup", "1")
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *a):
        pass


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    ctx = None

    def finish_request(self, request, client):       # TLS handshake in the worker thread, not the accept loop
        if self.ctx:
            request.settimeout(20)
            try:
                request = self.ctx.wrap_socket(request, server_side=True)
            except (OSError, ssl.SSLError):
                return
        super().finish_request(request, client)

    def handle_error(self, request, client):
        pass


def main():
    ip = lan_ip()
    pem, key = certificate(ip)
    handler = functools.partial(Handler, directory=str(WEB))
    local = Server(("127.0.0.1", 8080), handler)
    phone = Server(("0.0.0.0", 8443), handler)
    phone.ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    phone.ctx.load_cert_chain(pem, key)
    threading.Thread(target=local.serve_forever, daemon=True).start()
    threading.Thread(target=refresh_prices, daemon=True).start()
    print(f"\n  On your phone (same Wi-Fi):  https://{ip}:8443\n  On this PC:                  http://localhost:8080\n\n  Press Ctrl+C to stop.\n", flush=True)
    try:
        phone.serve_forever()
    except KeyboardInterrupt:
        pass


main()
