"""The little local server the site's tests use: static files with byte ranges, as GitHub Pages serves them.

    from test_server import Handler, Server
    server = Server(("127.0.0.1", 0), functools.partial(Handler, directory=ROOT))

A browser needs byte ranges to move about in a film or a recording. (Until 1 Jan 2027 this stood in the test of
the rooms page, which is gone.) Standard library only.
"""
import http.server
import os
import re


class Handler(http.server.SimpleHTTPRequestHandler):
    """Static files with byte ranges, which a browser needs to move about in a film (GitHub Pages serves them too)."""

    def log_message(self, *a):
        pass

    def send_head(self):
        path = self.translate_path(self.path.split("#")[0].split("?")[0])
        m = re.match(r"bytes=(\d*)-(\d*)$", self.headers.get("Range") or "")
        if not m or not os.path.isfile(path):
            self._left = None
            return super().send_head()
        size = os.path.getsize(path)
        start = int(m.group(1)) if m.group(1) else max(0, size - int(m.group(2) or 0))
        end = min(size - 1, int(m.group(2))) if m.group(1) and m.group(2) else size - 1
        if start >= size:
            self.send_error(416)
            return None
        f = open(path, "rb")
        f.seek(start)
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        self._left = end - start + 1
        return f

    def copyfile(self, source, out):
        left = getattr(self, "_left", None)
        try:
            if left is None:
                return super().copyfile(source, out)
            while left > 0:
                chunk = source.read(min(65536, left))
                if not chunk:
                    break
                out.write(chunk)
                left -= len(chunk)
        except (ConnectionError, BrokenPipeError):
            pass                                    # the browser dropped a range it no longer wants


class Server(http.server.ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        pass
