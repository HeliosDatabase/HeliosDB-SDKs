"""Contract tests matching Proxy v3.3.2 hdb_slot_v1 exact XXH64 + slot vectors."""

from __future__ import annotations

import pytest

from heliosdb.sharding import (
    ShardDate,
    ShardError,
    ShardNumeric,
    hash_hdb_slot_v1,
)


FROZEN_VECTORS = [
    ([], 0xEF46DB3751D8E999, 10649),
    ([None], 0xE934A84ADB052768, 10088),
    ([1], 0x85189B32D04A4015, 21),
    ([-1], 0x0C72A2D6ABB7C8FF, 2303),
    ([42], 0xDFA29505DCC19F67, 8039),
    ([True], 0x52FC4823A13C997A, 6522),
    ([-0.0], 0x72707B1835BD39C5, 14789),
    ([float("nan")], 0xACF3F03CA89D1B8A, 7050),
    ([ShardNumeric("1.50")], 0x1F87693640D99A81, 6785),
    (["helios"], 0xF73B928F8D5BF83E, 14398),
    ([ShardDate("1970-01-01")], 0xCC871430E72D4329, 809),
    (["tenant-42", 1001], 0xFA9AD933DA4EEDCB, 11723),
]


@pytest.mark.parametrize("values,expected_hash,expected_slot", FROZEN_VECTORS)
def test_hdb_slot_v1_contract_vectors(values, expected_hash, expected_slot):
    digest, slot = hash_hdb_slot_v1(values)
    assert digest == expected_hash
    assert slot == expected_slot


def test_shard_error_on_unsupported_type():
    with pytest.raises(ShardError):
        hash_hdb_slot_v1([{"unsupported": "object"}])
