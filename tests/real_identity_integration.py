"""Integration with independent Apereo CAS and OpenLDAP servers on loopback."""
import http.cookiejar
import json
import os
import pathlib
import re
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from identity_tls_fixture import issue

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / ".local" / "real-identity"
APP = "http://127.0.0.1:18403"
CAS = "http://127.0.0.1:18416/cas"
LDAP = "ldap://127.0.0.1:18417"
IMAGE = "apereo/cas:7.3.8.3"
BASE = "dc=smartcourse,dc=test"
ROOT_DN = "cn=admin," + BASE
READER = "cn=reader," + BASE
USER_DN = "uid=directory-student,ou=people," + BASE
CAS_USER = "casuser"
CAS_PASSWORD = "Mellon"
LDAP_PASSWORD = "directory-test-password"
ROOT_PASSWORD = "local-test-directory-root"
READER_PASSWORD = "local-test-directory-reader"
ALIAS = "student@example.test"
CANONICAL = "directory-student"
CONTAINER = "smartcourse-cas-" + os.environ.get("GITHUB_RUN_ID", uuid.uuid4().hex)
LDAP_CONTAINER = CONTAINER.replace("-cas-", "-ldap-", 1)
LDAP_IMAGE = "smartcourse-openldap-integration:debian13"
CHECKS = []
PROCESSES = []


def check(name, condition):
    CHECKS.append({"name": name, "passed": bool(condition)})
    print(("PASS " if condition else "FAIL ") + name, flush=True)
    if not condition:
        raise AssertionError(name)


def command(*args, input=None):
    return subprocess.run(args, input=input, text=True, check=True, capture_output=True).stdout.strip()


def sql(statement):
    return command("psql", os.environ["DATABASE_URL"], "-v", "ON_ERROR_STOP=1",
                   "-Atq", "-c", statement)


def spawn(name, args, env=None):
    with (OUT / (name + ".log")).open("w") as log:
        process = subprocess.Popen(args, stdout=log, stderr=subprocess.STDOUT, env=env)
    PROCESSES.append(process)
    return process


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Browser:
    def __init__(self):
        self.cookies = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.cookies), NoRedirect()
        )

    def request(self, url, body=None, *, form=False, headers=None, method=None):
        fields = {"Accept": "application/json, text/html, application/xml"}
        fields.update(headers or {})
        data = None
        if body is not None:
            fields["Content-Type"] = "application/x-www-form-urlencoded" if form else "application/json"
            data = (urllib.parse.urlencode(body) if form else json.dumps(body)).encode()
        req = urllib.request.Request(url, data=data, headers=fields, method=method)
        try:
            response = self.opener.open(req, timeout=30)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            return response.code, response.headers, response.read().decode("utf-8", "replace")

    def api(self, path, body=None, expected=200, *, method=None):
        status, _, text = self.request(APP + "/api/v1" + path, body, headers={"Origin": APP}, method=method)
        if status != expected:
            raise AssertionError(f"{path}: expected {expected}, received {status}: {text[:400]}")
        return json.loads(text)

    def follow_cas(self, url, body=None):
        for _ in range(12):
            if url.startswith(APP + "/api/v1/auth/cas/callback"):
                return url, None, None, None
            if not url.startswith(CAS + "/"):
                raise AssertionError("CAS redirected outside the isolated service")
            status, headers, text = self.request(url, body, form=body is not None)
            if status in (301, 302, 303, 307, 308):
                url = urllib.parse.urljoin(url, headers["Location"])
                if status not in (307, 308):
                    body = None
                continue
            return url, status, headers, text
        raise AssertionError("CAS redirect limit exceeded")


class LoginForm(HTMLParser):
    def __init__(self, html):
        super().__init__(convert_charrefs=True)
        self.forms = []
        self.current = None
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "form":
            self.current = {"action": attrs.get("action", ""), "fields": {}}
        elif tag == "input" and self.current is not None and attrs.get("name"):
            if attrs.get("type") in ("hidden", "text", "password", "email") or attrs["name"] in ("username", "password"):
                self.current["fields"][attrs["name"]] = attrs.get("value", "")

    def handle_endtag(self, tag):
        if tag == "form" and self.current is not None:
            self.forms.append(self.current)
            self.current = None

    def credentials(self):
        for form in self.forms:
            if {"username", "password"} <= form["fields"].keys():
                return form
        raise AssertionError("CAS did not return a username/password login form")


def wait_http(url, seconds, process=None):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if process and process.poll() is not None:
            raise RuntimeError(f"service exited with status {process.returncode}")
        try:
            status, _, _ = Browser().request(url)
            if status == 200:
                return
        except (OSError, urllib.error.URLError):
            pass
        time.sleep(1)
    raise TimeoutError(f"service did not become ready: {url}")


def start_ldap():
    ca, cert, key = issue(OUT / "ldap-tls")
    config = OUT / "slapd.conf"
    config.write_text(f"""include /etc/ldap/schema/core.schema
include /etc/ldap/schema/cosine.schema
include /etc/ldap/schema/inetorgperson.schema
pidfile /tmp/slapd.pid
argsfile /tmp/slapd.args
modulepath /usr/lib/ldap
moduleload back_mdb
TLSCACertificateFile /etc/ldap/test-ca.pem
TLSCertificateFile /etc/ldap/test-server.pem
TLSCertificateKeyFile /etc/ldap/test-server-key.pem
database mdb
maxsize 1073741824
suffix "{BASE}"
rootdn "{ROOT_DN}"
rootpw {ROOT_PASSWORD}
directory /var/lib/ldap
access to attrs=userPassword
    by self write
    by anonymous auth
    by * none
access to *
    by dn.exact="{READER}" read
    by self read
    by * none
""")
    subprocess.run(["docker", "build", "--tag", LDAP_IMAGE, "--file",
                    str(ROOT / "tests/real-identity/OpenLDAP.Dockerfile"),
                    str(ROOT / "tests/real-identity")], check=True)
    subprocess.run(["docker", "run", "--rm", "--entrypoint", "/usr/sbin/slapd",
                    LDAP_IMAGE, "-VV"], check=False)
    subprocess.run(["docker", "run", "--detach", "--name", LDAP_CONTAINER,
                    "-p", "127.0.0.1:18417:1389",
                    "-v", f"{config}:/etc/ldap/smartcourse-slapd.conf:ro",
                    "-v", f"{ca}:/etc/ldap/test-ca.pem:ro",
                    "-v", f"{cert}:/etc/ldap/test-server.pem:ro",
                    "-v", f"{key}:/etc/ldap/test-server-key.pem:ro",
                    LDAP_IMAGE], check=True)
    deadline = time.monotonic() + 30
    while True:
        result = subprocess.run(["ldapwhoami", "-x", "-H", LDAP, "-D", ROOT_DN,
                                 "-w", ROOT_PASSWORD], capture_output=True)
        if result.returncode == 0:
            break
        if time.monotonic() > deadline or command("docker", "inspect", "-f", "{{.State.Running}}", LDAP_CONTAINER) != "true":
            raise RuntimeError("OpenLDAP did not start: " + result.stderr.decode("utf-8", "replace"))
        time.sleep(0.5)
    command("ldapadd", "-x", "-H", LDAP, "-D", ROOT_DN, "-w", ROOT_PASSWORD, input=f"""dn: {BASE}
objectClass: top
objectClass: dcObject
objectClass: organization
dc: smartcourse
o: SmartCourse integration

dn: ou=people,{BASE}
objectClass: organizationalUnit
ou: people

dn: {READER}
objectClass: organizationalRole
objectClass: simpleSecurityObject
cn: reader
userPassword: {READER_PASSWORD}

dn: {USER_DN}
objectClass: inetOrgPerson
uid: {CANONICAL}
cn: {CAS_USER}
sn: Student
displayName: Directory Student
mail: {ALIAS}
employeeNumber: REAL-001
ou: Teaching Lab
userPassword: {LDAP_PASSWORD}

""")
    result = command("ldapsearch", "-LLL", "-x", "-H", LDAP, "-D", READER,
                     "-w", READER_PASSWORD, "-b", BASE, "(mail=" + ALIAS + ")", "uid")
    check("OpenLDAP accepts service-account bind and directory search", "uid: " + CANONICAL in result)
    check("OpenLDAP accepts the student's own DN and password",
          command("ldapwhoami", "-x", "-H", LDAP, "-D", USER_DN, "-w", LDAP_PASSWORD).lower() == "dn:" + USER_DN.lower())


def start_cas():
    services = OUT / "cas-services"
    services.mkdir(exist_ok=True)
    services.chmod(0o755)
    (services / "SmartCourse-1001.json").write_text(json.dumps({
        "@class": "org.apereo.cas.services.CasRegisteredService",
        "serviceId": r"^http://127[.]0[.]0[.]1:18403/api/v1/auth/cas/callback([?].*)?$",
        "name": "SmartCourse isolated integration",
        "id": 1001,
        "evaluationOrder": 1,
    }))
    subprocess.run(["docker", "run", "--detach", "--name", CONTAINER,
                    "-p", "127.0.0.1:18416:8080",
                    "-v", f"{services}:/etc/cas/services:ro",
                    "-e", "SERVER_SSL_ENABLED=false", "-e", "SERVER_PORT=8080",
                    "-e", "SERVER_SERVLET_SESSION_COOKIE_SECURE=false",
                    "-e", "CAS_SERVER_NAME=http://127.0.0.1:18416",
                    "-e", "CAS_SERVER_PREFIX=" + CAS,
                    "-e", "CAS_TGC_SECURE=false",
                    "-e", "CAS_TGC_SAME_SITE_POLICY=Lax",
                    "-e", "CAS_AUTHN_ACCEPT_USERS=" + CAS_USER + "::" + CAS_PASSWORD,
                    "-e", "CAS_SERVICE_REGISTRY_CORE_INIT_FROM_JSON=true",
                    "-e", "CAS_SERVICE_REGISTRY_CORE_INIT_DEFAULT_SERVICES=false",
                    "-e", "CAS_SERVICE_REGISTRY_JSON_LOCATION=file:/etc/cas/services",
                    IMAGE], check=True)
    wait_http(CAS + "/login", 240)
    check("Apereo CAS server is running", True)


def start_app(mode, endpoint="p3/serviceValidate"):
    env = {**os.environ, "SSL_CERT_FILE": str(OUT / "ldap-tls" / "ca.pem"),
           "BIND_ADDRESS": "127.0.0.1:18403", "PUBLIC_URL": APP,
           "STORAGE_PATH": str(OUT / "storage"), "CAS_URL": CAS,
           "CAS_VALIDATION_PATH": endpoint, "LDAP_URL": LDAP, "LDAP_BASE_DN": BASE,
           "LDAP_BIND_DN": READER, "LDAP_BIND_PASSWORD": READER_PASSWORD,
           "LDAP_ALLOW_INSECURE": "true", "LDAP_USER_ATTRIBUTE": "mail",
           "LDAP_CAS_ATTRIBUTE": "cn", "LDAP_IDENTITY_ATTRIBUTE": "uid",
           "LDAP_DISPLAY_NAME_ATTRIBUTE": "displayName", "LDAP_EMAIL_ATTRIBUTE": "mail",
           "LDAP_STUDENT_NO_ATTRIBUTE": "employeeNumber", "LDAP_DEPARTMENT_ATTRIBUTE": "ou",
           "IDENTITY_SYNC_MODE": mode, "RUST_LOG": "warn"}
    process = spawn("app-" + mode, [str(ROOT / "target/debug/smartcourse")], env)
    wait_http(APP + "/api/v1/health", 45, process)
    check(mode + ": both identity providers are configured",
          all(Browser().api("/auth/options").get(key) is expected for key, expected in {"cas": True, "ldap": True}.items()))
    return process


def cas_ticket(browser, return_to=None, password=CAS_PASSWORD):
    query = "?" + urllib.parse.urlencode({"return_to": return_to}) if return_to else ""
    status, headers, _ = browser.request(APP + "/api/v1/auth/cas" + query)
    assert status == 303, "CAS start failed"
    url = headers["Location"]
    assert url.startswith(CAS + "/login?"), "CAS start did not redirect to Apereo"
    service = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)["service"][0]
    url, status, _, html = browser.follow_cas(url)
    assert status == 200 and html, "CAS login page unavailable"
    form = LoginForm(html).credentials()
    values = form["fields"]
    values.update({"username": CAS_USER, "password": password, "_eventId": "submit"})
    url, status, _, html = browser.follow_cas(urllib.parse.urljoin(url, form["action"] or url), values)
    if password != CAS_PASSWORD:
        check("CAS rejects an incorrect password without issuing a service ticket",
              not url.startswith(APP + "/") and status in (200, 401, 403))
        return None, None
    assert url.startswith(APP + "/api/v1/auth/cas/callback"), "CAS did not issue a callback: " + str(status)
    ticket = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query).get("ticket", [""])[0]
    assert ticket.startswith("ST-"), "CAS did not issue a service ticket"
    return url, service


def cas_login(return_to=None, endpoint="p3/serviceValidate", expected="/", replay=False):
    browser = Browser()
    callback, service = cas_ticket(browser, return_to)
    if replay:
        status, _, _ = Browser().request(callback)
        check("CAS callback rejects a missing nonce cookie", status == 403)
    status, headers, text = browser.request(callback)
    if status != 303:
        raise AssertionError(f"Real CAS callback failed with {status}: {text[:400]}")
    check("CAS service ticket accepted by SmartCourse (" + endpoint + ")", headers["Location"] == expected)
    user = browser.api("/me")["user"]
    if replay:
        status, _, _ = browser.request(callback)
        check("SmartCourse rejects reuse of a consumed login flow", status == 403)
        ticket = urllib.parse.parse_qs(urllib.parse.urlsplit(callback).query)["ticket"][0]
        status, _, xml = Browser().request(CAS + "/" + endpoint + "?" + urllib.parse.urlencode(
            {"service": service, "ticket": ticket}))
        check("Apereo CAS rejects reuse of a consumed service ticket", status == 200 and
              any(node.tag.split("}")[-1] == "authenticationFailure" for node in ET.fromstring(xml).iter()))
    return browser, user


def ldap_login():
    browser = Browser()
    user = browser.api("/auth/ldap", {"username": ALIAS.upper(), "password": LDAP_PASSWORD})["user"]
    check("LDAP login creates a usable session", browser.api("/me")["user"]["id"] == user["id"])
    return browser, user


def session_cookie(browser, *, verify_duration=False):
    cookie = next(cookie for cookie in browser.cookies if cookie.name == "smartcourse_session")
    check("Session cookie is persistent and HTTP-only",
          not cookie.discard and cookie.has_nonstandard_attr("HttpOnly"))
    if verify_duration:
        remaining = cookie.expires - time.time()
        check("Default session lasts thirty days",
              30 * 24 * 3600 - 30 <= remaining <= 30 * 24 * 3600)
    return cookie.value


def profile(user, expected, label):
    check(label, tuple(user[key] for key in ("username", "display_name", "email", "student_no", "department")) ==
          (CANONICAL, *expected))


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    start_ldap()
    start_cas()
    app = start_app("refresh")
    try:
        cas_ticket(Browser(), password="incorrect-cas-password")
        for username, password in [(ALIAS, "wrong-password"), ("admin", LDAP_PASSWORD),
                                   (ALIAS + ")(mail=*)", LDAP_PASSWORD), ("unknown@example.test", LDAP_PASSWORD)]:
            Browser().api("/auth/ldap", {"username": username, "password": password}, expected=403)
        check("LDAP rejects wrong passwords, reserved accounts, unknown users and injected filters", True)

        cas_browser, cas_user = cas_login(replay=True)
        ldap_browser, ldap_user = ldap_login()
        original_cas_cookie = session_cookie(cas_browser, verify_duration=True)
        original_ldap_cookie = session_cookie(ldap_browser, verify_duration=True)
        expected = ("Directory Student", ALIAS, "REAL-001", "Teaching Lab")
        profile(cas_user, expected, "CAS principal resolves through LDAP to the canonical identity and mapped attributes")
        profile(ldap_user, expected, "LDAP alias resolves to canonical identity and mapped attributes")
        user_id = str(uuid.UUID(cas_user["id"]))
        check("CAS-first and LDAP login share exactly one internal account",
              ldap_user["id"] == user_id and sql("SELECT count(*) FROM users WHERE username IN ('casuser','directory-student')") == "1")
        command("ldapmodify", "-x", "-H", LDAP, "-D", ROOT_DN, "-w", ROOT_PASSWORD, input=f"""dn: {USER_DN}
changetype: modify
replace: displayName
displayName: Updated Directory Student
-
replace: ou
ou: Updated Department

""")
        expected = ("Updated Directory Student", ALIAS, "REAL-001", "Updated Department")
        _, refreshed = ldap_login()
        profile(refreshed, expected, "refresh mode reads changed directory attributes")
        _, refreshed_cas = cas_login()
        profile(refreshed_cas, expected, "CAS profile enrichment uses the changed directory attributes")

        admin = Browser()
        admin_user = admin.api("/auth/admin", {"token": os.environ["ADMIN_TOKEN"]})["user"]
        check("Local emergency administrator remains usable", admin_user["platform_role"] == "admin")

        # Independent sources use the same real TLS directory through distinct provider namespaces.
        independent = []
        for index in (1, 2):
            settings = {"LDAP_URL": LDAP, "LDAP_BASE_DN": BASE, "LDAP_BIND_DN": READER,
                        "LDAP_BIND_PASSWORD": READER_PASSWORD, "LDAP_ALLOW_INSECURE": False,
                        "LDAP_USER_ATTRIBUTE": "mail", "LDAP_IDENTITY_ATTRIBUTE": "uid",
                        "LDAP_DEPARTMENT_ATTRIBUTE": "ou"}
            source = admin.api("/admin/identity-providers", {"label": f"Independent directory {index}",
                               "protocol": "ldap", "settings": settings})
            pid = source["id"]
            check("Independent LDAP secret remains hidden", READER_PASSWORD not in json.dumps(source))
            check("Independent LDAP StartTLS connection test succeeds",
                  admin.api(f"/admin/identity-providers/{pid}/test", {})["ok"])
            admin.api(f"/admin/identity-providers/{pid}", {"enabled": True}, method="PATCH")
            external = Browser()
            result = external.api(f"/auth/ldap/{pid}", {"username": ALIAS, "password": LDAP_PASSWORD})["user"]
            check("Independent LDAP maps authenticated directory attributes",
                  tuple(result[key] for key in ("display_name", "email", "student_no", "department")) == expected)
            check("Independent LDAP uses the provider-specific account name",
                  result["username"] == f"ldap:{pid}:{CANONICAL}")
            check("Independent LDAP creates a usable session", external.api("/me")["user"]["id"] == result["id"])
            check("Independent LDAP identity is isolated from the legacy account", result["id"] != user_id)
            independent.append(result["id"])
            admin.api(f"/admin/identity-providers/{pid}", {"enabled": False}, method="PATCH")
            Browser().api(f"/auth/ldap/{pid}", {"username": ALIAS, "password": LDAP_PASSWORD}, expected=403)
        check("Two independent directories do not share the same account", independent[0] != independent[1])

        runtime_path = "/admin/runtime-settings"
        values = {"CAS_URL": CAS, "CAS_VALIDATION_PATH": "p3/serviceValidate",
                  "LDAP_URL": LDAP, "LDAP_BASE_DN": BASE, "LDAP_BIND_DN": READER,
                  "LDAP_BIND_PASSWORD": READER_PASSWORD, "LDAP_ALLOW_INSECURE": True,
                  "LDAP_USER_ATTRIBUTE": "mail", "LDAP_CAS_ATTRIBUTE": "cn",
                  "LDAP_IDENTITY_ATTRIBUTE": "uid", "LDAP_DEPARTMENT_ATTRIBUTE": "ou",
                  "IDENTITY_SYNC_MODE": "refresh"}
        saved = admin.api(runtime_path, {"values": values}, method="PATCH")
        fields = {field["key"]: field for field in saved["fields"]}
        check("Identity settings are persisted without returning the bind password",
              fields["LDAP_URL"]["source"] == "saved" and
              fields["LDAP_BIND_PASSWORD"]["configured"] and
              fields["LDAP_BIND_PASSWORD"]["value"] is None and
              READER_PASSWORD not in json.dumps(saved))
        check("Administrator CAS connectivity test reaches the real provider",
              admin.api(runtime_path + "/test", {"service": "cas"})["ok"])
        check("Administrator LDAP connectivity test binds and queries the real directory",
              admin.api(runtime_path + "/test", {"service": "ldap"})["ok"])
        check("Stored LDAP configuration is used by a new login without restarting",
              ldap_login()[1]["id"] == user_id)
        check("Stored CAS configuration is used by a new login without restarting",
              cas_login()[1]["id"] == user_id)
        pending = Browser()
        callback, _ = cas_ticket(pending)
        admin.api(runtime_path, {"values": {"IDENTITY_SYNC_MODE": "preserve"}}, method="PATCH")
        check("Changing identity settings rejects an outstanding CAS callback",
              pending.request(callback)[0] == 403)
        sql(f"UPDATE users SET display_name='Runtime Local Name' WHERE id='{user_id}'")
        check("The saved synchronization strategy takes effect without restart",
              ldap_login()[1]["display_name"] == "Runtime Local Name")
        admin.api(runtime_path, {"values": {"CAS_URL": "", "LDAP_URL": ""}}, method="PATCH")
        check("Explicit empty identity addresses disable environment-configured providers",
              all(Browser().api("/auth/options").get(key) is expected for key, expected in {"cas": False, "ldap": False}.items()))
        Browser().api("/auth/ldap", {"username": ALIAS, "password": LDAP_PASSWORD}, expected=403)
        check("Disabled CAS is rejected at the server",
              Browser().request(APP + "/api/v1/auth/cas")[0] == 400)
        admin.api(runtime_path, {"reset": list(values)}, method="PATCH")
        check("Restoring deployment configuration reenables both identity providers",
              all(Browser().api("/auth/options").get(key) is expected for key, expected in {"cas": True, "ldap": True}.items()))
        profile(ldap_login()[1], expected, "Restored LDAP profile synchronization")
        class_id = str(uuid.UUID(admin.api("/classes", {"name": "Real identity integration"}, expected=201)["id"]))
        invite = admin.api(f"/classes/{class_id}/invites", {"approval": False, "max_uses": 2})["token"]
        invite_path = "/join/" + invite
        invite_browser, invite_user = cas_login(return_to=invite_path, expected=invite_path)
        check("CAS invite login retains the canonical account", invite_user["id"] == user_id)
        check("CAS-authenticated student joins the actual class",
              invite_browser.api(invite_path, {})["status"] == "active")
        _, unsafe = cas_login(return_to="https://example.invalid/redirect")
        check("Unsafe return target is rejected without changing identity", unsafe["id"] == user_id)

        exam, policy = str(uuid.uuid4()), str(uuid.uuid4())
        creator = str(uuid.UUID(admin_user["id"]))
        sql(f"""INSERT INTO assessments(id,class_id,title,mode,config,questions,published)
VALUES('{exam}','{class_id}','Real identity examination','exam','{{"duration_minutes":30,"max_attempts":1}}','[]',true);
INSERT INTO secure_exams(id,assessment_id,starts_at,ends_at,enabled,created_by)
VALUES('{policy}','{exam}',now()-interval '1 minute',now()+interval '10 minutes',true,'{creator}');
INSERT INTO secure_exam_participants(policy_id,user_id) VALUES('{policy}','{user_id}');""")
        for browser in (cas_browser, ldap_browser):
            check("CAS/LDAP session receives the same required exam identity",
                  browser.api("/me")["required_exam_id"] == exam)
            browser.api(f"/classes/{class_id}", expected=423)
        check("Both real authentication sessions enforce the secure examination restriction", True)
        sql(f"UPDATE secure_exams SET enabled=false WHERE id='{policy}'")
        check("Both sessions resume class access after release",
              cas_browser.api(f"/classes/{class_id}")["id"] == class_id and
              ldap_browser.api(f"/classes/{class_id}")["id"] == class_id)
    finally:
        stop(app)

    for mode, endpoint, expected in [
        ("fill_missing", "p3/serviceValidate", ("Local Name", ALIAS, "REAL-001", "Local Department")),
        ("preserve", "serviceValidate", ("Local Name", "", "", "Local Department")),
    ]:
        sql(f"UPDATE users SET display_name='Local Name',email='',student_no='',department='Local Department' WHERE id='{user_id}'")
        app = start_app(mode, endpoint)
        try:
            for provider, browser, original in (
                ("CAS", cas_browser, original_cas_cookie),
                ("LDAP", ldap_browser, original_ldap_cookie),
            ):
                check(f"{mode}: {provider} cookie survives a fresh API process using the same database",
                      browser.api("/me")["user"]["id"] == user_id and
                      session_cookie(browser) == original)
            _, user = cas_login(endpoint=endpoint)
            profile(user, expected, mode + ": CAS login applies the configured synchronization strategy")
            _, user = ldap_login()
            profile(user, expected, mode + ": LDAP login applies the configured synchronization strategy")
            check(mode + ": no duplicate user record", user["id"] == user_id)
            if mode == "preserve":
                status, _, _ = cas_browser.request(
                    APP + "/api/v1/auth/logout", {}, headers={"Origin": APP},
                )
                check("The explicit logout route succeeds", status == 204)
                replay = Browser().request(APP + "/api/v1/me", headers={
                    "Cookie": "smartcourse_session=" + original_cas_cookie,
                })
                check("Logging out revokes the original cookie even after two process replacements",
                      replay[0] == 401)
                assert re.fullmatch(r"[0-9a-f]{64}", original_ldap_cookie)
                sql(f"UPDATE sessions SET expires_at=now()-interval '1 second' WHERE token='{original_ldap_cookie}'")
                replay = ldap_browser.request(APP + "/api/v1/me")
                check("An expired database session is rejected even while its cookie is still present",
                      replay[0] == 401)
        finally:
            stop(app)


if __name__ == "__main__":
    passed = False
    try:
        main()
        passed = True
    finally:
        for process in reversed(PROCESSES):
            stop(process)
        for container, filename in [(CONTAINER, "apereo-cas.log"), (LDAP_CONTAINER, "openldap.log")]:
            with (OUT / filename).open("w") as log:
                subprocess.run(["docker", "logs", container], stdout=log, stderr=subprocess.STDOUT, check=False)
            subprocess.run(["docker", "rm", "-f", container], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
        if not passed:
            for path in OUT.glob("*.log"):
                print(f"--- {path.name} ---", flush=True)
                print(path.read_text(errors="replace")[-16000:], flush=True)
        (OUT / "result.json").write_text(json.dumps({"passed": passed, "cas_image": IMAGE,
                                                    "checks": CHECKS}, indent=2) + "\n")
