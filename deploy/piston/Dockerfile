FROM eclipse-temurin:21-jdk AS jdk

FROM ghcr.io/engineer-man/piston:latest
COPY --from=jdk /opt/java/openjdk /piston/packages/java/21.0.0/jdk
ADD --chmod=0644 https://repo.maven.apache.org/maven2/org/junit/platform/junit-platform-console-standalone/1.12.2/junit-platform-console-standalone-1.12.2.jar /piston/packages/java/21.0.0/junit.jar
COPY deploy/piston/package/ /piston/packages/java/21.0.0/
RUN ["node", "-e", "const fs=require('fs'); for(const name of ['compile','run']) { const path='/piston/packages/java/21.0.0/'+name; fs.writeFileSync(path,fs.readFileSync(path,'utf8').replace(/\\r\\n/g,'\\n')); }"]
RUN /piston/packages/java/21.0.0/jdk/bin/javac -encoding UTF-8 -cp /piston/packages/java/21.0.0/junit.jar -d /piston/packages/java/21.0.0/runner /piston/packages/java/21.0.0/SmartCourseJUnit.java
RUN printf 'LANG=C.UTF-8\nLC_ALL=C.UTF-8\nJAVA_HOME=/piston/packages/java/21.0.0/jdk\nJUNIT_JAR=/piston/packages/java/21.0.0/junit.jar\nSMARTCOURSE_RUNTIME=/piston/packages/java/21.0.0\nPATH=/piston/packages/java/21.0.0/jdk/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\n' > /piston/packages/java/21.0.0/.env && touch /piston/packages/java/21.0.0/.ppman-installed && chmod -R a+rX /piston/packages/java/21.0.0
