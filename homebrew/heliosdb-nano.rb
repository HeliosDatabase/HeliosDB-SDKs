class HeliosdbNano < Formula
  desc "PostgreSQL & MySQL compatible embedded database with vector search and sharding"
  homepage "https://github.com/HeliosDatabase/HeliosDB-Nano"
  version "5.0.1"
  license "Apache-2.0"

  # Prebuilt binaries are published for Apple Silicon macOS and for Linux
  # (x86_64, aarch64). There is no Intel macOS build; on that platform build
  # from source instead: `cargo install heliosdb-nano --locked`.
  on_macos do
    on_arm do
      url "https://github.com/HeliosDatabase/HeliosDB-Nano/releases/download/v5.0.1/heliosdb-nano-v5.0.1-aarch64-apple-darwin.tar.gz"
      sha256 "b29cdf407a749fc999798e36bd101238d996c5b642209388c47a1a0a9849ca6c"
    end
  end

  on_linux do
    on_intel do
      url "https://github.com/HeliosDatabase/HeliosDB-Nano/releases/download/v5.0.1/heliosdb-nano-v5.0.1-x86_64-unknown-linux-gnu.tar.gz"
      sha256 "79da44f5cc782eeee9249201f99c10813a917966505cc1a331052a5d257c1a9e"
    end
    on_arm do
      url "https://github.com/HeliosDatabase/HeliosDB-Nano/releases/download/v5.0.1/heliosdb-nano-v5.0.1-aarch64-unknown-linux-gnu.tar.gz"
      sha256 "91abd1dc4fde97a506174ed89a647ec4fa79a412db4b701fcedfb267a6e7f632"
    end
  end

  def install
    bin.install "heliosdb-nano"
  end

  def caveats
    <<~EOS
      Prebuilt Linux binaries require glibc >= 2.39 (e.g. Ubuntu 24.04+).
      On older Linux distributions or Intel macOS, build from source:
        cargo install heliosdb-nano --locked
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/heliosdb-nano --version 2>&1")
  end
end
