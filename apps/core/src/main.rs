fn main() -> std::io::Result<()> {
    inf_core::serve(std::env::args_os().skip(1))
}
