FROM postgres:17-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-psycopg2 python3-boto3 tzdata && rm -rf /var/lib/apt/lists/*
WORKDIR /maintenance
COPY deploy/maintenance/server.py deploy/maintenance/index.html deploy/maintenance/app.js deploy/maintenance/style.css ./
USER 10001:10001
ENTRYPOINT ["/usr/bin/python3", "/maintenance/server.py"]
