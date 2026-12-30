//! Puts the dashboard's files (../site) in the program, so it opens before it has ever been online.

use std::{env, fmt::Write, fs, path::Path};

fn main() {
    let site = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("../site");
    let mut names = vec!["index.html".to_string()];
    for entry in fs::read_dir(site.join("assets")).expect("the site's files are missing") {
        let name = entry.unwrap().file_name().into_string().unwrap();
        if !name.starts_with('.') {
            names.push(format!("assets/{name}"));
        }
    }
    names.sort();
    let mut code = String::from("pub static BUNDLED: &[(&str, &[u8])] = &[\n");
    for name in &names {
        let path = site.join(name).canonicalize().unwrap();
        writeln!(code, "    ({name:?}, include_bytes!({:?})),", path.to_str().unwrap()).unwrap();
        println!("cargo:rerun-if-changed={}", path.display());
    }
    code.push_str("];\n");
    fs::write(Path::new(&env::var("OUT_DIR").unwrap()).join("bundled.rs"), code).unwrap();
    println!("cargo:rerun-if-changed={}", site.join("assets").display());
    tauri_build::build();
}
