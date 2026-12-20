# syntax=docker/dockerfile:1.7
FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS node
WORKDIR /opt/lsp
COPY package*.json ./
RUN npm ci --ignore-scripts --omit=optional --no-audit
FROM eclipse-temurin:21-jdk-noble@sha256:a14f6874e06bff96fbb3eba067a30fdb3581cf6ec59e1666b0e32b8635242138 AS j21
FROM eclipse-temurin:25-jdk-noble@sha256:0538ad255ad3893e3598b0b46f0314ae258481d483428c28f0ec3743602ac210 AS j25
FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64 AS base
WORKDIR /srv/editor
COPY gateway-linux.lock ./
RUN pip download --only-binary=:all: --require-hashes -r gateway-linux.lock -d /tmp/wheels && pip install --no-index --find-links=/tmp/wheels --require-hashes -r gateway-linux.lock && rm -rf /tmp/wheels
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 BIND=0.0.0.0
FROM base AS gateway
COPY gateway.py ./
USER 10003:10003
CMD ["python","-I","gateway.py"]
FROM base AS statictypes
COPY --from=runtime /requirements-cp315-win64.lock ./runtime.lock
COPY scientific-stubs.lock static_types.py ./
RUN pip download --only-binary=:all: --no-deps --require-hashes --platform win_amd64 --python-version 3.15 --implementation cp --abi cp315 -r runtime.lock -r scientific-stubs.lock -d /tmp/wheels && python static_types.py /tmp/wheels /opt/sc-types
# Optional context containing the official, SHA-locked compiler archive.
FROM scratch AS sc_kotlin_assets

FROM base AS ktbuild
COPY --from=j25 /opt/java/openjdk /opt/jdk25
COPY --from=runtime /runtime-lock.json ./
COPY analysis-artifacts.json fetch_kotlin.py KotlinHints.kt KotlinSemanticTokens.kt ./
RUN --mount=type=bind,from=sc_kotlin_assets,target=/opt/sc-kotlin-build-input,ro python fetch_kotlin.py /opt/kt /srv/editor && CP="$(find /opt/kt/analysis -name '*.jar' | sort | paste -sd : -)" && /opt/jdk25/bin/java -cp '/opt/kt/compiler/*' org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 21 -cp "$CP" -d /opt/kt/hints.jar KotlinHints.kt KotlinSemanticTokens.kt
FROM base AS javasources
COPY --from=runtime /runtime-lock.json ./
COPY fetch_jdk_sources.py ./
RUN python fetch_jdk_sources.py runtime-lock.json /opt/jdk-src

FROM base AS worker
COPY --from=ktbuild /opt/kt/analysis /opt/kt/analysis
COPY --from=ktbuild /opt/kt/hints.jar /opt/kt/hints.jar
COPY --from=ktbuild /opt/kt/compiler/kotlin-stdlib.jar /opt/kt/kotlin-stdlib.jar
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /opt/lsp/node_modules /opt/lsp/node_modules
COPY --from=j21 /opt/java/openjdk /opt/jdk21
COPY --from=j25 /opt/java/openjdk /opt/jdk25
COPY --from=javasources /opt/jdk-src/jdk21.zip /opt/jdk21/lib/src.zip
COPY --from=javasources /opt/jdk-src/jdk25.zip /opt/jdk25/lib/src.zip
COPY --from=statictypes /opt/sc-types /opt/sc-types
COPY JdkHints.java JavaSemanticTokens.java worker.py java_semantic.py kotlin_semantic.py python_semantic.py pyright_protocol.py prewarm.py diagnostics_engine.py python_literal_checks.py ./
RUN mkdir -p /opt/editor-classes /tmp/editor-java-classes \
 && /opt/jdk21/bin/javac -d /tmp/editor-java-classes JdkHints.java JavaSemanticTokens.java \
 && /opt/jdk21/bin/jar --create --file /opt/editor-classes/editor-hints.jar -C /tmp/editor-java-classes . \
 && /opt/jdk21/bin/java --add-modules ALL-SYSTEM -cp /opt/editor-classes/editor-hints.jar JdkHints --index /opt/editor-classes/jdk21-symbols.tsv \
 && /opt/jdk25/bin/java --add-modules ALL-SYSTEM -cp /opt/editor-classes/editor-hints.jar JdkHints --index /opt/editor-classes/jdk25-symbols.tsv \
 && rm -r /tmp/editor-java-classes
ENV JDK21_HOME=/opt/jdk21 JDK25_HOME=/opt/jdk25 ANALYSIS_JAVA=/opt/jdk25/bin/java KOTLIN_ANALYSIS_CP=/opt/kt/hints.jar:/opt/kt/analysis/* KOTLIN_STDLIB=/opt/kt/kotlin-stdlib.jar PYRIGHT_CLI=/opt/lsp/node_modules/pyright/langserver.index.js LSP_PY_TYPES=/opt/sc-types JDK21_JAVA=/opt/jdk21/bin/java JDK25_JAVA=/opt/jdk25/bin/java JDK_HINTS_CLASSES=/opt/editor-classes/editor-hints.jar PYTHONPATH=/srv/editor
ENV SC_PREWARM_DIR=/opt/editor-prewarm NODE_COMPILE_CACHE=/opt/editor-prewarm/node-cache
# Node's compiled-module cache is UID-scoped. Bake it as the same non-root
# account that consumes it, then make all prewarm artifacts immutable.
RUN install -d -m 0755 -o 10004 -g 10004 /opt/editor-prewarm /opt/editor-prewarm/node-cache \
 && python -m compileall -q /srv/editor
USER 10004:10004
RUN --network=none python prewarm.py
USER 0:0
RUN chown -R 0:0 /opt/editor-prewarm && chmod -R a+rX,a-w /opt/editor-prewarm
USER 10004:10004
CMD ["python","worker.py"]
