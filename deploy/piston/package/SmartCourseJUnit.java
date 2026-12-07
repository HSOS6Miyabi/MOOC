import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import org.junit.platform.engine.discovery.DiscoverySelectors;
import org.junit.platform.launcher.*;
import org.junit.platform.launcher.core.*;
import org.junit.platform.launcher.listeners.*;

public final class SmartCourseJUnit {
    private static final class BoundedOutput extends OutputStream {
        private int remaining = 65536;
        @Override public synchronized void write(int value) { if (remaining > 0) remaining--; }
        @Override public synchronized void write(byte[] value, int start, int count) { remaining = Math.max(0, remaining-count); }
    }

    @SuppressWarnings("removal")
    private static final class StudentPolicy extends Policy {
        private final Path student;
        StudentPolicy(Path student) { this.student = student; }
        @Override public PermissionCollection getPermissions(CodeSource source) {
            Permissions permissions = new Permissions();
            boolean untrusted=false;
            if (source != null && source.getLocation() != null) {
                try { untrusted=Paths.get(source.getLocation().toURI()).toAbsolutePath().normalize().startsWith(student); }
                catch (Exception error) { untrusted=true; }
            }
            if (untrusted) {
                permissions.add(new java.util.PropertyPermission("*", "read"));
            } else { permissions.add(new AllPermission()); }
            return permissions;
        }
        @Override public void refresh() {}
    }

    @SuppressWarnings("removal")
    public static void main(String[] args) throws Exception {
        PrintStream receipt = System.out;
        Path students = Paths.get("classes/student").toAbsolutePath().normalize();
        Path tests = Paths.get("classes/tests").toAbsolutePath().normalize();
        URLClassLoader loader = new URLClassLoader(new URL[]{students.toUri().toURL(), tests.toUri().toURL()}, SmartCourseJUnit.class.getClassLoader());
        Thread.currentThread().setContextClassLoader(loader);
        System.setOut(new PrintStream(new BoundedOutput(), true, StandardCharsets.UTF_8));
        System.setErr(new PrintStream(new BoundedOutput(), true, StandardCharsets.UTF_8));
        Policy.setPolicy(new StudentPolicy(students));
        System.setSecurityManager(new SecurityManager());
        LauncherDiscoveryRequestBuilder builder = LauncherDiscoveryRequestBuilder.request();
        for (String name : args) {
            Class<?> testClass = Class.forName(name, false, loader);
            CodeSource source = testClass.getProtectionDomain().getCodeSource();
            if (source == null || source.getLocation() == null
                || !Paths.get(source.getLocation().toURI()).toAbsolutePath().normalize().equals(tests)) {
                throw new SecurityException("JUnit test class must originate from the teacher test directory");
            }
            builder.selectors(DiscoverySelectors.selectClass(testClass));
        }
        Launcher launcher = LauncherFactory.create();
        SummaryGeneratingListener listener = new SummaryGeneratingListener();
        launcher.registerTestExecutionListeners(listener);
        launcher.execute(builder.build());
        TestExecutionSummary summary = listener.getSummary();
        receipt.println("SMARTCOURSE_JUNIT_RESULT {\"found\":"+summary.getTestsFoundCount()+",\"started\":"+summary.getTestsStartedCount()+",\"passed\":"+summary.getTestsSucceededCount()+",\"failed\":"+summary.getTestsFailedCount()+",\"aborted\":"+summary.getTestsAbortedCount()+",\"skipped\":"+summary.getTestsSkippedCount()+",\"protocol\":2}");
        receipt.flush();
        System.exit(0);
    }
}
