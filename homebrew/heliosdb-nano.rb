class HeliosdbNano < Formula
  desc "PostgreSQL & MySQL compatible embedded database with vector search and sharding"
  homepage "https://github.com/HeliosDatabase/HeliosDB-Nano"
  version "5.3.1"
  license "Apache-2.0"

  # PLACEHOLDER SHA-256 checksums below await automated HeliosDatabase/homebrew-tap release sync.
  on_macos do
    on_arm do
      url "https://github.com/HeliosDatabase/HeliosDB-Nano/releases/download/v5.3.1/heliosdb-nano-v5.3.1-aarch64-apple-darwin.tar.gz"
      sha256 "0000000000000000000000000000000000000000000000000000000000000000" # PLACEHOLDER: awaiting HeliosDatabase/homebrew-tap sync
    end
  end

  on_linux do
    on_intel do
      url "https://github.com/HeliosDatabase/HeliosDB-Nano/releases/download/v5.3.1/heliosdb-nano-v5.3.1-x86_64-unknown-linux-gnu.tar.gz"
      sha256 "0000000000000000000000000000000000000000000000000000000000000000" # PLACEHOLDER: awaiting HeliosDatabase/homebrew-tap sync
    end
    on_arm do
      url "https://github.com/HeliosDatabase/HeliosDB-Nano/releases/download/v5.3.1/heliosdb-nano-v5.3.1-aarch64-unknown-linux-gnu.tar.gz"
      sha256 "0000000000000000000000000000000000000000000000000000000000000000" # PLACEHOLDER: awaiting HeliosDatabase/homebrew-tap sync
    end
  end

  def install
    bin.install "heliosdb-nano"
  end

  def caveats
    <<~EOS
      On older Linux distributions or Intel macOS, build from source:
        cargo install heliosdb-nano --locked
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/heliosdb-nano --version 2>&1")
  end
end
