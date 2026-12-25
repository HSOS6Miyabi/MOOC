// SQLx embeds migrations at compile time. Cargo must also notice newly
// added migration files when a persistent target cache is reused.
fn main() {
    println!("cargo:rerun-if-changed=migrations");
}
