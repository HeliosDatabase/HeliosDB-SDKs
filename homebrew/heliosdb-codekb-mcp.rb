class HeliosdbCodekbMcp < Formula
  desc "Codebase knowledge base and MCP server powered by HeliosDB-Nano 5.0"
  homepage "https://github.com/HeliosDatabase/HeliosDB-CodeKB-MCP"
  version "0.3.0"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/HeliosDatabase/HeliosDB-CodeKB-MCP/releases/download/v0.3.0/heliosdb-codekb-mcp-macos-aarch64"
      sha256 "07c5bf876274b35da953f0286ec2241ec5f51818fb9ad0d486d138c87fd4dd6f"
    end
    on_intel do
      url "https://github.com/HeliosDatabase/HeliosDB-CodeKB-MCP/releases/download/v0.3.0/heliosdb-codekb-mcp-macos-x86_64"
      sha256 "402a25d34b59eed86881c26d276d1799848842c3d2e0c8b27de2ef0efd8e1cac"
    end
  end

  on_linux do
    on_intel do
      url "https://github.com/HeliosDatabase/HeliosDB-CodeKB-MCP/releases/download/v0.3.0/heliosdb-codekb-mcp-linux-x86_64"
      sha256 "c0f79144de16cab8d2584650377d586d37bf7da075a836024cd88ae5a550bd61"
    end
    on_arm do
      url "https://github.com/HeliosDatabase/HeliosDB-CodeKB-MCP/releases/download/v0.3.0/heliosdb-codekb-mcp-linux-aarch64"
      sha256 "16892a86c00e2167352b044b2761d788002d66525eab1d885bf2418491b2601d"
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
      - Prebuilt Linux binaries require glibc >= 2.39.
      - The Intel macOS (x86_64) build omits ONNX code embeddings and uses transparent lexical fallback.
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
