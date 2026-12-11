class HeliosdbProxy < Formula
  desc "High-performance PostgreSQL & HeliosDB proxy with causal caching, sharding, and HTTP/GraphQL/MCP gateways"
  homepage "https://github.com/HeliosDatabase/HeliosDB-Proxy"
  version "3.3.2"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/HeliosDatabase/HeliosDB-Proxy/releases/download/v3.3.2/heliosdb-proxy-macos-aarch64.tar.gz"
      sha256 "c39eb538a143437e2347e901a849b5dfa43cc4267f0ff4d7f6d678b59a14e565"
    end
    on_intel do
      url "https://github.com/HeliosDatabase/HeliosDB-Proxy/releases/download/v3.3.2/heliosdb-proxy-macos-x86_64.tar.gz"
      sha256 "d6dfecc4cfac62b20f87d1551d4c1927f0bccf07bd4dfc32a41c67a3397c8199"
    end
  end

  on_linux do
    on_intel do
      url "https://github.com/HeliosDatabase/HeliosDB-Proxy/releases/download/v3.3.2/heliosdb-proxy-linux-x86_64.tar.gz"
      sha256 "a6f8b67092539281bdda6018a4899cc128c7adc11a45d1a896f57a20f8e5b5da"
    end
    on_arm do
      url "https://github.com/HeliosDatabase/HeliosDB-Proxy/releases/download/v3.3.2/heliosdb-proxy-linux-aarch64.tar.gz"
      sha256 "811a0c36f35d185f5ab8d9528913004b406c215583e629e01bb998b3cf31dd08"
    end
  end

  def install
    candidate = Dir["heliosdb-proxy*"].find { |f| File.file?(f) && !f.end_with?(".tar.gz", ".sha256") }
    raise "heliosdb-proxy binary not found in archive" unless candidate

    bin.install candidate => "heliosdb-proxy"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/heliosdb-proxy --version 2>&1")
  end
end
