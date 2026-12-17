# Run from desktop/. Prefer the optional project-local rustup installation.
if [ -d "$PWD/.tools/cargo/bin" ]; then
  export CARGO_HOME="$PWD/.tools/cargo" RUSTUP_HOME="$PWD/.tools/rustup"
  export PATH="$CARGO_HOME/bin:$PATH"
fi
