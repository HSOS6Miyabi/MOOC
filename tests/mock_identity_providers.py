import argparse
import http.server
import socketserver
import threading
from urllib.parse import parse_qs, urlsplit


def encode_length(length):
    if length < 128:
        return bytes([length])
    raw = length.to_bytes((length.bit_length() + 7) // 8, "big")
    return bytes([0x80 | len(raw)]) + raw


def tlv(tag, value):
    return bytes([tag]) + encode_length(len(value)) + value


def integer(tag, value):
    raw = value.to_bytes(max(1, (value.bit_length() + 7) // 8), "big")
    if raw[0] & 0x80:
        raw = b"\x00" + raw
    return tlv(tag, raw)


def read_tlv(data, offset):
    tag = data[offset]
    offset += 1
    length = data[offset]
    offset += 1
    if length & 0x80:
        count = length & 0x7F
        length = int.from_bytes(data[offset : offset + count], "big")
        offset += count
    return tag, data[offset : offset + length], offset + length


def read_exact(sock, count):
    result = bytearray()
    while len(result) < count:
        part = sock.recv(count - len(result))
        if not part:
            raise EOFError()
        result.extend(part)
    return bytes(result)


def read_message(sock):
    header = read_exact(sock, 2)
    length_byte = header[1]
    if length_byte & 0x80:
        count = length_byte & 0x7F
        extension = read_exact(sock, count)
        return header + extension + read_exact(sock, int.from_bytes(extension, "big"))
    return header + read_exact(sock, length_byte)


def response(message_id, operation_tag, operation_value):
    return tlv(0x30, integer(0x02, message_id) + tlv(operation_tag, operation_value))


def ldap_result(code):
    return tlv(0x0A, bytes([code])) + tlv(0x04, b"") + tlv(0x04, b"")


def parse_message(message):
    _, body, _ = read_tlv(message, 0)
    _, raw_id, offset = read_tlv(body, 0)
    tag, operation, _ = read_tlv(body, offset)
    return int.from_bytes(raw_id, "big"), tag, operation


class LdapHandler(socketserver.BaseRequestHandler):
    def handle(self):
        while True:
            try:
                message_id, tag, operation = parse_message(read_message(self.request))
            except (EOFError, OSError, IndexError):
                return

            if tag == 0x42:
                return

            if tag == 0x60:
                _, _, offset = read_tlv(operation, 0)
                _, raw_dn, offset = read_tlv(operation, offset)
                auth_tag, raw_password, _ = read_tlv(operation, offset)
                dn = raw_dn.decode("utf-8", "replace")
                password = raw_password.decode("utf-8", "replace")
                accepted = auth_tag == 0x80 and (
                    (dn == "" and password == "")
                    or (dn == self.server.user_dn and password == "test-password")
                )
                self.request.sendall(response(message_id, 0x61, ldap_result(0 if accepted else 49)))
                continue

            if tag == 0x63:
                fields = []
                offset = 0
                while offset < len(operation):
                    field_tag, value, offset = read_tlv(operation, offset)
                    fields.append((field_tag, value))
                base = fields[0][1].decode("utf-8", "replace") if fields else ""
                filter_raw = next((value for field_tag, value in fields if field_tag == 0xA3), b"")
                filter_fields = []
                offset = 0
                while offset < len(filter_raw):
                    field_tag, value, offset = read_tlv(filter_raw, offset)
                    filter_fields.append((field_tag, value.decode("utf-8", "replace")))
                requested_attribute = filter_fields[0][1] if len(filter_fields) > 0 else ""
                requested_user = filter_fields[1][1] if len(filter_fields) > 1 else ""
                user_matches = requested_attribute == "uid" and requested_user.casefold() == self.server.username.casefold()
                cas_alias_matches = requested_attribute == "mail" and requested_user.casefold() == "ldap-test@example.test"
                if base == "dc=example,dc=test" and (user_matches or cas_alias_matches):
                    attributes = {
                        "uid": self.server.username,
                        "displayName": "LDAP Test User",
                        "cn": "LDAP Test User",
                        "mail": "ldap-test@example.test",
                        "employeeNumber": "TEST-001",
                        "departmentNumber": "QA",
                    }
                    values = b"".join(
                        tlv(0x30, tlv(0x04, name.encode()) + tlv(0x31, tlv(0x04, value.encode())))
                        for name, value in attributes.items()
                    )
                    entry = tlv(0x04, self.server.user_dn.encode()) + tlv(0x30, values)
                    self.request.sendall(response(message_id, 0x64, entry))
                self.request.sendall(response(message_id, 0x65, ldap_result(0)))
                continue

            self.request.sendall(response(message_id, 0x78, ldap_result(2)))


class LdapServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


class CasHandler(http.server.BaseHTTPRequestHandler):
    username = ""

    def do_GET(self):
        parsed = urlsplit(self.path)
        path = parsed.path
        if path == "/login":
            body = b"<!doctype html><title>Local CAS test</title>"
            content_type = "text/html; charset=utf-8"
            status = 200
        elif path == "/p3/serviceValidate":
            ticket = parse_qs(parsed.query).get("ticket", [""])[0]
            if ticket.startswith("ST-large-response"):
                self.send_response(200)
                self.send_header("Content-Type", "application/xml")
                self.send_header("Content-Length", str(2 * 1024 * 1024 + 1))
                self.end_headers()
                return
            if ticket.startswith("ST-redirect-response"):
                self.send_response(302)
                self.send_header("Location", "/p3/serviceValidate?ticket=ST-redirect-target")
                self.end_headers()
                return
            if ticket.startswith("ST-admin"):
                username = "admin"
                attributes = "<cas:displayName>Must Not Sign In</cas:displayName>"
            elif ticket.startswith("ST-fallback"):
                username = self.canonical_username
                attributes = "<cas:_username>admin</cas:_username>"
            else:
                username = self.username
                attributes = (
                    "<cas:displayName>CAS Preferred Name</cas:displayName>"
                    "<cas:mail>cas-email@example.test</cas:mail>"
                    "<cas:_username>admin</cas:_username>"
                )
            body = (
                '<cas:serviceResponse xmlns:cas="http://www.yale.edu/tp/cas">'
                f"<cas:authenticationSuccess><cas:user>{username}</cas:user>"
                f"<cas:attributes>{attributes}</cas:attributes></cas:authenticationSuccess>"
                "</cas:serviceResponse>"
            ).encode()
            content_type = "application/xml; charset=utf-8"
            status = 200
        else:
            body = b"not found"
            content_type = "text/plain"
            status = 404
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, _format, *_args):
        return


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cas-port", type=int, default=0)
    parser.add_argument("--ldap-port", type=int, default=0)
    parser.add_argument("--username", required=True)
    parser.add_argument("--cas-username")
    args = parser.parse_args()

    ldap = LdapServer(("127.0.0.1", args.ldap_port), LdapHandler)
    ldap.username = args.username
    ldap.user_dn = f"uid={args.username},ou=people,dc=example,dc=test"
    CasHandler.username = args.cas_username or "ldap-test@example.test"
    CasHandler.canonical_username = args.username
    cas = http.server.ThreadingHTTPServer(("127.0.0.1", args.cas_port), CasHandler)
    threading.Thread(target=cas.serve_forever, daemon=True).start()
    print(f"READY cas={cas.server_address[1]} ldap={ldap.server_address[1]}", flush=True)
    ldap.serve_forever()


if __name__ == "__main__":
    main()
