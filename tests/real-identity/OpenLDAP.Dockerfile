FROM debian:trixie-slim
RUN set -eux; \
    echo 'slapd slapd/no_configuration boolean true' | debconf-set-selections; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends slapd; \
    rm -rf /var/lib/apt/lists/*; \
    mkdir -p /var/lib/ldap; \
    chown openldap:openldap /var/lib/ldap
USER openldap
EXPOSE 1389
ENTRYPOINT ["/usr/sbin/slapd"]
CMD ["-f", "/etc/ldap/smartcourse-slapd.conf", "-h", "ldap://0.0.0.0:1389/", "-d", "256"]
