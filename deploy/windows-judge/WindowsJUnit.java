import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import org.junit.platform.engine.discovery.DiscoverySelectors;
import org.junit.platform.launcher.*;
import org.junit.platform.launcher.core.*;
import org.junit.platform.engine.TestExecutionResult;

public final class WindowsJUnit {
    private static final class BoundedOutput extends OutputStream {
        private int remaining = 65536;
        @Override public synchronized void write(int value) { if (remaining > 0) remaining--; }
        @Override public synchronized void write(byte[] value, int start, int count) { remaining = Math.max(0, remaining-count); }
    }

    @SuppressWarnings("removal")
    private static final class StudentPolicy extends Policy {
        private final Path student;
        private final List<String> publicFiles = new ArrayList<>();
        StudentPolicy(Path student) {
            this.student = student;
            Path cwd=Path.of("").toAbsolutePath().normalize();
            for(int i=0;i<8;i++){
                String n=System.getProperty("sc.public.data."+i); if(n==null)break;
                Path p=cwd.resolve(n).normalize();
                if(!cwd.equals(p.getParent())||!Files.isRegularFile(p,LinkOption.NOFOLLOW_LINKS))throw new IllegalArgumentException("Invalid public data manifest");
                publicFiles.add(p.toString());
                publicFiles.add(n); // NIO may check an exact relative path rather than its absolute form.
            }
        }
        @Override public PermissionCollection getPermissions(CodeSource source) {
            Permissions permissions = new Permissions();
            boolean untrusted=false;
            if (source != null && source.getLocation() != null) {
                try { untrusted=Paths.get(source.getLocation().toURI()).toAbsolutePath().normalize().startsWith(student); }
                catch (Exception error) { untrusted=true; }
            }
            if (untrusted) {
                permissions.add(new java.util.PropertyPermission("*", "read"));
                for(String f:publicFiles)permissions.add(new FilePermission(f,"read"));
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
        URLClassLoader loader = new URLClassLoader(new URL[]{students.toUri().toURL(), tests.toUri().toURL()}, WindowsJUnit.class.getClassLoader());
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
        launcher.registerTestExecutionListeners(new TestExecutionListener() {
            private final Map<String, Integer> ids = new HashMap<>();
            private synchronized void declare(TestIdentifier test) {
                if (test.isTest() && !ids.containsKey(test.getUniqueId())) {
                    int id = ids.size() + 1;
                    ids.put(test.getUniqueId(), id);
                    receipt.println("TEST " + id);
                }
            }
            @Override public void testPlanExecutionStarted(TestPlan plan) {
                receipt.println("BEGIN");
                plan.getRoots().forEach(root -> plan.getDescendants(root).forEach(this::declare));
            }
            @Override public void dynamicTestRegistered(TestIdentifier test) { declare(test); }
            @Override public synchronized void executionStarted(TestIdentifier test) {
                if (test.isTest()) receipt.println("START " + ids.get(test.getUniqueId()));
            }
            @Override public synchronized void executionSkipped(TestIdentifier test, String reason) {
                if (test.isTest()) receipt.println("SKIP " + ids.get(test.getUniqueId()));
            }
            @Override public synchronized void executionFinished(TestIdentifier test, TestExecutionResult result) {
                if (test.isTest()) receipt.println(result.getStatus().name() + " " + ids.get(test.getUniqueId()));
                else if (result.getStatus() == TestExecutionResult.Status.FAILED)
                    receipt.println("CONTAINER_FAILED");
            }
        });
        launcher.execute(builder.build());
        receipt.println("END");
        receipt.flush();
        System.exit(0);
    }
}
