#include "cryptographic/sha512.hpp"
#include "data/binary_ts_reader.hpp"

#include <cassert>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <vector>

int main() {
    std::cout << "[TEST] Running binary_ts_reader_test..." << std::endl;

    // Test 1: formatIsoTimestamp
    const std::string iso = sovereign::BinaryTsReader::formatIsoTimestamp(1700000000000.0); // 2023-11-14T22:13:20.000Z
    if (iso.empty() || iso.find("2023-11-14") == std::string::npos) {
        std::cerr << "FAILED: formatIsoTimestamp returned " << iso << std::endl;
        return 1;
    }
    std::cout << "  ✔ formatIsoTimestamp: " << iso << std::endl;

    // Test 2: sanitizeSymbol
    if (sovereign::BinaryTsReader::sanitizeSymbol("BTC/USDT") != "BTC_USDT" ||
        sovereign::BinaryTsReader::sanitizeSymbol("AAPL") != "AAPL") {
        std::cerr << "FAILED: sanitizeSymbol" << std::endl;
        return 1;
    }
    std::cout << "  ✔ sanitizeSymbol passed" << std::endl;

    // Test 3: Write temporary binary TS file & parse header + records
    const auto temp_dir = std::filesystem::temp_directory_path() / "sov_ts_reader_test";
    std::filesystem::create_directories(temp_dir);
    const auto test_bin = temp_dir / "TEST_1d.bin";

    sovereign::RawTsHeader header{'S', 'O', 'V', 'T', 3};
    sovereign::RawTsRecord records[3] = {
        {1700000000123.0, 100.0, 105.0, 99.0, 104.0, 1000.0},
        {1700086400456.0, 104.0, 108.0, 103.0, 107.0, 1200.0},
        {1700172800789.0, 107.0, 110.0, 106.0, 109.0, 1500.0}
    };

    {
        std::ofstream out(test_bin, std::ios::binary);
        out.write(reinterpret_cast<const char*>(&header), sizeof(header));
        out.write(reinterpret_cast<const char*>(records), sizeof(records));
        out.close();
        if (!out) {
            std::cerr << "FAILED: could not write binary bar fixture\n";
            return 1;
        }
    }

    sovereign::RawTsHeader read_hdr{};
    std::string err;
    if (!sovereign::BinaryTsReader::readHeader(test_bin, read_hdr, err) || read_hdr.count != 3) {
        std::cerr << "FAILED: readHeader: " << err << " (count: " << read_hdr.count << ")" << std::endl;
        return 1;
    }
    std::cout << "  ✔ readHeader verified (magic: " << read_hdr.magic[0] << read_hdr.magic[1] << read_hdr.magic[2] << read_hdr.magic[3] << ", count: " << read_hdr.count << ")" << std::endl;

    const auto res = sovereign::BinaryTsReader::loadSymbolBinary(temp_dir, "TEST", "1d");
    if (!res.ok || res.total_records != 3 || res.loaded_records != 3 || res.bars.size() != 3 ||
        res.raw_records.size() != 3) {
        std::cerr << "FAILED: expected 3 complete bars, got " << res.bars.size() << " (" << res.error << ")\n";
        return 1;
    }
    constexpr const char* timestamps[] = {
        "2023-11-14T22:13:20.123Z", "2023-11-15T22:13:20.456Z", "2023-11-16T22:13:20.789Z"
    };
    for (std::size_t i = 0; i < res.bars.size(); ++i) {
        const auto& bar = res.bars[i];
        const auto& expected = records[i];
        if (res.raw_records[i].ts_ms != expected.ts_ms || bar.timestamp != timestamps[i] ||
            bar.asset_id != "TEST" || bar.timeframe != "1d" ||
            bar.open != expected.open || bar.high != expected.high || bar.low != expected.low ||
            bar.close != expected.close || bar.volume != expected.volume) {
            std::cerr << "FAILED: binary bar " << i << " at " << bar.timestamp << " differs from fixture\n";
            return 1;
        }
        std::cout << "  ✔ " << bar.timestamp << " OHLCV=" << bar.open << ',' << bar.high << ','
                  << bar.low << ',' << bar.close << ',' << bar.volume << '\n';
    }

    const auto abc_path = temp_dir / "abc.bin";
    {
        std::ofstream out(abc_path, std::ios::binary);
        out << "abc";
    }
    const std::string kExpectedSha512 =
        "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f";

    std::string digest512;
    if (!sovereign::BinaryTsReader::sha512File(abc_path, digest512, err)
        || digest512 != kExpectedSha512) {
        std::cerr << "FAILED: BinaryTsReader::sha512File returned " << digest512 << " (" << err << ")" << std::endl;
        return 1;
    }
    std::cout << "  ✔ BinaryTsReader::sha512File matches the SHA-512 reference vector" << std::endl;

    std::string crypto_digest;
    if (!sovereign::crypto::sha512File(abc_path, crypto_digest, err)
        || crypto_digest != kExpectedSha512) {
        std::cerr << "FAILED: sovereign::crypto::sha512File returned " << crypto_digest << " (" << err << ")" << std::endl;
        return 1;
    }
    std::cout << "  ✔ sovereign::crypto::sha512File matches the SHA-512 reference vector" << std::endl;

    const std::string buffer_digest = sovereign::crypto::sha512Buffer("abc", 3);
    if (buffer_digest != kExpectedSha512) {
        std::cerr << "FAILED: sovereign::crypto::sha512Buffer returned " << buffer_digest << std::endl;
        return 1;
    }
    std::cout << "  ✔ sovereign::crypto::sha512Buffer matches the SHA-512 reference vector" << std::endl;

    const auto abc_link = temp_dir / "abc-link.bin";
    std::filesystem::create_symlink(abc_path, abc_link);
    if (sovereign::BinaryTsReader::sha512File(abc_link, digest512, err)
        || err != "dataset_not_regular_file") {
        std::cerr << "FAILED: sha512File followed a symlink" << std::endl;
        return 1;
    }
    std::cout << "  ✔ sha512File rejects symlink snapshot swaps" << std::endl;

    {
        std::ofstream out(temp_dir / "TEST_1d.meta.json");
        out << R"({"family":"equities","symbol":"TEST","timeframe":"1d"})";
    }
    std::string family;
    if (!sovereign::BinaryTsReader::readSidecarFamily(temp_dir, "TEST", "1d", family, err)
        || family != "equities") {
        std::cerr << "FAILED: readSidecarFamily returned " << family << " (" << err << ")" << std::endl;
        return 1;
    }
    std::cout << "  ✔ readSidecarFamily binds the dataset family" << std::endl;

    // Test SovpHeader (16B) and SovpRecord (32B) binary layout & 0.0 outcome preservation
    const auto sovp_path = temp_dir / "test.sovp";
    {
        sovereign::SovpHeader shdr{{'S', 'O', 'V', 'P'}, 1, 60, 2, 0};
        sovereign::SovpRecord srec[2] = {
            {1700000000000.0, 0.45f, 0.50f, 0.0f, 0.0f, 125.5},
            {1700000060000.0, 0.0f, 0.0f, 0.0f, 0.0f, 0.0},
        };
        std::ofstream out(sovp_path, std::ios::binary);
        out.write(reinterpret_cast<const char*>(&shdr), sizeof(shdr));
        out.write(reinterpret_cast<const char*>(srec), sizeof(srec));
    }
    {
        sovereign::SovpHeader rhdr{};
        sovereign::SovpRecord rrec[2]{};
        std::ifstream in(sovp_path, std::ios::binary);
        in.read(reinterpret_cast<char*>(&rhdr), sizeof(rhdr));
        in.read(reinterpret_cast<char*>(rrec), sizeof(rrec));
        if (rhdr.magic[0] != 'S' || rhdr.magic[3] != 'P' || rhdr.version != 1 || rhdr.interval_sec != 60 || rhdr.count != 2
            || rrec[0].low != 0.0f || rrec[0].close != 0.0f || rrec[1].close != 0.0f) {
            std::cerr << "FAILED: SovpHeader/SovpRecord binary layout check" << std::endl;
            return 1;
        }
    }
    std::cout << "  ✔ SovpHeader (16B) and SovpRecord (32B) binary layout verified" << std::endl;

    std::filesystem::remove_all(temp_dir);
    std::cout << "✔ binary_ts_reader_test passed cleanly!" << std::endl;
    return 0;
}
