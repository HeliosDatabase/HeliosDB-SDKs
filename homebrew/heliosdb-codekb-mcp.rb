class HeliosdbCodekbMcp < Formula
  desc "Codebase knowledge base and MCP server powered by HeliosDB-Nano 5.3.1"
  homepage "https://github.com/HeliosDatabase/HeliosDB-CodeKB-MCP"
  version "0.5.0"
  license "Apache-2.0"

  # PLACEHOLDER SHA-256 checksums below await automated HeliosDatabase/homebrew-tap release sync.
  on_macos do
    on_arm do
      url "https://github.com/HeliosDatabase/HeliosDB-CodeKB-MCP/releases/download/v0.5.0/heliosdb-codekb-mcp-macos-aarch64"
      sha256 "0000000000000000000000000000000000000000000000000000000000000000" # PLACEHOLDER: awaiting HeliosDatabase/homebrew-tap sync
    end
    on_intel do
      url "https://github.com/HeliosDatabase/HeliosDB-CodeKB-MCP/releases/download/v0.5.0/heliosdb-codekb-mcp-macos-x86_64"
      sha256 "0000000000000000000000000000000000000000000000000000000000000000" # PLACEHOLDER: awaiting HeliosDatabase/homebrew-tap sync
    end
  end

  on_linux do
    on_intel do
      url "https://github.com/HeliosDatabase/HeliosDB-CodeKB-MCP/releases/download/v0.5.0/heliosdb-codekb-mcp-linux-x86_64"
      sha256 "0000000000000000000000000000000000000000000000000000000000000000" # PLACEHOLDER: awaiting HeliosDatabase/homebrew-tap sync
    end
    on_arm do
      url "https://github.com/HeliosDatabase/HeliosDB-CodeKB-MCP/releases/download/v0.5.0/heliosdb-codekb-mcp-linux-aarch64"
      sha256 "0000000000000000000000000000000000000000000000000000000000000000" # PLACEHOLDER: awaiting HeliosDatabase/homebrew-tap sync
    end
  end

  def install
    candidate = Dir["heliosdb-codekb-mcp*"].find { |f| File.file?(f) }
    raise "heliosdb-codekb-mcp binary not found" unless candidate

    bin.install candidate => "heliosdb-codekb-mcp"
  end

  def caveats
    <<~EOS
      Quickstart:
        heliosdb-codekb-mcp init --source . --ingest
        heliosdb-codekb-mcp serve --source . --http 127.0.0.1:8765 --wrapper-cache-size 128

      Notes:
      - Prebuilt Linux x86_64 binaries target portable manylinux_2_28 (glibc >= 2.28).
      - The Intel macOS (x86_64) build omits ONNX code embeddings and uses lexical fallback.
    EOS
  end

  service do
    run [opt_bin/"heliosdb-codekb-mcp", "serve", "--source", Dir.pwd, "--http", "127.0.0.1:8765", "--wrapper-cache-size", "128"]
    keep_alive false
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/heliosdb-codekb-mcp --version 2>&1")
  end
end
