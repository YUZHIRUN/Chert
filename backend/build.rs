fn main() {
    let root = "backend/queries/doxygen/src";
    println!("cargo:rerun-if-changed={root}");
    cc::Build::new()
        .include(root)
        .file(format!("{root}/parser.c"))
        .file(format!("{root}/scanner.c"))
        .compile("tree-sitter-doxygen");
}
